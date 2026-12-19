/**
 * Workstream gutter state: per-workspace pins, loaded from and saved to the
 * workspace state under `workstreamGutter`. The rules live in
 * `workstreamGutterModel.ts`; this file only loads, saves and derives.
 *
 * Writes read the saved state first and change only that, the same way the
 * manual session order does (#2028), so two windows on one project do not
 * overwrite each other's pins.
 */

import { atom } from 'jotai';
import type { SessionMeta } from '@nimbalyst/runtime/ai/adapters/sessionStore';
import { atomFamily } from '../debug/atomFamilyRegistry';
import {
  agentSessionAttentionAtom,
  sessionListLoadedWorkspaceAtom,
  sessionListRootAtom,
  sessionRegistryAtom,
} from './sessions';
import { selectedMachineAtom } from './remoteMachines';
import { superLoopRegistryAtom } from './superLoop';
import {
  attentionByGroup,
  groupKey,
  normalizeWorkstreamGutter,
  reconcileWorkstreamGutter,
  resolvePins,
  type ResolvedWorkstreamPin,
  type WorkstreamAttention,
  type WorkstreamGutterState,
} from './workstreamGutterModel';

/** `null` until loaded from the workspace state. */
export const workstreamGutterStateAtom = atomFamily((_workspacePath: string) =>
  atom<WorkstreamGutterState | null>(null),
);

/** This workspace's local sessions. Remote-host sessions never get buttons. */
export const workstreamGutterRegistryAtom = atomFamily((workspacePath: string) =>
  atom((get) => {
    const registry = get(sessionRegistryAtom);
    const local = new Map<string, SessionMeta>();
    for (const [id, session] of registry) {
      if (session.workspaceId === workspacePath && !session.remoteHostDeviceId) local.set(id, session);
    }
    return local;
  }),
);

export interface WorkstreamGutterButton extends ResolvedWorkstreamPin {
  attention: WorkstreamAttention;
  /** Sessions in the button's group that are in the `attention` state. */
  attentionCount: number;
}

export const workstreamGutterButtonsAtom = atomFamily((workspacePath: string) =>
  atom<WorkstreamGutterButton[]>((get) => {
    const state = get(workstreamGutterStateAtom(workspacePath));
    if (!state) return [];
    const registry = get(workstreamGutterRegistryAtom(workspacePath));
    const attention = attentionByGroup(get(agentSessionAttentionAtom), registry);
    return resolvePins(state, registry, get(superLoopWorktreeIdsAtom)).map((pin) => {
      const entry = attention.get(pin.key);
      return { ...pin, attention: entry?.state ?? null, attentionCount: entry?.count ?? 0 };
    });
  }),
);

/** Group key the session list was narrowed to by clicking a gutter button. Not saved. */
export const workstreamListScopeAtom = atomFamily((_workspacePath: string) => atom<string | null>(null));

/**
 * The workstream the session list shows, or `null` for every session. Taking
 * a button out of the gutter, or looking at another machine, lifts the scope.
 */
export const activeWorkstreamListScopeAtom = atomFamily((workspacePath: string) =>
  atom<string | null>((get) => {
    const key = get(workstreamListScopeAtom(workspacePath));
    if (!key || get(selectedMachineAtom(workspacePath))) return null;
    return get(workstreamGutterButtonsAtom(workspacePath)).some((button) => button.key === key) ? key : null;
  }),
);

/** The gutter button the session list is narrowed to, or `null` for every session. */
export const workstreamListScopeButtonAtom = atomFamily((workspacePath: string) =>
  atom<WorkstreamGutterButton | null>((get) => {
    const key = get(activeWorkstreamListScopeAtom(workspacePath));
    return get(workstreamGutterButtonsAtom(workspacePath)).find((button) => button.key === key) ?? null;
  }),
);

/** Its title. */
export const workstreamListScopeTitleAtom = atomFamily((workspacePath: string) =>
  atom((get) => get(workstreamListScopeButtonAtom(workspacePath))?.title ?? null),
);

/** The session list's rows, narrowed to one workstream while a gutter button scopes it. */
export const scopedSessionListRootAtom = atomFamily((workspacePath: string) =>
  atom((get) => {
    const sessions = get(sessionListRootAtom);
    const key = get(activeWorkstreamListScopeAtom(workspacePath));
    if (!key) return sessions;
    const registry = get(sessionRegistryAtom);
    return sessions.filter((session) => groupKey(session.id, registry) === key);
  }),
);

const loading = new Map<string, Promise<void>>();

export const loadWorkstreamGutterAtom = atom(null, (get, set, workspacePath: string): Promise<void> => {
  if (get(workstreamGutterStateAtom(workspacePath)) !== null) return Promise.resolve();
  const existing = loading.get(workspacePath);
  if (existing) return existing;
  const run = (async () => {
    try {
      const state = await window.electronAPI.invoke('workspace:get-state', workspacePath);
      set(workstreamGutterStateAtom(workspacePath), normalizeWorkstreamGutter(state?.workstreamGutter));
    } catch (err) {
      console.error('[workstreamGutter] Failed to load:', err);
    } finally {
      loading.delete(workspacePath);
    }
  })();
  loading.set(workspacePath, run);
  return run;
});

const queues = new Map<string, Promise<void>>();

/**
 * Change the saved gutter state for a workspace. `update` receives the saved
 * state and returns the next one; returning the same object writes nothing.
 */
export const updateWorkstreamGutterAtom = atom(
  null,
  (_get, set, input: { workspacePath: string; update: (saved: WorkstreamGutterState) => WorkstreamGutterState }) => {
    const { workspacePath, update } = input;
    const run = async () => {
      const state = await window.electronAPI.invoke('workspace:get-state', workspacePath);
      const saved = normalizeWorkstreamGutter(state?.workstreamGutter);
      const next = update(saved);
      set(workstreamGutterStateAtom(workspacePath), next);
      if (next === saved) return;
      try {
        await window.electronAPI.invoke('workspace:update-state', workspacePath, { workstreamGutter: next });
      } catch (err) {
        // Show what is actually saved rather than a change that was lost.
        set(workstreamGutterStateAtom(workspacePath), saved);
        throw err;
      }
    };
    const queued = (queues.get(workspacePath) ?? Promise.resolve())
      .then(run)
      .catch((err) => {
        console.error('[workstreamGutter] Failed to save:', err);
      });
    queues.set(workspacePath, queued);
    return queued;
  },
);

/** Worktrees that belong to super loops; they never get a button. */
export const superLoopWorktreeIdsAtom = atom((get) => {
  const ids = new Set<string>();
  for (const loop of get(superLoopRegistryAtom).values()) {
    if (loop.worktreeId) ids.add(loop.worktreeId);
  }
  return ids;
});

/**
 * Seed on the first run and auto-add new workstreams, once the session list
 * for this workspace has loaded. Safe to call on every registry change.
 */
export const reconcileWorkstreamGutterAtom = atom(null, (get, set, workspacePath: string) => {
  const state = get(workstreamGutterStateAtom(workspacePath));
  if (!state) return;
  if (get(sessionListLoadedWorkspaceAtom) !== workspacePath) return;
  const registry = get(workstreamGutterRegistryAtom(workspacePath));
  const excluded = get(superLoopWorktreeIdsAtom);
  const now = Date.now();
  if (reconcileWorkstreamGutter(state, registry, now, excluded) === state) return;
  void set(updateWorkstreamGutterAtom, {
    workspacePath,
    update: (saved) => reconcileWorkstreamGutter(saved, registry, now, excluded),
  });
});
