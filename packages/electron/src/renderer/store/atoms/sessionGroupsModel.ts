/**
 * Saved session groups: tabs above the Agent mode session list.
 *
 * A group is a saved rule. A tag group holds every session carrying any of its
 * tags; a tracker group holds every session linked to one tracker item. Inside
 * a group the list is arranged by phase instead of by date.
 *
 * Pure functions only, so the rules can be tested without the store. The
 * groups themselves are saved with the session list layout (see agentMode.ts).
 */

import type { SessionMeta } from '@nimbalyst/runtime';
import { getEffectiveSessionPhase, type SessionPhase } from './sessionKanban';

export type SessionGroupKind = 'tag' | 'tracker';

/** A phase heading inside a group: one of the board phases, or no phase at all. */
export type SessionGroupPhaseKey = SessionPhase | 'unphased';

export interface SessionGroup {
  id: string;
  name: string;
  kind: SessionGroupKind;
  /** Tag group: sessions carrying any of these tags. */
  tags: string[];
  /** Tracker group: sessions linked to this tracker item. */
  trackerItemId?: string;
  /** Tracker group: the item's title when the group was saved, shown if the item is not loaded. */
  trackerItemLabel?: string;
  /** Phase headings the user has folded in this group. */
  collapsedPhases: SessionGroupPhaseKey[];
  /** The session last open while this group was the active tab. */
  lastSessionId?: string;
}

/** Heading order inside a group. Work in flight first, then finished and parked work. */
export const SESSION_GROUP_PHASE_ORDER: SessionGroupPhaseKey[] = [
  'planning',
  'implementing',
  'validating',
  'complete',
  'backlog',
  'unphased',
];

/** Headings a new group starts with folded. */
export const DEFAULT_COLLAPSED_GROUP_PHASES: SessionGroupPhaseKey[] = ['complete', 'backlog', 'unphased'];

export const SESSION_GROUP_PHASE_LABELS: Record<SessionGroupPhaseKey, string> = {
  planning: 'Planning',
  implementing: 'Implementing',
  validating: 'Validating',
  complete: 'Complete',
  backlog: 'Backlog',
  unphased: 'No phase',
};

const PHASE_KEYS = new Set<string>(SESSION_GROUP_PHASE_ORDER);

/** Lower is more active. Used to place a row that spans several sessions (a worktree). */
const PHASE_ACTIVITY: Record<SessionGroupPhaseKey, number> = {
  implementing: 0,
  validating: 1,
  planning: 2,
  backlog: 3,
  complete: 4,
  unphased: 5,
};

/** The list group key for a phase heading. Kept apart from the date group names. */
export function phaseGroupKey(phase: SessionGroupPhaseKey): `phase:${SessionGroupPhaseKey}` {
  return `phase:${phase}`;
}

export function parsePhaseGroupKey(key: string): SessionGroupPhaseKey | null {
  if (!key.startsWith('phase:')) return null;
  const phase = key.slice('phase:'.length);
  return PHASE_KEYS.has(phase) ? (phase as SessionGroupPhaseKey) : null;
}

export function toPhaseKey(phase: string | undefined | null): SessionGroupPhaseKey {
  return phase && PHASE_KEYS.has(phase) && phase !== 'unphased' ? (phase as SessionPhase) : 'unphased';
}

/** The phase heading a root row sits under: its own phase, or its children's most active one. */
export function sessionGroupPhaseOf(
  session: SessionMeta,
  registry: ReadonlyMap<string, SessionMeta>,
): SessionGroupPhaseKey {
  return toPhaseKey(getEffectiveSessionPhase(registry.get(session.id) ?? session, registry));
}

/** The most active phase among several sessions (a worktree row holds more than one). */
export function mostActivePhase(phases: Iterable<SessionGroupPhaseKey>): SessionGroupPhaseKey {
  let best: SessionGroupPhaseKey = 'unphased';
  for (const phase of phases) {
    if (PHASE_ACTIVITY[phase] < PHASE_ACTIVITY[best]) best = phase;
  }
  return best;
}

/** Context a tracker group needs: the ids of sessions linked to its item. */
export interface SessionGroupContext {
  registry: ReadonlyMap<string, SessionMeta>;
  /** Session ids linked to a tracker item, merging both directions of the link. */
  linkedSessionIds: (trackerItemId: string) => ReadonlySet<string>;
}

/** Whether one session, on its own, belongs to a group. */
export function sessionMatchesGroup(
  session: SessionMeta,
  group: SessionGroup,
  ctx: SessionGroupContext,
): boolean {
  if (group.kind === 'tag') {
    if (group.tags.length === 0) return false;
    const tags = session.tags ?? [];
    return group.tags.some(tag => tags.includes(tag));
  }
  if (!group.trackerItemId) return false;
  if (session.linkedTrackerItemIds?.includes(group.trackerItemId)) return true;
  return ctx.linkedSessionIds(group.trackerItemId).has(session.id);
}

