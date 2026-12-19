/**
 * One gutter button per workstream, under the mode buttons, in an order only
 * the user changes.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAtomValue, useSetAtom, useStore } from 'jotai';
import {
  useFloating,
  autoUpdate,
  FloatingPortal,
  useHover,
  useInteractions,
  offset,
  flip,
  shift,
} from '@floating-ui/react';
import { MaterialSymbol } from '@nimbalyst/runtime/ui/icons/MaterialSymbol';
import { useFloatingMenu, virtualElement } from '../../hooks/useFloatingMenu';
import { generateWorkspaceAccentColor, projectInitials } from '../../../shared/projectAppearance';
import { selectedWorkstreamAtom, sessionListLoadedWorkspaceAtom } from '../../store/atoms/sessions';
import { superLoopRegistryAtom } from '../../store/atoms/superLoop';
import { setTreeExpandedForAtom, workstreamStateAtom, worktreeActiveSessionAtom } from '../../store/atoms/workstreamState';
import { collapsedGroupsAtom, setCollapsedGroupsAtom, setViewModeAtom, viewModeAtom } from '../../store/atoms/agentMode';
import { selectSessionActionAtom } from '../../store/actions/sessionHistoryActions';
import { SESSION_DRAG_TYPE, readSessionDrag } from '../AgenticCoding/useSessionTreeMove';
import {
  loadWorkstreamGutterAtom,
  reconcileWorkstreamGutterAtom,
  updateWorkstreamGutterAtom,
  workstreamGutterButtonsAtom,
  workstreamGutterRegistryAtom,
  workstreamGutterStateAtom,
  workstreamListScopeAtom,
  type WorkstreamGutterButton,
} from '../../store/atoms/workstreamGutter';
import {
  groupKey,
  pinSession,
  setPinIcon,
  unpinSession,
  type WorkstreamGutterState,
} from '../../store/atoms/workstreamGutterModel';
import './WorkstreamGutterSection.css';

const BUTTON_MIME = 'application/x-nimbalyst-gutter-workstream';

const ATTENTION_LABELS = {
  awaiting: 'waiting on you',
  running: 'running',
  unread: 'unread',
} as const;

interface WorkstreamGutterSectionProps {
  workspacePath: string;
  /** True while Agent mode is showing, so the open workstream is marked selected. */
  isAgentMode: boolean;
  onOpenAgentMode: () => void;
}

