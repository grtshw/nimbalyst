/**
 * Kimi Code ACP protocol adapter.
 *
 * Runs `kimi acp` (Kimi Code CLI 2.x) and speaks ACP v1 through the same
 * client as Grok. Kimi follows the standard schema closely, so only these
 * differ from `GrokACPProtocol`:
 *
 * - Tool calls are announced before their arguments exist. The protocol
 *   tracks each call and emits it once the input is known; see
 *   `KimiCodeRecordMapper` for why.
 * - The model is a `configOptions` entry (id `model`), set with
 *   `session/set_config_option`, not ACP's `models` / `session/set_model`.
 * - Context use arrives as a `usage_update` (`used` of `size`), which lands
 *   just after the prompt response.
 */

import os from 'os';
import path from 'path';
import type {
  PromptResponse,
  RequestPermissionRequest,
  SessionConfigOption,
  SessionNotification,
} from '@agentclientprotocol/sdk';
import {
  GrokACPProtocol,
  type ACPPermissionTool,
  type ActiveTurnState,
  type GrokACPProtocolDeps,
  type GrokSessionState,
} from './GrokACPProtocol';
import {
  KIMI_TOOL_CALL_RECORD_TYPE,
  mapKimiAcpSessionUpdate,
  mapKimiToolCallRecord,
  normalizeKimiToolInput,
  parseStreamedKimiArguments,
  type KimiToolCallRecord,
} from './headless/KimiCodeRecordMapper';
import type { ProtocolEvent } from './ProtocolInterface';

const PLATFORM = 'kimi-acp';
const DEFAULT_ARGS = ['acp'];
/** `default` leaves the CLI on its configured `default_model`. */
export const KIMI_DEFAULT_MODEL_ID = 'default';
/** How long to wait for the `usage_update` Kimi sends after the response. */
const USAGE_UPDATE_GRACE_MS = 250;

interface TrackedToolCall {
  toolName: string;
  input: Record<string, unknown> | null;
  emitted: boolean;
}

interface KimiContextUsage {
  used: number;
  size: number;
}

export type KimiACPProtocolDeps = GrokACPProtocolDeps;

export class KimiACPProtocol extends GrokACPProtocol {
  override readonly platform: string = PLATFORM;
  protected override readonly agentLabel: string = 'Kimi Code';

  /** Per ACP session, per tool call id. Cleared when the call completes. */
  private readonly toolCalls = new Map<string, Map<string, TrackedToolCall>>();
  private readonly latestContext = new Map<string, KimiContextUsage>();
  private readonly contextWaiters = new Map<string, () => void>();

  constructor(deps?: KimiACPProtocolDeps) {
    super({
      ...deps,
      command: deps?.command ?? 'kimi',
      args: deps?.args ?? DEFAULT_ARGS,
    });
  }

  /** The model choices Kimi offered for a session, from `session/new`. */
  getModelOptions(sessionId: string): Array<{ value: string; name: string }> {
    return readModelOptions(this.sessionStates.get(sessionId)?.configOptions);
  }

  protected override handleSessionUpdate(params: SessionNotification): void {
    const update = params.update as unknown as Record<string, unknown>;

    if (update.sessionUpdate === 'usage_update') {
      const used = update.used;
      const size = update.size;
      if (typeof used === 'number' && typeof size === 'number') {
        this.latestContext.set(params.sessionId, { used, size });
        this.contextWaiters.get(params.sessionId)?.();
      }
    }

    const turn = this.activeTurns.get(params.sessionId);
    if (!turn) return;

    turn.queue.push({
      type: 'raw_event',
      metadata: { rawEvent: { jsonrpc: '2.0', method: 'session/update', params } },
    });

    this.trackToolCall(params.sessionId, update, turn);

    for (const event of mapKimiAcpSessionUpdate(update)) {
      turn.queue.push(event);
    }

    if (update.sessionUpdate === 'tool_call_update') {
      const status = update.status;
      if (status === 'completed' || status === 'failed') {
        this.toolCalls.get(params.sessionId)?.delete(String(update.toolCallId));
      }
    }
  }

