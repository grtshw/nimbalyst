// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '@nimbalyst/runtime/ai/adapters/sessionStore';
import {
  DEFAULT_WORKSTREAM_GUTTER,
  SEED_WINDOW_MS,
  attentionByGroup,
  normalizeWorkstreamGutter,
  pinSession,
  reconcileWorkstreamGutter,
  resolvePins,
  setPinIcon,
  unpinSession,
  type WorkstreamGutterState,
} from '../workstreamGutterModel';

const NOW = 10 * SEED_WINDOW_MS;

function session(id: string, overrides: Partial<SessionMeta> = {}): SessionMeta {
  return {
    id,
    title: `Session ${id}`,
    provider: 'claude-code',
    model: 'claude-code:sonnet',
    sessionType: 'session',
    workspaceId: '/w',
    worktreeId: null,
    parentSessionId: null,
    childCount: 0,
    uncommittedCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
    messageCount: 1,
    isArchived: false,
    isPinned: false,
    ...overrides,
  } as SessionMeta;
}

function registry(...sessions: SessionMeta[]) {
  return new Map(sessions.map((s) => [s.id, s]));
}

const ws = (id: string, overrides: Partial<SessionMeta> = {}) =>
  session(id, { sessionType: 'workstream', messageCount: 0, ...overrides });

describe('reconcileWorkstreamGutter', () => {
  it('seeds recent workstreams and worktrees on the first run, oldest first, and skips single sessions', () => {
    const reg = registry(
      ws('b', { createdAt: 2 }),
      ws('a', { createdAt: 1 }),
      ws('stale', { updatedAt: NOW - SEED_WINDOW_MS - 1 }),
      session('wt', { worktreeId: 'w1', createdAt: 3 }),
      session('lone'),
    );
    const next = reconcileWorkstreamGutter(DEFAULT_WORKSTREAM_GUTTER, reg, NOW);
    expect(next.pins.map((p) => p.sessionId)).toEqual(['a', 'b', 'wt']);
    expect(new Set(next.seen)).toEqual(new Set(['session:a', 'session:b', 'session:stale', 'worktree:w1']));
    expect(next.seededAt).toBe(NOW);
  });

  it('does not auto-add an old workstream that the session list loads late', () => {
    const reg = registry(ws('old', { updatedAt: NOW - 1 }));
    const state: WorkstreamGutterState = { pins: [], seen: [], seededAt: NOW };
    expect(reconcileWorkstreamGutter(state, reg, NOW + 1)).toBe(state);
  });

  it('auto-adds a workstream it has not seen, and a session that gains its first child', () => {
    const seeded: WorkstreamGutterState = { pins: [], seen: [], seededAt: 0 };
    const reg = registry(session('parent', { childCount: 1 }), session('child', { parentSessionId: 'parent' }), ws('new'));
    const next = reconcileWorkstreamGutter(seeded, reg, NOW);
    expect(next.pins.map((p) => p.sessionId).sort()).toEqual(['new', 'parent']);
  });

  it('never brings back a parked workstream', () => {
    const reg = registry(ws('a'));
    const seeded = reconcileWorkstreamGutter(DEFAULT_WORKSTREAM_GUTTER, reg, NOW);
    const parked = unpinSession(seeded, reg, 'a');
    expect(reconcileWorkstreamGutter(parked, reg, NOW)).toBe(parked);
    expect(parked.pins).toEqual([]);
  });

  it('adds one button for a worktree with several sessions', () => {
    const reg = registry(
      session('wt1', { worktreeId: 'w', createdAt: 1 }),
      session('wt2', { worktreeId: 'w', createdAt: 2 }),
    );
    const next = reconcileWorkstreamGutter({ pins: [], seen: [], seededAt: 0 }, reg, NOW);
    expect(next.pins).toEqual([{ sessionId: 'wt1' }]);
  });

  it('never auto-adds a blitz, its runs in their own worktrees, or a super loop worktree', () => {
    const reg = registry(
      session('blitz', { sessionType: 'blitz', childCount: 2 }),
      session('run1', { parentSessionId: 'blitz', worktreeId: 'r1' }),
      session('run2', { parentSessionId: 'blitz', worktreeId: 'r2' }),
      session('loop', { worktreeId: 'loop-wt' }),
    );
    const next = reconcileWorkstreamGutter({ pins: [], seen: [], seededAt: 0 }, reg, NOW, new Set(['loop-wt']));
    expect(next.pins).toEqual([]);
  });
});