export function WorkstreamGutterSection({ workspacePath, isAgentMode, onOpenAgentMode }: WorkstreamGutterSectionProps) {
  const store = useStore();
  const buttons = useAtomValue(workstreamGutterButtonsAtom(workspacePath));
  const registry = useAtomValue(workstreamGutterRegistryAtom(workspacePath));
  const state = useAtomValue(workstreamGutterStateAtom(workspacePath));
  const loadedWorkspace = useAtomValue(sessionListLoadedWorkspaceAtom);
  const superLoops = useAtomValue(superLoopRegistryAtom);
  const selection = useAtomValue(selectedWorkstreamAtom(workspacePath));
  const load = useSetAtom(loadWorkstreamGutterAtom);
  const reconcile = useSetAtom(reconcileWorkstreamGutterAtom);
  const update = useSetAtom(updateWorkstreamGutterAtom);
  const selectSession = useSetAtom(selectSessionActionAtom);
  const setListScope = useSetAtom(workstreamListScopeAtom(workspacePath));
  const setTreeExpanded = useSetAtom(setTreeExpandedForAtom);

  useEffect(() => { void load(workspacePath); }, [load, workspacePath]);
  useEffect(() => { reconcile(workspacePath); }, [reconcile, workspacePath, registry, state, loadedWorkspace, superLoops]);

  const openKey = selection ? groupKey(selection.id, registry) : null;
  const selectedKey = isAgentMode ? openKey : null;

  // Opening something outside the workstream the list is narrowed to shows
  // every session again. Compared with the last open one because a click sets
  // the scope before its session has finished opening.
  const lastOpenKey = useRef(openKey);
  useEffect(() => {
    if (!openKey || openKey === lastOpenKey.current) return;
    const left = lastOpenKey.current;
    lastOpenKey.current = openKey;
    setListScope((scope) => (scope === left ? null : scope));
  }, [openKey, setListScope]);

  const change = useCallback(
    (fn: (saved: WorkstreamGutterState) => WorkstreamGutterState) => update({ workspacePath, update: fn }),
    [update, workspacePath],
  );

  const open = useCallback(async (button: WorkstreamGutterButton) => {
    // The tab last active in this group, if it is still a live session in it.
    const live = (id: string | null | undefined) => {
      const session = id ? registry.get(id) : undefined;
      return session && !session.isArchived && groupKey(session.id, registry) === button.key ? session.id : null;
    };
    const remembered = button.worktreeId
      ? store.get(worktreeActiveSessionAtom(button.worktreeId))
      : store.get(workstreamStateAtom(button.sessionId)).activeChildId;
    onOpenAgentMode();
    setListScope(button.key);
    // Show its sessions, even if it was folded in the full list.
    setTreeExpanded({ ids: [button.sessionId], expanded: true });
    const folded = `worktree:${button.worktreeId}`;
    const collapsed = store.get(collapsedGroupsAtom);
    if (collapsed.includes(folded)) store.set(setCollapsedGroupsAtom, collapsed.filter((g) => g !== folded));
    // Opening a session leaves the kanban board; switching workstream stays on it.
    const viewMode = store.get(viewModeAtom);
    await selectSession(live(remembered) ?? button.sessionId);
    if (isAgentMode && viewMode === 'kanban') store.set(setViewModeAtom, 'kanban');
  }, [isAgentMode, onOpenAgentMode, registry, selectSession, setListScope, setTreeExpanded, store]);

  // ── Drag and drop ─────────────────────────────────────────────────────
  const listRef = useRef<HTMLDivElement>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  /** Session of the button a drop lands before; `null` is the end, `undefined` no drop. */
  const [dropBefore, setDropBefore] = useState<string | null | undefined>();

  /**
   * The button a drop at `y` lands before, skipping the group being moved.
   * Saving relative to a button, not an index, keeps hidden pins (unloaded or
   * archived sessions) from shifting the slot.
   */
  const anchorAt = (y: number, skipKey: string | null): string | null => {
    for (const item of listRef.current?.querySelectorAll<HTMLElement>('[data-workstream-key]') ?? []) {
      if (item.dataset.workstreamKey === skipKey) continue;
      const rect = item.getBoundingClientRect();
      if (y < rect.top + rect.height / 2) return item.dataset.sessionId ?? null;
    }
    return null;
  };

  // Where the pointer last was during a button drag, to tell a drop outside
  // the gutter (park) from a drag cancelled with Escape over it (keep).
  const lastPoint = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!dragKey) return;
    const track = (e: DragEvent) => { lastPoint.current = { x: e.clientX, y: e.clientY }; };
    document.addEventListener('dragover', track);
    return () => document.removeEventListener('dragover', track);
  }, [dragKey]);
  const pointerOverGutter = () => {
    const gutter = listRef.current?.closest('.navigation-gutter') ?? listRef.current;
    const point = lastPoint.current;
    if (!gutter || !point) return false;
    const rect = gutter.getBoundingClientRect();
    return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
  };

  const accepts = (e: React.DragEvent) =>
    e.dataTransfer.types.includes(BUTTON_MIME) || e.dataTransfer.types.includes(SESSION_DRAG_TYPE);

  const onDragOver = (e: React.DragEvent) => {
    if (!accepts(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropBefore(anchorAt(e.clientY, dragKey));
  };

  const onDrop = (e: React.DragEvent) => {
    if (!accepts(e)) return;
    e.preventDefault();
    setDropBefore(undefined);
    const sessionId = e.dataTransfer.types.includes(BUTTON_MIME)
      ? e.dataTransfer.getData(BUTTON_MIME)
      : readSessionDrag(e.dataTransfer)?.sessionId;
    if (!sessionId || !registry.has(sessionId)) return;
    const before = anchorAt(e.clientY, groupKey(sessionId, registry));
    void change((saved) => pinSession(saved, registry, sessionId, before));
  };

  // ── Context menu ──────────────────────────────────────────────────────
  const [menu, setMenu] = useState<{ button: WorkstreamGutterButton; x: number; y: number } | null>(null);

  return (
    <div
      ref={listRef}
      className={`workstream-gutter${buttons.length === 0 ? ' workstream-gutter-empty' : ''}`}
      data-testid="workstream-gutter"
      onDragOver={onDragOver}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropBefore(undefined); }}
      onDrop={onDrop}
    >
      {buttons.map((button) => (
        <WorkstreamButton
          key={button.key}
          button={button}
          selected={button.key === selectedKey}
          dragging={button.key === dragKey}
          dropBefore={dropBefore === button.sessionId && button.key !== dragKey}
          onOpen={() => void open(button)}
          onContextMenu={(x, y) => setMenu({ button, x, y })}
          onDragStart={(e) => {
            e.dataTransfer.setData(BUTTON_MIME, button.sessionId);
            e.dataTransfer.effectAllowed = 'move';
            setDragKey(button.key);
          }}
          onDragEnd={(e) => {
            setDragKey(null);
            setDropBefore(undefined);
            // Dropped outside the gutter: park the workstream. A drag
            // cancelled with Escape over the gutter keeps it.
            const parked = e.dataTransfer.dropEffect === 'none' && !pointerOverGutter();
            lastPoint.current = null;
            if (parked) {
              void change((saved) => unpinSession(saved, registry, button.sessionId));
            }
          }}
        />
      ))}
      {dropBefore === null && (
        <div className="workstream-gutter-drop-marker" />
      )}
      {menu && (() => {
        const i = buttons.findIndex((b) => b.key === menu.button.key);
        return (
        <WorkstreamButtonMenu
          x={menu.x}
          y={menu.y}
          button={menu.button}
          canMoveUp={i > 0}
          canMoveDown={i < buttons.length - 1}
          onClose={() => setMenu(null)}
          onMoveUp={() => void change((saved) => pinSession(saved, registry, menu.button.sessionId, buttons[i - 1]?.sessionId))}
          onMoveDown={() => void change((saved) => pinSession(saved, registry, menu.button.sessionId, buttons[i + 2]?.sessionId ?? null))}
          onSetIcon={(icon) => void change((saved) => setPinIcon(saved, registry, menu.button.sessionId, icon))}
          onRemove={() => void change((saved) => unpinSession(saved, registry, menu.button.sessionId))}
        />
        );
      })()}
    </div>
  );
}

