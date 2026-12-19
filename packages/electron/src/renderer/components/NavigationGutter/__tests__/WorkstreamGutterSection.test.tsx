// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { atom, createStore, Provider as JotaiProvider } from 'jotai';
import type { SessionMeta } from '@nimbalyst/runtime/ai/adapters/sessionStore';
import { sessionListLoadedWorkspaceAtom, sessionListWorkspaceAtom, sessionRegistryAtom, setSelectedWorkstreamAtom } from '../../../store/atoms/sessions';
import { initWorkstreamState, setWorktreeActiveSessionAtom } from '../../../store/atoms/workstreamState';
import { scopedSessionListRootAtom, workstreamListScopeAtom } from '../../../store/atoms/workstreamGutter';
import { sessionKanbanTagsAtom, sessionsByPhaseAtom } from '../../../store/atoms/sessionKanban';
import { activeWorkspacePathAtom } from '../../../store/atoms/openProjects';
import { setViewModeAtom, viewModeAtom } from '../../../store/atoms/agentMode';

const opened: string[] = [];
vi.mock('../../../store/actions/sessionHistoryActions', async () => {
  const agentMode = await import('../../../store/atoms/agentMode');
  return {
    selectSessionActionAtom: atom(null, async (_get, set, id: string) => {
      opened.push(id);
      // Like the app, which shows the session instead of the board.
      set(agentMode.setViewModeAtom, 'list');
    }),
  };
});
vi.mock('@nimbalyst/runtime/ui/icons/MaterialSymbol', () => ({
  MaterialSymbol: ({ icon }: { icon: string }) => <span>{icon}</span>,
}));

import { WorkstreamGutterSection } from '../WorkstreamGutterSection';

const WORKSPACE = '/workspace/current';
const NOW = Date.now();

