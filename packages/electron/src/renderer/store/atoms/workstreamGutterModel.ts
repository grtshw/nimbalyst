/**
 * Workstream gutter: one navigation gutter button per workstream the user is
 * actively working on, in an order only the user changes.
 *
 * Pure model, no atoms. The persisted state is per workspace and lives in the
 * agent mode layout (`agenticCodingWindowState.workstreamGutter`).
 *
 * A pin is keyed by its "group": the worktree a session belongs to, or the top
 * of its session tree. Everything under that group (children, blitzes, super
 * loop runs) shares the button and counts toward its badge.
 */

import type { SessionMeta } from '@nimbalyst/runtime/ai/adapters/sessionStore';
import { isWorkstreamParentSession } from './sessionListFilter';

export interface WorkstreamGutterPin {
  /** The session the button opens. */
  sessionId: string;
  /** Emoji chosen by the user instead of the title's letters. */
  icon?: string;
}

export interface WorkstreamGutterState {
  /** Buttons, top to bottom. */
  pins: WorkstreamGutterPin[];
  /**
   * Group keys the gutter has already considered for auto-add. A group is
   * auto-added once, the first time it is seen, so a parked one stays parked.
   */
  seen: string[];
  /**
   * When the first run in this workspace seeded the gutter; `null` before.
   * Only groups active since then count as new, so a session list that loads
   * older sessions later does not flood the gutter.
   */
  seededAt: number | null;
}

export const DEFAULT_WORKSTREAM_GUTTER: WorkstreamGutterState = { pins: [], seen: [], seededAt: null };

/** Seeding adds workstreams active within this window. */
export const SEED_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

type Registry = ReadonlyMap<string, SessionMeta>;

export function normalizeWorkstreamGutter(value: unknown): WorkstreamGutterState {
  if (!value || typeof value !== 'object') return DEFAULT_WORKSTREAM_GUTTER;
  const raw = value as { pins?: unknown; seen?: unknown; seededAt?: unknown };
  const pins = Array.isArray(raw.pins)
    ? raw.pins.flatMap((pin): WorkstreamGutterPin[] => {
        if (!pin || typeof pin !== 'object') return [];
        const { sessionId, icon } = pin as { sessionId?: unknown; icon?: unknown };
        if (typeof sessionId !== 'string' || !sessionId) return [];
        return [typeof icon === 'string' && icon ? { sessionId, icon } : { sessionId }];
      })
    : [];
  const seen = Array.isArray(raw.seen) ? raw.seen.filter((k): k is string => typeof k === 'string') : [];
  const seededAt = typeof raw.seededAt === 'number' && Number.isFinite(raw.seededAt) ? raw.seededAt : null;
  return { pins, seen, seededAt };
}

/** The top of a session's tree, following parents of any type. */
export function topSessionId(sessionId: string, registry: Registry): string {
  const visited = new Set<string>();
  let current = sessionId;
  while (!visited.has(current)) {
    visited.add(current);
    const parentId = registry.get(current)?.parentSessionId;
    if (!parentId || !registry.has(parentId)) break;
    current = parentId;
  }
  return current;
}

/**
 * The group a session belongs to: the worktree of the top of its tree, or the
 * top itself. A blitz run sits in its own worktree under the blitz, so it
 * groups with the top of its tree, not with that worktree.
 */
export function groupKey(sessionId: string, registry: Registry): string {
  const topId = topSessionId(sessionId, registry);
  const worktreeId = registry.get(topId)?.worktreeId;
  if (worktreeId) return `worktree:${worktreeId}`;
  return `session:${topId}`;
}

/**
 * Groups that earn a button automatically: top-level workstreams and
 * worktrees. Blitzes and super loops are task level and never get one.
 */
function isAutoGroupRoot(session: SessionMeta, excludedWorktreeIds: ReadonlySet<string>): boolean {
  if (session.parentSessionId || !canHaveButton(session, excludedWorktreeIds)) return false;
  return !!session.worktreeId || isWorkstreamParentSession(session);
}