describe('resolvePins', () => {
  it('drops gone and archived sessions and keeps the first pin per group', () => {
    const reg = registry(ws('a'), session('child', { parentSessionId: 'a' }), session('old', { isArchived: true }));
    const state: WorkstreamGutterState = {
      pins: [{ sessionId: 'gone' }, { sessionId: 'old' }, { sessionId: 'a', icon: 'x' }, { sessionId: 'child' }],
      seen: [],
      seededAt: 0,
    };
    expect(resolvePins(state, reg)).toEqual([{ key: 'session:a', sessionId: 'a', icon: 'x', title: 'Session a' }]);
  });

  it('marks a worktree button so it can open the worktree last active session', () => {
    const reg = registry(session('wt', { worktreeId: 'w' }));
    expect(resolvePins({ pins: [{ sessionId: 'wt' }], seen: [], seededAt: 0 }, reg)[0]).toMatchObject({ key: 'worktree:w', worktreeId: 'w' });
  });

  it('follows a pinned session that moved under another workstream', () => {
    const reg = registry(ws('a'), session('moved', { parentSessionId: 'a' }));
    expect(resolvePins({ pins: [{ sessionId: 'moved' }], seen: [], seededAt: 0 }, reg)[0].sessionId).toBe('a');
  });

  it('counts a blitz under a workstream as part of that workstream', () => {
    const reg = registry(
      ws('a'),
      session('blitz', { sessionType: 'blitz', parentSessionId: 'a' }),
      session('run', { parentSessionId: 'blitz', worktreeId: 'run-wt' }),
    );
    const attention = attentionByGroup({ awaitingInput: [], running: [reg.get('run')!], unread: [] }, reg);
    expect(attention.get('session:a')).toEqual({ state: 'running', count: 1 });
  });
});

describe('pinSession', () => {
  it('inserts before a button and moves an existing pin instead of duplicating it', () => {
    const reg = registry(ws('a'), ws('b'), ws('c'));
    let state: WorkstreamGutterState = { pins: [{ sessionId: 'a' }, { sessionId: 'b', icon: 'x' }], seen: [], seededAt: 0 };
    state = pinSession(state, reg, 'c', 'a');
    expect(state.pins.map((p) => p.sessionId)).toEqual(['c', 'a', 'b']);
    state = pinSession(state, reg, 'b', 'c');
    expect(state.pins).toEqual([{ sessionId: 'b', icon: 'x' }, { sessionId: 'c' }, { sessionId: 'a' }]);
    expect(pinSession(state, reg, 'b').pins.map((p) => p.sessionId)).toEqual(['c', 'a', 'b']);
  });

  it('places by button, so hidden pins for unloaded sessions do not shift the slot', () => {
    const reg = registry(ws('a'), ws('b'), ws('c'));
    const state: WorkstreamGutterState = { pins: [{ sessionId: 'gone' }, { sessionId: 'a' }, { sessionId: 'b' }], seen: [], seededAt: 0 };
    expect(pinSession(state, reg, 'c', 'b').pins.map((p) => p.sessionId)).toEqual(['gone', 'a', 'c', 'b']);
  });
});

describe('task-level groups', () => {
  it('never shows a blitz or a super loop worktree, even when pinned', () => {
    const reg = registry(session('blitz', { sessionType: 'blitz', childCount: 1 }), session('loop', { worktreeId: 'loop-wt' }));
    const state: WorkstreamGutterState = { pins: [{ sessionId: 'blitz' }, { sessionId: 'loop' }], seen: [], seededAt: 0 };
    expect(resolvePins(state, reg, new Set(['loop-wt']))).toEqual([]);
  });
});

describe('merged pins', () => {
  it('merges a pin that moved under another pinned workstream for good', () => {
    const before = registry(ws('a'), ws('b'));
    const state: WorkstreamGutterState = { pins: [{ sessionId: 'a', icon: 'x' }, { sessionId: 'b' }], seen: ['session:a', 'session:b'], seededAt: 0 };
    const moved = registry(ws('b'), ws('a', { parentSessionId: 'b' }));
    const merged = reconcileWorkstreamGutter(state, moved, NOW);
    expect(merged.pins).toEqual([{ sessionId: 'b', icon: 'x' }]);
    expect(resolvePins(merged, before).map((p) => p.sessionId)).toEqual(['b']);
  });
});

describe('setPinIcon', () => {
  it('sets and clears the emoji', () => {
    const reg = registry(ws('a'));
    const set = setPinIcon({ pins: [{ sessionId: 'a' }], seen: [], seededAt: 0 }, reg, 'a', '🚀');
    expect(set.pins).toEqual([{ sessionId: 'a', icon: '🚀' }]);
    expect(setPinIcon(set, reg, 'a', undefined).pins).toEqual([{ sessionId: 'a' }]);
  });
});

describe('attentionByGroup', () => {
  it('prefers awaiting input over running over unread', () => {
    const reg = registry(ws('a'), session('x', { parentSessionId: 'a' }), session('y', { parentSessionId: 'a' }));
    const attention = attentionByGroup(
      { awaitingInput: [reg.get('y')!, reg.get('x')!], running: [], unread: [reg.get('a')!] },
      reg,
    );
    expect(attention.get('session:a')).toEqual({ state: 'awaiting', count: 2 });
  });
});

describe('normalizeWorkstreamGutter', () => {
  it('drops malformed entries and treats a missing seededAt as not yet seeded', () => {
    expect(normalizeWorkstreamGutter({ pins: [{ sessionId: 'a', icon: '' }, { nope: 1 }, 'x'] })).toEqual({
      pins: [{ sessionId: 'a' }],
      seen: [],
      seededAt: null,
    });
    expect(normalizeWorkstreamGutter(undefined)).toEqual(DEFAULT_WORKSTREAM_GUTTER);
  });
});