function session(id: string, overrides: Partial<SessionMeta> = {}): SessionMeta {
  return {
    id,
    title: `Session ${id}`,
    provider: 'claude-code',
    model: 'claude-code:sonnet',
    sessionType: 'session',
    workspaceId: WORKSPACE,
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

let saved: Record<string, unknown>;
const invoke = vi.fn(async (channel: string, _path: string, patch?: Record<string, unknown>) => {
  if (channel === 'workspace:get-state') return saved;
  if (channel === 'workspace:update-state') saved = { ...saved, ...patch };
  return undefined;
});

function setup(gutter: unknown, ...sessions: SessionMeta[]) {
  saved = { workstreamGutter: gutter };
  const store = createStore();
  store.set(sessionRegistryAtom, new Map(sessions.map((s) => [s.id, s])));
  const onOpenAgentMode = vi.fn();
  render(
    <JotaiProvider store={store}>
      <WorkstreamGutterSection workspacePath={WORKSPACE} isAgentMode onOpenAgentMode={onOpenAgentMode} />
    </JotaiProvider>,
  );
  return { store, onOpenAgentMode };
}

function savedPins() {
  return ((saved.workstreamGutter as { pins: { sessionId: string }[] }).pins).map((p) => p.sessionId);
}

function dataTransfer(type: string, value: string, dropEffect = 'move') {
  return { types: [type], getData: (t: string) => (t === type ? value : ''), setData: vi.fn(), dropEffect, effectAllowed: 'move' };
}

beforeEach(() => {
  opened.length = 0;
  initWorkstreamState(WORKSPACE);
  Element.prototype.scrollIntoView = vi.fn();
  invoke.mockClear();
  (window as unknown as { electronAPI: unknown }).electronAPI = { invoke };
});
afterEach(cleanup);

describe('WorkstreamGutterSection', () => {
  it('opens a worktree at its last active session, not the pinned one', async () => {
    const { store, onOpenAgentMode } = setup(
      { pins: [{ sessionId: 'wt1' }], seen: ['worktree:w'], seededAt: NOW },
      session('wt1', { worktreeId: 'w', title: 'Comments engine' }),
      session('wt2', { worktreeId: 'w' }),
    );
    act(() => { store.set(setWorktreeActiveSessionAtom, { worktreeId: 'w', sessionId: 'wt2' }); });
    fireEvent.click(await screen.findByRole('button', { name: 'Open workstream Comments engine' }));
    expect(onOpenAgentMode).toHaveBeenCalled();
    expect(opened).toEqual(['wt2']);
  });

  it('adds a session row dropped from the session list and saves it', async () => {
    setup(
      { pins: [{ sessionId: 'a' }], seen: [], seededAt: NOW },
      session('a', { sessionType: 'workstream' }),
      session('lone'),
    );
    const section = await screen.findByTestId('workstream-gutter');
    await screen.findAllByTestId('workstream-gutter-button');
    fireEvent.drop(section, { dataTransfer: dataTransfer('application/x-nimbalyst-session', JSON.stringify({ sessionId: 'lone' })) });
    await waitFor(() => expect(savedPins()).toEqual(['a', 'lone']));
  });

  it('parks a button dragged out of the gutter, and it does not come back', async () => {
    const { store } = setup(
      { pins: [{ sessionId: 'a' }], seen: ['session:a'], seededAt: NOW - 1000 },
      session('a', { sessionType: 'workstream', title: 'Deploy' }),
    );
    const button = await screen.findByRole('button', { name: 'Open workstream Deploy' });
    fireEvent.dragStart(button, { dataTransfer: dataTransfer('text/plain', '') });
    fireEvent.dragEnd(button, { dataTransfer: dataTransfer('text/plain', '', 'none') });
    await waitFor(() => expect(savedPins()).toEqual([]));
    act(() => { store.set(sessionListLoadedWorkspaceAtom, WORKSPACE); });
    await act(async () => { await Promise.resolve(); });
    expect(savedPins()).toEqual([]);
    expect(screen.queryByRole('button', { name: /Open workstream/ })).toBeNull();
  });

  it('keeps a button when its drag is cancelled with Escape over the gutter', async () => {
    setup(
      { pins: [{ sessionId: 'a' }], seen: ['session:a'], seededAt: NOW },
      session('a', { sessionType: 'workstream', title: 'Deploy' }),
    );
    const button = await screen.findByRole('button', { name: 'Open workstream Deploy' });
    fireEvent.dragStart(button, { dataTransfer: dataTransfer('text/plain', '') });
    // jsdom gives every element an empty rect at 0,0, so this point is over the gutter.
    act(() => { document.dispatchEvent(new MouseEvent('dragover', { clientX: 0, clientY: 0 })); });
    fireEvent.dragEnd(button, { dataTransfer: dataTransfer('text/plain', '', 'none') });
    await act(async () => { await Promise.resolve(); });
    expect(invoke).not.toHaveBeenCalledWith('workspace:update-state', expect.anything(), expect.anything());
  });

  it('seeds the gutter only once the session list has loaded', async () => {
    const { store } = setup(undefined, session('a', { sessionType: 'workstream', title: 'Deploy' }));
    await act(async () => { await Promise.resolve(); });
    expect(invoke).not.toHaveBeenCalledWith('workspace:update-state', expect.anything(), expect.anything());
    act(() => { store.set(sessionListLoadedWorkspaceAtom, WORKSPACE); });
    expect(await screen.findByRole('button', { name: 'Open workstream Deploy' })).toBeDefined();
    expect(savedPins()).toEqual(['a']);
  });

  describe('narrowing the session list', () => {
    const listed = (store: ReturnType<typeof createStore>) =>
      store.get(scopedSessionListRootAtom(WORKSPACE)).map((s) => s.id).sort();

    async function clickDeploy() {
      const { store } = setup(
        { pins: [{ sessionId: 'a' }], seen: ['session:a'], seededAt: NOW },
        session('a', { sessionType: 'workstream', title: 'Deploy', childCount: 1 }),
        session('a1', { parentSessionId: 'a' }),
        session('other'),
      );
      const select = (id: string) => act(() => {
        store.set(setSelectedWorkstreamAtom, { workspacePath: WORKSPACE, selection: { type: 'session', id } });
      });
      act(() => { store.set(sessionListWorkspaceAtom, WORKSPACE); });
      select('other');
      expect(listed(store)).toEqual(['a', 'other']);
      fireEvent.click(await screen.findByRole('button', { name: 'Open workstream Deploy' }));
      return { store, select };
    }

    it('shows only the clicked workstream, before and after its session has opened', async () => {
      const { store, select } = await clickDeploy();
      expect(listed(store)).toEqual(['a']);
      select('a');
      expect(listed(store)).toEqual(['a']);
    });

    it('shows every session again once a session outside the workstream opens', async () => {
      const { store, select } = await clickDeploy();
      select('a');
      select('other');
      expect(listed(store)).toEqual(['a', 'other']);
      select('a');
      expect(listed(store)).toEqual(['a', 'other']);
    });

    it('narrows the kanban board to the workstream and stays on it', async () => {
      const { store } = setup(
        { pins: [{ sessionId: 'folder' }], seen: ['session:folder'], seededAt: NOW },
        session('folder', { sessionType: 'workstream', title: 'Comments', childCount: 1 }),
        session('build', { parentSessionId: 'folder', phase: 'planning', tags: ['spec'], childCount: 1 }),
        session('review', { parentSessionId: 'build' }),
        session('other', { phase: 'planning', tags: ['infra'] }),
      );
      store.set(sessionListWorkspaceAtom, WORKSPACE);
      store.set(activeWorkspacePathAtom, WORKSPACE);
      store.set(setViewModeAtom, 'kanban');
      const cards = (phase: 'planning' | 'unphased') => store.get(sessionsByPhaseAtom).get(phase)!.map((s) => s.id);
      expect(cards('planning').sort()).toEqual(['folder', 'other']);

      fireEvent.click(await screen.findByRole('button', { name: 'Open workstream Comments' }));
      expect(cards('planning')).toEqual(['build']);
      expect(cards('unphased')).toEqual(['review']);
      expect(store.get(sessionKanbanTagsAtom)).toEqual([{ name: 'spec', count: 1 }]);
      await act(async () => {});
      expect(opened).toEqual(['folder']);
      expect(store.get(viewModeAtom)).toBe('kanban');

      act(() => { store.set(workstreamListScopeAtom(WORKSPACE), null); });
      expect(cards('planning').sort()).toEqual(['folder', 'other']);
    });

    it('shows every session again when the button is removed', async () => {
      const { store } = await clickDeploy();
      fireEvent.contextMenu(screen.getByRole('button', { name: 'Open workstream Deploy' }));
      fireEvent.click(await screen.findByText('Remove from gutter'));
      await waitFor(() => expect(listed(store)).toEqual(['a', 'other']));
    });
  });
});