/** Each auto-eligible group once, with the session that represents it. */
function autoGroups(registry: Registry, excludedWorktreeIds: ReadonlySet<string>): Map<string, SessionMeta> {
  const groups = new Map<string, SessionMeta>();
  for (const session of registry.values()) {
    if (!isAutoGroupRoot(session, excludedWorktreeIds)) continue;
    const key = groupKey(session.id, registry);
    const existing = groups.get(key);
    // A worktree with several sessions is represented by its oldest one.
    if (!existing || session.createdAt < existing.createdAt) groups.set(key, session);
  }
  return groups;
}

export interface ResolvedWorkstreamPin {
  key: string;
  /** The session the button opens: the top of the group's tree. */
  sessionId: string;
  /** Set when the group is a worktree; the button opens its last active session. */
  worktreeId?: string;
  icon?: string;
  title: string;
}

/**
 * Turn saved pins into buttons. Drops pins whose session is gone or archived,
 * follows a pinned session that moved under another workstream to that
 * workstream's top, and keeps only the first pin for each group.
 */
export function resolvePins(
  state: WorkstreamGutterState,
  registry: Registry,
  /** Worktrees that belong to super loops; never shown, even if pinned before loops loaded. */
  excludedWorktreeIds: ReadonlySet<string> = new Set(),
): ResolvedWorkstreamPin[] {
  const out: ResolvedWorkstreamPin[] = [];
  const keys = new Set<string>();
  for (const pin of state.pins) {
    const session = registry.get(pin.sessionId);
    if (!session || session.isArchived) continue;
    const key = groupKey(pin.sessionId, registry);
    if (keys.has(key)) continue;
    const targetId = topSessionId(pin.sessionId, registry);
    // topSessionId only walks to parents in the registry, so this is defined.
    const target = registry.get(targetId)!;
    if (!canHaveButton(target, excludedWorktreeIds)) continue;
    keys.add(key);
    out.push({
      key,
      sessionId: targetId,
      ...(target.worktreeId ? { worktreeId: target.worktreeId } : {}),
      ...(pin.icon ? { icon: pin.icon } : {}),
      title: target.title,
    });
  }
  return out;
}

/** Blitzes and super loops are task level: no button, pinned or not. */
export function canHaveButton(top: SessionMeta, excludedWorktreeIds: ReadonlySet<string> = new Set()): boolean {
  if (top.isArchived || top.sessionType === 'blitz') return false;
  return !top.worktreeId || !excludedWorktreeIds.has(top.worktreeId);
}

/**
 * Rewrite loaded pins to the top of their group and drop later pins for a
 * group that already has one, so a pin that moved under another workstream
 * merges into it for good. Pins whose session is not loaded are kept as is.
 */
function canonicalPins(pins: WorkstreamGutterPin[], registry: Registry): WorkstreamGutterPin[] {
  const keys = new Set<string>();
  const out: WorkstreamGutterPin[] = [];
  let changed = false;
  for (const pin of pins) {
    if (!registry.has(pin.sessionId)) {
      out.push(pin);
      continue;
    }
    const key = groupKey(pin.sessionId, registry);
    if (keys.has(key)) {
      changed = true;
      continue;
    }
    keys.add(key);
    const top = topSessionId(pin.sessionId, registry);
    if (top !== pin.sessionId) changed = true;
    out.push(top === pin.sessionId ? pin : { ...pin, sessionId: top });
  }
  return changed ? out : pins;
}
/**
 * Seed on the first run, then auto-add any workstream or worktree the gutter
 * has not seen before. Returns the same object when nothing changes.
 */
export function reconcileWorkstreamGutter(
  input: WorkstreamGutterState,
  registry: Registry,
  now: number,
  /** Worktrees that belong to super loops. */
  excludedWorktreeIds: ReadonlySet<string> = new Set(),
): WorkstreamGutterState {
  const canonical = canonicalPins(input.pins, registry);
  const state = canonical === input.pins ? input : { ...input, pins: canonical };
  const groups = autoGroups(registry, excludedWorktreeIds);
  const pinnedKeys = new Set(resolvePins(state, registry).map((pin) => pin.key));

  if (state.seededAt === null) {
    const recent = [...groups.values()]
      .filter((session) => now - session.updatedAt <= SEED_WINDOW_MS)
      .sort((a, b) => a.createdAt - b.createdAt);
    const added = recent
      .filter((session) => !pinnedKeys.has(groupKey(session.id, registry)))
      .map((session) => ({ sessionId: session.id }));
    return { pins: [...state.pins, ...added], seen: [...groups.keys()], seededAt: now };
  }

  const seen = new Set(state.seen);
  const seededAt = state.seededAt;
  const fresh = [...groups.entries()]
    .filter(([key, session]) => !seen.has(key) && session.updatedAt >= seededAt)
    .sort(([, a], [, b]) => a.createdAt - b.createdAt);
  if (fresh.length === 0) return state;

  const added = fresh
    .filter(([key]) => !pinnedKeys.has(key))
    .map(([, session]) => ({ sessionId: session.id }));
  return {
    ...state,
    pins: [...state.pins, ...added],
    seen: [...state.seen, ...fresh.map(([key]) => key)],
  };
}