function WorkstreamButton({
  button,
  selected,
  dragging,
  dropBefore,
  onOpen,
  onContextMenu,
  onDragStart,
  onDragEnd,
}: {
  button: WorkstreamGutterButton;
  selected: boolean;
  dragging: boolean;
  dropBefore: boolean;
  onOpen: () => void;
  onContextMenu: (x: number, y: number) => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: (e: React.DragEvent) => void;
}) {
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const { refs, floatingStyles, context } = useFloating({
    placement: 'right',
    open: tooltipOpen && !dragging,
    onOpenChange: setTooltipOpen,
    middleware: [offset(8), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  });
  const hover = useHover(context, { delay: { open: 200, close: 0 }, move: false });
  const { getReferenceProps, getFloatingProps } = useInteractions([hover]);

  const accent = useMemo(() => generateWorkspaceAccentColor(button.key), [button.key]);
  const itemRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) itemRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const state = button.attention ? `, ${button.attentionCount} ${ATTENTION_LABELS[button.attention]}` : '';

  return (
    <div
      ref={itemRef}
      className={`workstream-gutter-item${selected ? ' is-active' : ''}${dragging ? ' is-dragging' : ''}`}
      data-workstream-key={button.key}
      data-session-id={button.sessionId}
      data-drop-before={dropBefore ? 'true' : undefined}
      style={{ '--workstream-accent': accent } as React.CSSProperties}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setTooltipOpen(false);
        onContextMenu(e.clientX, e.clientY);
      }}
    >
      <button
        ref={refs.setReference}
        type="button"
        className="workstream-gutter-button"
        data-testid="workstream-gutter-button"
        aria-label={`Open workstream ${button.title}${state}`}
        aria-current={selected ? 'true' : undefined}
        aria-haspopup="menu"
        draggable
        onClick={onOpen}
        onDragStart={(e) => { setTooltipOpen(false); onDragStart(e); }}
        onDragEnd={onDragEnd}
        onKeyDown={(e) => {
          if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          onContextMenu(rect.right, rect.top);
        }}
        {...getReferenceProps()}
      >
        {button.icon ?? projectInitials(button.title)}
      </button>
      {button.attention && (
        <span className="workstream-gutter-badge" data-state={button.attention} aria-hidden="true">
          {button.attentionCount}
        </span>
      )}
      {tooltipOpen && !dragging && (
        <FloatingPortal>
          <div ref={refs.setFloating} className="workstream-gutter-tooltip" style={floatingStyles} {...getFloatingProps()}>
            <span className="workstream-gutter-tooltip-title">{button.title}</span>
            {button.attention && (
              <span className="workstream-gutter-tooltip-state">
                {button.attentionCount} {ATTENTION_LABELS[button.attention]}
              </span>
            )}
          </div>
        </FloatingPortal>
      )}
    </div>
  );
}