  /**
   * Follow one tool call from its empty `tool_call` frame to the first frame
   * that carries its input, and emit it there. A call that completes without
   * ever showing its input is still emitted, with what is known, so its result
   * has a call to attach to.
   */
  private trackToolCall(
    sessionId: string,
    update: Record<string, unknown>,
    turn: ActiveTurnState,
  ): void {
    const kind = update.sessionUpdate;
    if (kind !== 'tool_call' && kind !== 'tool_call_update') return;
    const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : undefined;
    if (!toolCallId) return;

    const calls = this.toolCalls.get(sessionId) ?? new Map<string, TrackedToolCall>();
    this.toolCalls.set(sessionId, calls);
    let call = calls.get(toolCallId);
    if (!call) {
      call = { toolName: hostToolName(update), input: null, emitted: false };
      calls.set(toolCallId, call);
    }
    if (call.emitted) return;

    const rawInput = update.rawInput;
    if (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
      call.input = rawInput as Record<string, unknown>;
    } else {
      call.input = parseStreamedKimiArguments(update.content) ?? call.input;
    }

    const status = update.status;
    const finished = status === 'completed' || status === 'failed';
    if (rawInput !== undefined || finished) {
      this.emitToolCall(sessionId, toolCallId, call, turn);
    }
  }

  private emitToolCall(
    sessionId: string,
    toolCallId: string,
    call: TrackedToolCall,
    turn: ActiveTurnState,
  ): void {
    if (call.emitted) return;
    call.emitted = true;
    const record: KimiToolCallRecord = {
      type: KIMI_TOOL_CALL_RECORD_TYPE,
      sessionId,
      toolCallId,
      toolName: call.toolName,
      input: normalizeKimiToolInput(call.toolName, call.input ?? {}, turn.workspacePath, path.resolve),
    };
    turn.queue.push({ type: 'raw_event', metadata: { rawEvent: record } });
    for (const event of mapKimiToolCallRecord(record)) turn.queue.push(event);
  }

  /**
   * Kimi asks before its `rawInput` frame, so the input comes from the
   * arguments it streamed while the call was pending. The call is emitted
   * here so the permission prompt has a tool card to sit on.
   */
  protected override describePermissionTool(
    params: RequestPermissionRequest,
    turn: ActiveTurnState | undefined,
  ): ACPPermissionTool {
    const toolCallId = params.toolCall.toolCallId;
    const call = this.toolCalls.get(params.sessionId)?.get(toolCallId);
    const toolName = call?.toolName
      ?? hostToolName(params.toolCall as unknown as Record<string, unknown>);
    const rawInput = params.toolCall.rawInput;
    const input = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
      ? rawInput as Record<string, unknown>
      : call?.input ?? {};
    const toolInput = normalizeKimiToolInput(toolName, input, turn?.workspacePath ?? '', path.resolve);

    if (call && turn) {
      call.input = input;
      this.emitToolCall(params.sessionId, toolCallId, call, turn);
    }
    return { providerToolName: toolName, toolName, toolInput };
  }

  /**
   * Select the model through the `model` config option. An id Kimi did not
   * offer would be a JSON-RPC error that ends the turn, so it is skipped.
   */
  protected override async applySessionModel(
    sessionId: string,
    requestedModel: string | undefined,
    state: GrokSessionState,
  ): Promise<string | undefined> {
    const option = findModelOption(state.configOptions);
    const current = option && typeof option.currentValue === 'string' ? option.currentValue : undefined;
    const wanted = requestedModel ? bareKimiModelId(requestedModel) : undefined;
    if (!wanted || wanted === KIMI_DEFAULT_MODEL_ID || wanted === current) return current;
    if (!readModelOptions(state.configOptions).some((entry) => entry.value === wanted)) return current;

    try {
      const response = await this.connection?.setSessionConfigOption({
        sessionId,
        configId: 'model',
        value: wanted,
      });
      if (response?.configOptions) state.configOptions = response.configOptions;
      else if (option) (option as { currentValue: string }).currentValue = wanted;
    } catch {
      // Losing the model choice must not lose the turn; report what is live.
      return current;
    }
    return wanted;
  }