/**
 * Add a session's group to the gutter, or move it if it is already there,
 * placing it before the group of `beforeSessionId` (at the end when omitted
 * or when that is the same group). Anchoring to a button rather than an index
 * keeps hidden pins (unloaded or archived sessions) from shifting the slot.
 */
export function pinSession(
  state: WorkstreamGutterState,
  registry: Registry,
  sessionId: string,
  beforeSessionId?: string | null,
): WorkstreamGutterState {
  const key = groupKey(sessionId, registry);
  const sameGroup = (pin: WorkstreamGutterPin) => groupKey(pin.sessionId, registry) === key;
  const existing = state.pins.find(sameGroup);
  const rest = state.pins.filter((pin) => !sameGroup(pin));
  const pin: WorkstreamGutterPin = existing ?? { sessionId };
  const beforeKey = beforeSessionId ? groupKey(beforeSessionId, registry) : null;
  const at = beforeKey && beforeKey !== key
    ? rest.findIndex((p) => groupKey(p.sessionId, registry) === beforeKey)
    : -1;
  const index = at === -1 ? rest.length : at;
  return { ...state, pins: [...rest.slice(0, index), pin, ...rest.slice(index)] };
}

/** Remove a session's group from the gutter. It stays seen, so it stays parked. */
export function unpinSession(
  state: WorkstreamGutterState,
  registry: Registry,
  sessionId: string,
): WorkstreamGutterState {
  const key = groupKey(sessionId, registry);
  return { ...state, pins: state.pins.filter((pin) => groupKey(pin.sessionId, registry) !== key) };
}

export function isSessionPinned(state: WorkstreamGutterState, registry: Registry, sessionId: string): boolean {
  const key = groupKey(sessionId, registry);
  return resolvePins(state, registry).some((pin) => pin.key === key);
}

/** Set or clear (`undefined`) the emoji on a session's button. */
export function setPinIcon(
  state: WorkstreamGutterState,
  registry: Registry,
  sessionId: string,
  icon: string | undefined,
): WorkstreamGutterState {
  const key = groupKey(sessionId, registry);
  return {
    ...state,
    pins: state.pins.map((pin) => {
      if (groupKey(pin.sessionId, registry) !== key) return pin;
      return icon ? { ...pin, icon } : { sessionId: pin.sessionId };
    }),
  };
}

export type WorkstreamAttention = 'awaiting' | 'running' | 'unread' | null;

/**
 * Highest attention state per group, and how many of the group's sessions are
 * in it, from the sessions already classified by `agentSessionAttentionAtom`.
 * Priority: awaiting input, running, unread.
 */
export function attentionByGroup(
  groups: { awaitingInput: SessionMeta[]; running: SessionMeta[]; unread: SessionMeta[] },
  registry: Registry,
): Map<string, { state: Exclude<WorkstreamAttention, null>; count: number }> {
  const out = new Map<string, { state: Exclude<WorkstreamAttention, null>; count: number }>();
  const mark = (sessions: SessionMeta[], state: Exclude<WorkstreamAttention, null>) => {
    for (const session of sessions) {
      const key = groupKey(session.id, registry);
      const current = out.get(key);
      if (!current) out.set(key, { state, count: 1 });
      else if (current.state === state) current.count += 1;
    }
  };
  mark(groups.awaitingInput, 'awaiting');
  mark(groups.running, 'running');
  mark(groups.unread, 'unread');
  return out;
}