function WorkstreamButtonMenu({
  x,
  y,
  button,
  canMoveUp,
  canMoveDown,
  onClose,
  onMoveUp,
  onMoveDown,
  onSetIcon,
  onRemove,
}: {
  x: number;
  y: number;
  button: WorkstreamGutterButton;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onClose: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onSetIcon: (icon: string | undefined) => void;
  onRemove: () => void;
}) {
  const reference = useMemo(() => virtualElement(x, y), [x, y]);
  const menu = useFloatingMenu({
    placement: 'right-start',
    reference,
    open: true,
    onOpenChange: (open) => { if (!open) onClose(); },
  });
  const [editingIcon, setEditingIcon] = useState(false);

  const itemClass =
    'w-full flex items-center gap-2 px-2.5 py-1.5 text-nim hover:bg-nim-tertiary cursor-pointer border-none bg-transparent text-left rounded-sm transition-colors duration-75 disabled:opacity-40 disabled:cursor-default';
  const act = (fn: () => void) => () => { fn(); onClose(); };

  return (
    <FloatingPortal>
      <div
        ref={menu.refs.setFloating}
        style={menu.floatingStyles}
        {...menu.getFloatingProps()}
        role="menu"
        className="p-1 min-w-[180px] rounded-md z-[10000] text-[13px] backdrop-blur-[10px] shadow-[0_4px_12px_rgba(0,0,0,0.15)] dark:shadow-[0_4px_20px_rgba(0,0,0,0.5)] overflow-hidden bg-nim border border-nim"
        data-testid="workstream-gutter-menu"
      >
        {editingIcon ? (
          <form
            className="flex items-center gap-1.5 p-1"
            onSubmit={(e) => {
              e.preventDefault();
              const value = new FormData(e.currentTarget).get('icon');
              onSetIcon((typeof value === 'string' && value.trim()) || undefined);
              onClose();
            }}
          >
            <input
              autoFocus
              name="icon"
              aria-label="Icon"
              placeholder="Emoji or letters"
              maxLength={8}
              defaultValue={button.icon ?? ''}
              className="w-[120px] px-2 py-1 rounded border border-nim bg-nim-secondary text-nim text-[13px] outline-none"
            />
            <button type="submit" className="px-2 py-1 rounded bg-nim-primary text-white border-none cursor-pointer text-[12px]">
              Save
            </button>
          </form>
        ) : (
          <>
            <button role="menuitem" className={itemClass} disabled={!canMoveUp} onClick={act(onMoveUp)}>
              <MaterialSymbol icon="arrow_upward" size={16} className="text-nim-muted" />
              <span>Move up</span>
            </button>
            <button role="menuitem" className={itemClass} disabled={!canMoveDown} onClick={act(onMoveDown)}>
              <MaterialSymbol icon="arrow_downward" size={16} className="text-nim-muted" />
              <span>Move down</span>
            </button>
            <div className="my-1 border-t border-nim" />
            <button role="menuitem" className={itemClass} onClick={() => setEditingIcon(true)}>
              <MaterialSymbol icon="mood" size={16} className="text-nim-muted" />
              <span>Set icon…</span>
            </button>
            {button.icon && (
              <button role="menuitem" className={itemClass} onClick={act(() => onSetIcon(undefined))}>
                <MaterialSymbol icon="text_fields" size={16} className="text-nim-muted" />
                <span>Use letters</span>
              </button>
            )}
            <div className="my-1 border-t border-nim" />
            <button role="menuitem" className={itemClass} onClick={act(onRemove)} data-testid="workstream-gutter-remove">
              <MaterialSymbol icon="remove_circle_outline" size={16} className="text-nim-muted" />
              <span>Remove from gutter</span>
            </button>
          </>
        )}
      </div>
    </FloatingPortal>
  );
}