/**
 * Whether a root row belongs to a group: the root itself, or any session nested
 * under it. A parent whose workers carry the tag is listed with its workers.
 */
export function rootMatchesGroup(
  root: SessionMeta,
  group: SessionGroup,
  ctx: SessionGroupContext,
  childrenByParent: ReadonlyMap<string, readonly SessionMeta[]>,
): boolean {
  const stack: SessionMeta[] = [root];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const session = stack.pop()!;
    if (seen.has(session.id)) continue;
    seen.add(session.id);
    if (sessionMatchesGroup(ctx.registry.get(session.id) ?? session, group, ctx)) return true;
    for (const child of childrenByParent.get(session.id) ?? []) stack.push(child);
  }
  return false;
}

/** Children of every session in the registry, for walking a tree downwards. */
export function childrenByParentIndex(
  registry: ReadonlyMap<string, SessionMeta>,
): Map<string, SessionMeta[]> {
  const index = new Map<string, SessionMeta[]>();
  for (const session of registry.values()) {
    if (!session.parentSessionId) continue;
    const siblings = index.get(session.parentSessionId);
    if (siblings) siblings.push(session);
    else index.set(session.parentSessionId, [session]);
  }
  return index;
}

/**
 * The number shown on a group's tab: its root rows that are not complete.
 * Backlog and sessions with no phase count; they are not finished.
 */
export function countOpenRootsInGroup(
  roots: readonly SessionMeta[],
  group: SessionGroup | null,
  ctx: SessionGroupContext,
  childrenByParent: ReadonlyMap<string, readonly SessionMeta[]>,
): number {
  let count = 0;
  for (const root of roots) {
    if (group && !rootMatchesGroup(root, group, ctx, childrenByParent)) continue;
    if (sessionGroupPhaseOf(root, ctx.registry) === 'complete') continue;
    count++;
  }
  return count;
}

/** Sort a group's rows into phase headings, in heading order, leaving out empty headings. */
export function bucketByPhase<T>(
  items: readonly T[],
  phaseOf: (item: T) => SessionGroupPhaseKey,
): [SessionGroupPhaseKey, T[]][] {
  const buckets = new Map<SessionGroupPhaseKey, T[]>();
  for (const item of items) {
    const phase = phaseOf(item);
    const bucket = buckets.get(phase);
    if (bucket) bucket.push(item);
    else buckets.set(phase, [item]);
  }
  return SESSION_GROUP_PHASE_ORDER
    .filter(phase => buckets.has(phase))
    .map(phase => [phase, buckets.get(phase)!]);
}

export function createSessionGroupId(): string {
  return `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Read saved groups defensively. A malformed entry is dropped rather than
 * allowed to break the session list on every launch.
 */
export function normalizeSessionGroups(raw: unknown): SessionGroup[] {
  if (!Array.isArray(raw)) return [];
  const groups: SessionGroup[] = [];
  const ids = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const value = entry as Record<string, unknown>;
    if (typeof value.id !== 'string' || !value.id || ids.has(value.id)) continue;
    if (typeof value.name !== 'string') continue;
    const kind: SessionGroupKind = value.kind === 'tracker' ? 'tracker' : 'tag';
    const tags = Array.isArray(value.tags)
      ? value.tags.filter((tag): tag is string => typeof tag === 'string' && tag.length > 0)
      : [];
    const collapsedPhases = Array.isArray(value.collapsedPhases)
      ? value.collapsedPhases.filter((phase): phase is SessionGroupPhaseKey => typeof phase === 'string' && PHASE_KEYS.has(phase))
      : [...DEFAULT_COLLAPSED_GROUP_PHASES];
    ids.add(value.id);
    groups.push({
      id: value.id,
      name: value.name,
      kind,
      tags,
      trackerItemId: typeof value.trackerItemId === 'string' ? value.trackerItemId : undefined,
      trackerItemLabel: typeof value.trackerItemLabel === 'string' ? value.trackerItemLabel : undefined,
      collapsedPhases,
      lastSessionId: typeof value.lastSessionId === 'string' ? value.lastSessionId : undefined,
    });
  }
  return groups;
}

/** Move one group left (-1) or right (+1). Returns the same array when it cannot move. */
export function moveSessionGroup(groups: readonly SessionGroup[], id: string, direction: -1 | 1): SessionGroup[] {
  const index = groups.findIndex(group => group.id === id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= groups.length) return groups as SessionGroup[];
  const next = [...groups];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
