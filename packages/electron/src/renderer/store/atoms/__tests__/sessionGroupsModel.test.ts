// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '@nimbalyst/runtime';
import {
  bucketByPhase,
  childrenByParentIndex,
  countOpenRootsInGroup,
  DEFAULT_COLLAPSED_GROUP_PHASES,
  mostActivePhase,
  moveSessionGroup,
  normalizeSessionGroups,
  parsePhaseGroupKey,
  phaseGroupKey,
  rootMatchesGroup,
  sessionGroupPhaseOf,
  sessionMatchesGroup,
  type SessionGroup,
  type SessionGroupContext,
} from '../sessionGroupsModel';
import { mergeWithDefaults } from '../agentMode';

function session(overrides: Partial<SessionMeta> & Pick<SessionMeta, 'id'>): SessionMeta {
  const { id, ...rest } = overrides;
  return {
    id,
    title: id,
    provider: 'test',
    sessionType: 'session',
    workspaceId: '/workspace',
    worktreeId: null,
    parentSessionId: null,
    childCount: 0,
    uncommittedCount: 0,
    createdAt: 1,
    updatedAt: 1,
    messageCount: 1,
    isArchived: false,
    isPinned: false,
    ...rest,
  };
}

function group(overrides: Partial<SessionGroup>): SessionGroup {
  return { id: 'g', name: 'Group', kind: 'tag', tags: [], collapsedPhases: [], ...overrides };
}

function context(sessions: SessionMeta[], linked: Record<string, string[]> = {}): SessionGroupContext {
  const registry = new Map(sessions.map(s => [s.id, s]));
  return { registry, linkedSessionIds: id => new Set(linked[id] ?? []) };
}

describe('session group membership', () => {
  it('a tag group holds sessions carrying any of its tags', () => {
    const ctx = context([]);
    const g = group({ tags: ['engines', 'security'] });
    expect(sessionMatchesGroup(session({ id: 'a', tags: ['security'] }), g, ctx)).toBe(true);
    expect(sessionMatchesGroup(session({ id: 'b', tags: ['other'] }), g, ctx)).toBe(false);
    expect(sessionMatchesGroup(session({ id: 'c' }), g, ctx)).toBe(false);
  });

  it('a tag group with no tags holds nothing', () => {
    expect(sessionMatchesGroup(session({ id: 'a', tags: ['x'] }), group({ tags: [] }), context([]))).toBe(false);
  });

  it('a tracker group holds sessions linked from either side', () => {
    const ctx = context([], { item1: ['from-item'] });
    const g = group({ kind: 'tracker', trackerItemId: 'item1' });
    expect(sessionMatchesGroup(session({ id: 'from-session', linkedTrackerItemIds: ['item1'] }), g, ctx)).toBe(true);
    expect(sessionMatchesGroup(session({ id: 'from-item' }), g, ctx)).toBe(true);
    expect(sessionMatchesGroup(session({ id: 'other', linkedTrackerItemIds: ['item2'] }), g, ctx)).toBe(false);
  });

  it('a tracker group ignores tags', () => {
    const g = group({ kind: 'tracker', trackerItemId: 'item1', tags: ['engines'] });
    expect(sessionMatchesGroup(session({ id: 'a', tags: ['engines'] }), g, context([]))).toBe(false);
  });

  it('a parent is listed when one of its workers matches, at any depth', () => {
    const parent = session({ id: 'parent', childCount: 1 });
    const worker = session({ id: 'worker', parentSessionId: 'parent', childCount: 1 });
    const grandchild = session({ id: 'grandchild', parentSessionId: 'worker', tags: ['engines'] });
    const all = [parent, worker, grandchild];
    const ctx = context(all);
    const children = childrenByParentIndex(ctx.registry);
    expect(rootMatchesGroup(parent, group({ tags: ['engines'] }), ctx, children)).toBe(true);
    expect(rootMatchesGroup(parent, group({ tags: ['other'] }), ctx, children)).toBe(false);
  });
});

