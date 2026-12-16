// @vitest-environment node

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';
import { KimiACPProtocol } from '../KimiACPProtocol';
import type { GrokACPPermissionRequest } from '../GrokACPProtocol';
import type { ProtocolEvent } from '../ProtocolInterface';
import { HeadlessAgentRawParser } from '../../transcript/parsers/HeadlessAgentRawParser';
import type { RawMessage } from '../../transcript/TranscriptTransformer';

function mockAgentPath(): string {
  return fileURLToPath(new URL('./fixtures/mockKimiAcpAgent.mjs', import.meta.url));
}

function auditRows(auditPath: string): Array<{ method: string; params: any }> {
  return fs.readFileSync(auditPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function runTurn(model: string) {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nimbalyst-kimi-acp-')));
  const auditPath = path.join(workspace, 'audit.ndjson');
  const permissions: GrokACPPermissionRequest[] = [];
  const protocol = new KimiACPProtocol({
    command: process.execPath,
    args: [mockAgentPath()],
    env: { KIMI_ACP_TEST_AUDIT_PATH: auditPath },
    onPermissionRequest: async (request) => {
      permissions.push(request);
      return { decision: 'allow', scope: 'once' };
    },
  });
  try {
    const session = await protocol.createSession({ workspacePath: workspace, model });
    const events: ProtocolEvent[] = [];
    for await (const event of protocol.sendMessage(session, { content: 'go', sessionId: 'nim-1' })) {
      events.push(event);
    }
    return { workspace, session, events, permissions, audit: auditRows(auditPath) };
  } finally {
    protocol.destroy();
  }
}

describe('KimiACPProtocol', () => {
  it('emits each tool call once, with its input, even when Kimi asks before sending rawInput', async () => {
    const { workspace, events, permissions } = await runTurn('kimi-code:default');

    // The shared ACP client also shows a preview card beside each permission
    // prompt; it repeats the same id, which the transcript treats as one call.
    const calls = events
      .filter((event) => event.type === 'tool_call')
      .filter((event) => (event.metadata?.rawEvent as { type?: string } | undefined)?.type !== 'session/request_permission_preview')
      .map((event) => event.toolCall);
    expect(calls).toEqual([
      { id: '0:tool_read', name: 'Read', arguments: { path: 'a.txt', file_path: path.join(workspace, 'a.txt') } },
      {
        id: '0:tool_write',
        name: 'Write',
        arguments: { path: 'b.txt', content: 'done\n', file_path: path.join(workspace, 'b.txt') },
      },
    ]);

    // The permission prompt is decided on the streamed input, under the host's tool name.
    expect(permissions).toHaveLength(1);
    expect(permissions[0].toolName).toBe('Write');
    expect(permissions[0].toolInput).toEqual({
      path: 'b.txt',
      content: 'done\n',
      file_path: path.join(workspace, 'b.txt'),
    });

    const results = events.filter((event) => event.type === 'tool_result').map((event) => event.toolResult?.id);
    expect(results).toEqual(['0:tool_read', '0:tool_write']);
  });

  it('reports the context fill Kimi sends after the prompt response', async () => {
    const { events } = await runTurn('kimi-code:default');
    const complete = events.find((event) => event.type === 'complete');
    expect(complete).toMatchObject({ contextFillTokens: 13398, contextWindow: 1048576 });
  });

  it('selects an offered model through the model config option and skips unknown ones', async () => {
    const chosen = await runTurn('kimi-code:kimi-code/kimi-for-coding');
    expect(chosen.audit.filter((row) => row.method === 'session/set_config_option').map((row) => row.params))
      .toEqual([{ sessionId: 'session_mock', configId: 'model', value: 'kimi-code/kimi-for-coding' }]);
    expect(chosen.session.appliedModel).toBe('kimi-code/kimi-for-coding');

    for (const model of ['kimi-code:default', 'kimi-code:kimi-code/retired']) {
      const skipped = await runTurn(model);
      expect(skipped.audit.some((row) => row.method === 'session/set_config_option')).toBe(false);
      expect(skipped.session.appliedModel).toBe('kimi-code/k3.1-pro');
    }
  });

  it('replays persisted rows into the same tool calls, with input, in the transcript', async () => {
    const { workspace, events } = await runTurn('kimi-code:default');
    const parser = new HeadlessAgentRawParser('kimi-code');
    const createdAt = new Date();
    const descriptors = [];
    let id = 0;
    for (const event of events) {
      if (event.type !== 'raw_event') continue;
      const msg = {
        id: ++id,
        sessionId: 'nim-1',
        source: 'kimi-code',
        direction: 'output',
        content: JSON.stringify(event.metadata?.rawEvent),
        createdAt,
      } as unknown as RawMessage;
      descriptors.push(...await parser.parseMessage(msg, {} as never));
    }

    const started = descriptors.filter((d) => d.type === 'tool_call_started');
    expect(started.map((d) => [d.providerToolCallId, d.toolName, d.arguments])).toEqual([
      ['0:tool_read', 'Read', { path: 'a.txt', file_path: path.join(workspace, 'a.txt') }],
      ['0:tool_write', 'Write', { path: 'b.txt', content: 'done\n', file_path: path.join(workspace, 'b.txt') }],
    ]);
    expect(descriptors.filter((d) => d.type === 'tool_call_completed').map((d) => d.providerToolCallId))
      .toEqual(['0:tool_read', '0:tool_write']);
  });
});
