#!/usr/bin/env node

// Replays the frame order `kimi acp` (Kimi Code CLI 2.7.3) produced for a
// "read a.txt, then write b.txt" turn, captured 2026-12-16:
//
// - `tool_call` arrives `pending` with no input; the input streams as JSON text.
// - For a tool that asks, `session/request_permission` comes BEFORE the
//   update that finally carries `rawInput`.
// - `usage_update` arrives after the `session/prompt` response.

import fs from 'node:fs';
import { Readable, Writable } from 'node:stream';
import {
  AgentSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
} from '@agentclientprotocol/sdk';

const auditPath = process.env.KIMI_ACP_TEST_AUDIT_PATH;

function audit(method, params) {
  if (!auditPath) return;
  fs.appendFileSync(auditPath, `${JSON.stringify({ method, params })}\n`, 'utf8');
}

function modelOption(currentValue) {
  return {
    type: 'select',
    id: 'model',
    name: 'Model',
    category: 'model',
    currentValue,
    options: [
      { value: 'kimi-code/k3.1-pro', name: 'K3.1 Pro' },
      { value: 'kimi-code/kimi-for-coding', name: 'K2.8 Preview' },
    ],
  };
}

class MockKimiAcpAgent {
  constructor(connection) {
    this.connection = connection;
    this.model = 'kimi-code/k3.1-pro';
  }

  async initialize(params) {
    audit('initialize', params);
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true },
      agentInfo: { name: 'Kimi Code CLI', version: '2.7.3' },
    };
  }

  async newSession(params) {
    audit('session/new', params);
    return { sessionId: 'session_mock', configOptions: [modelOption(this.model)] };
  }

  async loadSession(params) {
    audit('session/load', params);
    return { configOptions: [modelOption(this.model)] };
  }

  async setSessionConfigOption(params) {
    audit('session/set_config_option', params);
    if (params.configId !== 'model') throw new Error('unknown config option');
    this.model = params.value;
    return { configOptions: [modelOption(this.model)] };
  }

  async authenticate() {
    return {};
  }

  async cancel() {}

  async prompt(params) {
    audit('session/prompt', params);
    const sessionId = params.sessionId;
    const update = (body) => this.connection.sessionUpdate({ sessionId, update: body });
    const text = (value) => [{ type: 'content', content: { type: 'text', text: value } }];

    await update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Read first.' } });

    // Read: no permission; rawInput lands on an in-progress update.
    const readId = '0:tool_read';
    await update({ sessionUpdate: 'tool_call', toolCallId: readId, title: 'Read', kind: 'read', status: 'pending', content: text('') });
    await update({ sessionUpdate: 'tool_call_update', toolCallId: readId, status: 'in_progress', content: text('{"path": "a.t') });
    await update({ sessionUpdate: 'tool_call_update', toolCallId: readId, status: 'in_progress', content: text('{"path": "a.txt"}') });
    await update({ sessionUpdate: 'tool_call_update', toolCallId: readId, title: 'Reading a.txt', kind: 'read', status: 'in_progress', rawInput: { path: 'a.txt' } });
    await update({ sessionUpdate: 'tool_call_update', toolCallId: readId, status: 'completed', content: text('1\thello'), rawOutput: '1\thello' });

    // Write: permission comes before the rawInput update.
    const writeId = '0:tool_write';
    await update({ sessionUpdate: 'tool_call', toolCallId: writeId, title: 'Write', kind: 'edit', status: 'pending', content: text('') });
    await update({ sessionUpdate: 'tool_call_update', toolCallId: writeId, status: 'in_progress', content: text('{"path": "b.txt", "content": "done\\n"}') });
    const permission = await this.connection.requestPermission({
      sessionId,
      options: [
        { optionId: 'approve_once', name: 'Approve once', kind: 'allow_once' },
        { optionId: 'approve_always', name: 'Approve for this session', kind: 'allow_always' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
      toolCall: { toolCallId: writeId, title: 'Write', content: text('Requesting approval to Writing b.txt') },
    });
    audit('permission:outcome', permission);
    await update({ sessionUpdate: 'tool_call_update', toolCallId: writeId, title: 'Writing b.txt', kind: 'edit', status: 'in_progress', rawInput: { path: 'b.txt', content: 'done\n' } });
    await update({ sessionUpdate: 'tool_call_update', toolCallId: writeId, status: 'completed', content: text('Wrote 5 bytes to b.txt'), rawOutput: 'Wrote 5 bytes to b.txt' });

    await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } });

    // Kimi reports context use only after it has answered the prompt.
    setTimeout(() => {
      void update({ sessionUpdate: 'usage_update', used: 13398, size: 1048576 });
    }, 5);
    return { stopReason: 'end_turn' };
  }
}

const stream = ndJsonStream(
  Writable.toWeb(process.stdout),
  Readable.toWeb(process.stdin),
);
new AgentSideConnection((connection) => new MockKimiAcpAgent(connection), stream);