  protected override async buildCompleteEvent(
    sessionId: string,
    response: PromptResponse,
  ): Promise<ProtocolEvent> {
    const context = await this.waitForContextUsage(sessionId);
    return {
      type: 'complete',
      content: '',
      ...(context ? {
        contextFillTokens: context.used,
        contextWindow: context.size,
      } : {}),
      metadata: { stopReason: response.stopReason },
    };
  }

  /**
   * Kimi sends `usage_update` right after the prompt response, so the turn
   * waits briefly for it rather than reporting the previous turn's figure.
   */
  private async waitForContextUsage(sessionId: string): Promise<KimiContextUsage | undefined> {
    const before = this.latestContext.get(sessionId);
    this.latestContext.delete(sessionId);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, USAGE_UPDATE_GRACE_MS);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.contextWaiters.set(sessionId, done);
    });
    this.contextWaiters.delete(sessionId);
    const latest = this.latestContext.get(sessionId) ?? before;
    if (latest) this.latestContext.set(sessionId, latest);
    return latest;
  }

  override cleanupSession(session: Parameters<GrokACPProtocol['cleanupSession']>[0]): void {
    super.cleanupSession(session);
    this.toolCalls.delete(session.id);
    this.latestContext.delete(session.id);
  }

  override destroy(): void {
    this.toolCalls.clear();
    this.latestContext.clear();
    for (const wake of this.contextWaiters.values()) wake();
    this.contextWaiters.clear();
    super.destroy();
  }

  protected override formatError(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    if (/not authenticated|not logged in|unauthorized|login required|auth_required/i.test(message)) {
      return 'Kimi Code is not signed in. Run `kimi login` in your terminal, then try again.';
    }
    if (/ENOENT|spawn/i.test(message)) {
      return 'The Kimi Code CLI was not found. Install it, then run `kimi login` to authenticate.';
    }
    return message;
  }
}

/** Strip the host's `kimi-code:` namespace from a stored model id. */
export function bareKimiModelId(modelId: string): string {
  return modelId.startsWith('kimi-code:') ? modelId.slice('kimi-code:'.length) : modelId;
}

function findModelOption(options: SessionConfigOption[] | null | undefined): SessionConfigOption | undefined {
  return options?.find((option) => option.id === 'model' || option.category === 'model');
}

/** Flatten the `model` select option, grouped or not, into value/name pairs. */
export function readModelOptions(
  options: SessionConfigOption[] | null | undefined,
): Array<{ value: string; name: string }> {
  const option = findModelOption(options) as { options?: unknown } | undefined;
  const entries: Array<{ value: string; name: string }> = [];
  const visit = (items: unknown) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      if (Array.isArray(record.options)) {
        visit(record.options);
      } else if (typeof record.value === 'string') {
        entries.push({
          value: record.value,
          name: typeof record.name === 'string' && record.name ? record.name : record.value,
        });
      }
    }
  };
  visit(option?.options);
  return entries;
}

/**
 * Kimi's tool titles are already the host's names (`Read`, `Write`, `Edit`,
 * `Bash`, ...) on the announcing frame. Later frames retitle the call
 * ("Reading a.txt"), so only a frame without a progress title is trusted;
 * otherwise fall back to the ACP kind.
 */
function hostToolName(update: Record<string, unknown>): string {
  const title = typeof update.title === 'string' ? update.title.trim() : '';
  if (title && !/\s/.test(title)) return title;
  switch (update.kind) {
    case 'read': return 'Read';
    case 'edit': return 'Edit';
    case 'execute': return 'Bash';
    case 'search': return 'Grep';
    case 'fetch': return 'WebFetch';
    default: return title || (typeof update.kind === 'string' ? update.kind : 'unknown');
  }
}

/** A scratch folder for model discovery, so no project gets a Kimi session. */
export function kimiDiscoveryWorkspace(): string {
  return os.tmpdir();
}
