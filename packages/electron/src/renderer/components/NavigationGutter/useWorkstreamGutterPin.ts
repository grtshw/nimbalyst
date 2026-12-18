import { useCallback } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { activeWorkspacePathAtom } from '../../store/atoms/openProjects';
import {
  loadWorkstreamGutterAtom,
  superLoopWorktreeIdsAtom,
  updateWorkstreamGutterAtom,
  workstreamGutterRegistryAtom,
  workstreamGutterStateAtom,
} from '../../store/atoms/workstreamGutter';
import { canHaveButton, isSessionPinned, pinSession, topSessionId, unpinSession } from '../../store/atoms/workstreamGutterModel';

/**
 * "Add to gutter" / "Remove from gutter" for a session row or group header.
 * Returns null when there is no active project or the session is not in it.
 */
export function useWorkstreamGutterPin(sessionId: string | undefined) {
  const workspacePath = useAtomValue(activeWorkspacePathAtom) ?? '';
  const registry = useAtomValue(workstreamGutterRegistryAtom(workspacePath));
  const state = useAtomValue(workstreamGutterStateAtom(workspacePath));
  const update = useSetAtom(updateWorkstreamGutterAtom);
  const load = useSetAtom(loadWorkstreamGutterAtom);
  const excluded = useAtomValue(superLoopWorktreeIdsAtom);

  const pinned = !!sessionId && !!state && isSessionPinned(state, registry, sessionId);

  const toggle = useCallback(() => {
    if (!sessionId || !workspacePath) return;
    void load(workspacePath).then(() =>
      update({
        workspacePath,
        update: (saved) =>
          isSessionPinned(saved, registry, sessionId)
            ? unpinSession(saved, registry, sessionId)
            : pinSession(saved, registry, sessionId),
      }),
    );
  }, [load, registry, sessionId, update, workspacePath]);

  if (!workspacePath || !sessionId || !registry.has(sessionId)) return null;
  // Blitzes and super loops are task level and never get a button.
  if (!canHaveButton(registry.get(topSessionId(sessionId, registry))!, excluded)) return null;
  return { pinned, toggle, label: pinned ? 'Remove from gutter' : 'Add to gutter' };
}