describe('phases inside a group', () => {
  it('a session without a phase sits under No phase', () => {
    const s = session({ id: 'a' });
    expect(sessionGroupPhaseOf(s, context([s]).registry)).toBe('unphased');
  });

  it('a parent without its own phase takes its most active worker phase', () => {
    const parent = session({ id: 'parent', childCount: 2 });
    const done = session({ id: 'done', parentSessionId: 'parent', phase: 'complete' });
    const busy = session({ id: 'busy', parentSessionId: 'parent', phase: 'implementing' });
    expect(sessionGroupPhaseOf(parent, context([parent, done, busy]).registry)).toBe('implementing');
  });

  it('headings follow the agreed order and empty headings are left out', () => {
    const items = ['backlog', 'planning', 'unphased', 'complete', 'planning'] as const;
    const buckets = bucketByPhase([...items], phase => phase);
    expect(buckets.map(([phase, rows]) => [phase, rows.length])).toEqual([
      ['planning', 2],
      ['complete', 1],
      ['backlog', 1],
      ['unphased', 1],
    ]);
  });

  it('a worktree row sits under its most active session phase', () => {
    expect(mostActivePhase(['complete', 'validating', 'backlog'])).toBe('validating');
    expect(mostActivePhase([])).toBe('unphased');
  });

  it('phase heading keys round-trip and never collide with date headings', () => {
    expect(parsePhaseGroupKey(phaseGroupKey('validating'))).toBe('validating');
    expect(parsePhaseGroupKey('Today')).toBeNull();
    expect(parsePhaseGroupKey('phase:nonsense')).toBeNull();
  });
});

describe('tab counts', () => {
  it('count root rows that are not complete, including backlog and no phase', () => {
    const sessions = [
      session({ id: 'a', tags: ['x'], phase: 'planning' }),
      session({ id: 'b', tags: ['x'], phase: 'complete' }),
      session({ id: 'c', tags: ['x'], phase: 'backlog' }),
      session({ id: 'd', tags: ['x'] }),
      session({ id: 'e', tags: ['y'], phase: 'planning' }),
    ];
    const ctx = context(sessions);
    const children = childrenByParentIndex(ctx.registry);
    expect(countOpenRootsInGroup(sessions, group({ tags: ['x'] }), ctx, children)).toBe(3);
    expect(countOpenRootsInGroup(sessions, null, ctx, children)).toBe(4);
  });
});

describe('saved groups', () => {
  it('drops malformed entries and fills defaults', () => {
    const groups = normalizeSessionGroups([
      { id: 'a', name: 'A', kind: 'tag', tags: ['x', 3], collapsedPhases: ['complete', 'bogus'] },
      { id: 'a', name: 'duplicate id' },
      { name: 'no id' },
      null,
      { id: 'b', name: 'B', kind: 'tracker', trackerItemId: 'item1' },
    ]);
    expect(groups).toEqual([
      { id: 'a', name: 'A', kind: 'tag', tags: ['x'], trackerItemId: undefined, trackerItemLabel: undefined, collapsedPhases: ['complete'], lastSessionId: undefined },
      { id: 'b', name: 'B', kind: 'tracker', tags: [], trackerItemId: 'item1', trackerItemLabel: undefined, collapsedPhases: DEFAULT_COLLAPSED_GROUP_PHASES, lastSessionId: undefined },
    ]);
    expect(normalizeSessionGroups('nope')).toEqual([]);
  });

  it('restores the active tab only when its group still exists', () => {
    const saved = { sessionGroups: [{ id: 'a', name: 'A', kind: 'tag', tags: ['x'] }] };
    expect(mergeWithDefaults({ sessionHistoryLayout: { ...saved, activeSessionGroupId: 'a' } } as never).sessionHistoryLayout.activeSessionGroupId).toBe('a');
    expect(mergeWithDefaults({ sessionHistoryLayout: { ...saved, activeSessionGroupId: 'gone' } } as never).sessionHistoryLayout.activeSessionGroupId).toBeNull();
    expect(mergeWithDefaults(undefined).sessionHistoryLayout.sessionGroups).toEqual([]);
  });

  it('moves a group one place and stops at the ends', () => {
    const groups = [group({ id: 'a' }), group({ id: 'b' }), group({ id: 'c' })];
    expect(moveSessionGroup(groups, 'b', -1).map(g => g.id)).toEqual(['b', 'a', 'c']);
    expect(moveSessionGroup(groups, 'c', 1)).toBe(groups);
  });
});
