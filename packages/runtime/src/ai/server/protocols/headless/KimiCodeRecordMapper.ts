import type { ProtocolEvent } from '../ProtocolInterface';

/**
 * Record mapping for Kimi Code's ACP stream (`kimi acp`).
 *
 * Kimi announces a tool before it knows the arguments: the ACP `tool_call`
 * frame is `status: 'pending'` with an empty body, the arguments then stream
 * in as partial JSON text on `tool_call_update`, and `rawInput` only lands on
 * a later update (after the permission request, for tools that ask). The
 * transcript keeps the first `tool_call_started` it sees for an id, so the
 * call cannot be emitted from the `tool_call` frame without losing its
 * arguments for good.
 *
 * `KimiACPProtocol` therefore tracks each call and, once the arguments are
 * known, persists one synthetic `nimbalyst/kimi_tool_call` record carrying the
 * tool name and the full input. That record is the only thing that becomes a
 * tool call, live and on replay, which keeps this mapper stateless.
 */

/** Synthetic raw record type written by `KimiACPProtocol`. */
export const KIMI_TOOL_CALL_RECORD_TYPE = 'nimbalyst/kimi_tool_call';

/** Kimi's file-writing tools. Deletes and moves go through `Bash`. */
export const KIMI_EDIT_TOOLS: readonly string[] = Object.freeze(['Write', 'Edit']);

/** Tools whose `path` argument names one file. */
const KIMI_FILE_TOOLS = new Set(['Read', 'Write', 'Edit']);

export interface KimiToolCallRecord extends Record<string, unknown> {
  type: typeof KIMI_TOOL_CALL_RECORD_TYPE;
  sessionId: string;
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
}

/** Read the SessionUpdate from a persisted `session/update` envelope. */
export function readKimiACPUpdateEnvelope(
  record: Record<string, unknown>,
): Record<string, unknown> | null {
  if (record.method !== 'session/update') return null;
  const params = asRecord(record.params);
  return asRecord(params?.update) ?? null;
}

export function isKimiToolCallRecord(record: Record<string, unknown>): record is KimiToolCallRecord {
  return record.type === KIMI_TOOL_CALL_RECORD_TYPE
    && typeof record.toolCallId === 'string'
    && typeof record.toolName === 'string';
}

/**
 * Map one Kimi ACP SessionUpdate onto protocol events.
 *
 * `tool_call` and in-progress `tool_call_update` frames map to nothing: the
 * synthetic tool-call record stands in for them (see the file comment).
 * `usage_update` maps to nothing here too; the protocol folds it into the
 * turn's `complete` event.
 */
export function mapKimiAcpSessionUpdate(update: Record<string, unknown>): ProtocolEvent[] {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      const text = readACPText(update.content);
      return text ? [{ type: 'text', content: text }] : [];
    }
    case 'agent_thought_chunk': {
      const text = readACPText(update.content);
      return text ? [{ type: 'reasoning', content: text }] : [];
    }
    case 'tool_call_update': {
      const status = asString(update.status);
      if (status !== 'completed' && status !== 'failed') return [];
      return [{
        type: 'tool_result',
        toolResult: {
          id: asString(update.toolCallId),
          name: 'unknown',
          result: {
            success: status === 'completed',
            status,
            output: update.rawOutput ?? readContentText(update.content) ?? null,
          },
        },
      }];
    }
    default:
      return [];
  }
}

/** The tool call a synthetic `nimbalyst/kimi_tool_call` record stands for. */
export function mapKimiToolCallRecord(record: KimiToolCallRecord): ProtocolEvent[] {
  return [{
    type: 'tool_call',
    toolCall: {
      id: record.toolCallId,
      name: record.toolName,
      arguments: asRecord(record.input) ?? {},
    },
  }];
}

/**
 * Normalize Kimi's tool input for the host.
 *
 * Kimi's file tools take a workspace-relative `path`. The host's file
 * tracking, permission patterns, and tool cards read `file_path`, so add an
 * absolute `file_path` beside the original.
 */
export function normalizeKimiToolInput(
  toolName: string,
  input: Record<string, unknown>,
  workspacePath: string,
  resolvePath: (workspacePath: string, filePath: string) => string,
): Record<string, unknown> {
  if (!KIMI_FILE_TOOLS.has(toolName)) return input;
  const filePath = asString(input.path);
  if (!filePath || typeof input.file_path === 'string') return input;
  return { ...input, file_path: workspacePath ? resolvePath(workspacePath, filePath) : filePath };
}

/**
 * Parse the arguments Kimi streams as text while a tool call is pending.
 * Returns null until the text is complete JSON.
 */
export function parseStreamedKimiArguments(content: unknown): Record<string, unknown> | null {
  const text = readContentText(content);
  if (!text || !text.trimStart().startsWith('{')) return null;
  try {
    return asRecord(JSON.parse(text)) ?? null;
  } catch {
    return null;
  }
}

function readContentText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    const entry = asRecord(block);
    if (entry?.type !== 'content') continue;
    const text = readACPText(entry.content);
    if (text) return text;
  }
  return undefined;
}

function readACPText(value: unknown): string {
  const content = asRecord(value);
  if (content?.type === 'text' && typeof content.text === 'string') return content.text;
  if (content?.type === 'resource_link' && typeof content.uri === 'string') return content.uri;
  return '';
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
