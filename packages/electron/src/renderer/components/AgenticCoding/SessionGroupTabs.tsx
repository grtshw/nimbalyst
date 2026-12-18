/**
 * Saved session groups as tabs above the Agent mode session list.
 *
 * "All" is the usual date-ordered list. Each other tab is a saved group: every
 * session carrying one of its tags, or every session linked to one tracker
 * item. The list itself switches to phase headings while a group is open
 * (SessionHistory does that); this component owns the tabs, the group's rule
 * line with its menu, and the form that creates or edits a group.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAtomValue } from 'jotai';
import { MaterialSymbol } from '@nimbalyst/runtime/ui/icons/MaterialSymbol';
import { trackerItemsByTypeAtom } from '@nimbalyst/runtime/plugins/TrackerPlugin/trackerDataAtoms';
import { getRecordTitle } from '@nimbalyst/runtime/plugins/TrackerPlugin/trackerRecordAccessors';
import { FloatingPortal, useFloatingMenu } from '../../hooks/useFloatingMenu';
import { sessionKanbanTagsAtom } from '../../store/atoms/sessionKanban';
import { SESSION_LIST_VIRTUAL_TAGS } from '../../store/atoms/sessionListFilter';
import type { SessionGroup, SessionGroupKind } from '../../store/atoms/sessionGroupsModel';

export type SessionGroupDraft = Pick<SessionGroup, 'name' | 'kind' | 'tags' | 'trackerItemId' | 'trackerItemLabel'>;

interface TrackerOption {
  id: string;
  label: string;
  key?: string;
}

export interface SessionGroupTabsProps {
  groups: SessionGroup[];
  activeGroup: SessionGroup | null;
  allCount: number;
  groupCounts: ReadonlyMap<string, number>;
  /** How many root rows a draft rule would hold, for the form's preview. */
  countMatches: (draft: SessionGroupDraft) => number;
  /** The tracker item's current name, or the saved one if the item is not loaded. */
  trackerLabel: (group: SessionGroup) => string;
  onSelect: (groupId: string | null) => void;
  onCreate: (draft: SessionGroupDraft) => void;
  onUpdate: (groupId: string, draft: SessionGroupDraft) => void;
  onDelete: (group: SessionGroup) => void;
  onMove: (groupId: string, direction: -1 | 1) => void;
}

const TAB_CLASS = 'session-group-tab flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] whitespace-nowrap border-none cursor-pointer transition-colors duration-150 shrink-0';
const TAB_ON = 'bg-[var(--nim-bg-tertiary)] text-[var(--nim-text)] font-medium';
const TAB_OFF = 'bg-transparent text-[var(--nim-text-muted)] hover:bg-[var(--nim-bg-hover)] hover:text-[var(--nim-text)]';

export const SessionGroupTabs: React.FC<SessionGroupTabsProps> = ({
  groups,
  activeGroup,
  allCount,
  groupCounts,
  countMatches,
  trackerLabel,
  onSelect,
  onCreate,
  onUpdate,
  onDelete,
  onMove,
}) => {
  const [editing, setEditing] = useState<{ mode: 'create' } | { mode: 'edit'; group: SessionGroup } | null>(null);
  const editor = useFloatingMenu({
    placement: 'bottom-start',
    offsetPx: 6,
    open: editing !== null,
    onOpenChange: (open) => { if (!open) setEditing(null); },
  });
  const groupMenu = useFloatingMenu({ placement: 'bottom-end', offsetPx: 4 });
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const ruleRowRef = useRef<HTMLDivElement | null>(null);

  const activeIndex = activeGroup ? groups.findIndex(g => g.id === activeGroup.id) : -1;

  const openCreate = () => {
    editor.refs.setReference(addButtonRef.current);
    setEditing({ mode: 'create' });
  };

  const openEdit = (group: SessionGroup) => {
    groupMenu.setIsOpen(false);
    editor.refs.setReference(ruleRowRef.current);
    setEditing({ mode: 'edit', group });
  };

  return (
    <div className="session-group-tabs shrink-0 border-b border-[var(--nim-border)]" data-testid="session-group-tabs">
      <div className="flex items-center gap-1 px-2 py-1.5 overflow-x-auto [scrollbar-width:none]" role="tablist" aria-label="Session groups">
        <button
          type="button"
          role="tab"
          aria-selected={!activeGroup}
          className={`${TAB_CLASS} ${!activeGroup ? TAB_ON : TAB_OFF}`}
          onClick={() => onSelect(null)}
          data-testid="session-group-tab-all"
        >
          All <span className="text-[10px] text-[var(--nim-text-faint)] tabular-nums">{allCount}</span>
        </button>
        {groups.map(group => {
          const on = activeGroup?.id === group.id;
          return (
            <button
              key={group.id}
              type="button"
              role="tab"
              aria-selected={on}
              className={`${TAB_CLASS} ${on ? TAB_ON : TAB_OFF}`}
              onClick={() => onSelect(group.id)}
              title={group.name}
              data-testid={`session-group-tab-${group.id}`}
            >
              <span className="max-w-[140px] overflow-hidden text-ellipsis">{group.name || 'Untitled group'}</span>
              <span className="text-[10px] text-[var(--nim-text-faint)] tabular-nums">{groupCounts.get(group.id) ?? 0}</span>
            </button>
          );
        })}
        <button
          ref={addButtonRef}
          type="button"
          className={`${TAB_CLASS} ${editing?.mode === 'create' ? TAB_ON : TAB_OFF} px-2`}
          onClick={openCreate}
          aria-label="New group"
          title="New group"
          data-testid="session-group-add"
        >
          <MaterialSymbol icon="add" size={14} />
        </button>
      </div>

      {activeGroup && (
        <div ref={ruleRowRef} className="flex items-center gap-1.5 px-3 pb-1.5 min-w-0" data-testid="session-group-rule">
          <div className="flex items-center gap-1 flex-1 min-w-0 overflow-hidden">
            {activeGroup.kind === 'tag' ? (
              activeGroup.tags.map(tag => (
                <span key={tag} className="shrink-0 text-[11px] px-1.5 py-px rounded-full bg-[var(--nim-bg-tertiary)] text-[var(--nim-text-muted)]">#{tag}</span>
              ))
            ) : (
              <span className="flex items-center gap-1 min-w-0 text-[11px] px-1.5 py-px rounded-full bg-[var(--nim-bg-tertiary)] text-[var(--nim-text-muted)]">
                <MaterialSymbol icon="task_alt" size={12} className="shrink-0" />
                <span className="overflow-hidden text-ellipsis whitespace-nowrap">{trackerLabel(activeGroup)}</span>
              </span>
            )}
          </div>
          <button
            ref={groupMenu.refs.setReference}
            {...groupMenu.getReferenceProps()}
            type="button"
            className="shrink-0 flex items-center justify-center w-6 h-5 rounded bg-transparent border-none cursor-pointer text-[var(--nim-text-faint)] hover:bg-[var(--nim-bg-hover)] hover:text-[var(--nim-text)]"
            onClick={() => groupMenu.setIsOpen(!groupMenu.isOpen)}
            aria-label="Group options"
            title="Group options"
            data-testid="session-group-menu-button"
          >
            <MaterialSymbol icon="more_horiz" size={16} />
          </button>
          {groupMenu.isOpen && (
            <FloatingPortal>
              <div
                ref={groupMenu.refs.setFloating}
                style={groupMenu.floatingStyles}
                {...groupMenu.getFloatingProps()}
                className="z-[1000] min-w-[160px] py-1 bg-[var(--nim-bg-secondary)] border border-[var(--nim-border)] rounded-md shadow-lg"
                data-testid="session-group-menu"
              >
                <MenuItem icon="edit" label="Edit group" onClick={() => openEdit(activeGroup)} />
                <MenuItem icon="chevron_left" label="Move left" disabled={activeIndex <= 0} onClick={() => { onMove(activeGroup.id, -1); groupMenu.setIsOpen(false); }} />
                <MenuItem icon="chevron_right" label="Move right" disabled={activeIndex < 0 || activeIndex >= groups.length - 1} onClick={() => { onMove(activeGroup.id, 1); groupMenu.setIsOpen(false); }} />
                <div className="my-1 border-t border-[var(--nim-border)]" />
                <MenuItem icon="delete" label="Delete group" danger onClick={() => { groupMenu.setIsOpen(false); onDelete(activeGroup); }} />
              </div>
            </FloatingPortal>
          )}
        </div>
      )}

      {editing && (
        <FloatingPortal>
          <div
            ref={editor.refs.setFloating}
            style={editor.floatingStyles}
            {...editor.getFloatingProps()}
            className="z-[1000]"
          >
            <SessionGroupEditor
              key={editing.mode === 'edit' ? editing.group.id : 'new'}
              initial={editing.mode === 'edit' ? editing.group : null}
              countMatches={countMatches}
              onCancel={() => setEditing(null)}
              onSave={(draft) => {
                if (editing.mode === 'edit') onUpdate(editing.group.id, draft);
                else onCreate(draft);
                setEditing(null);
              }}
            />
          </div>
        </FloatingPortal>
      )}
    </div>
  );
};

const MenuItem: React.FC<{ icon: string; label: string; onClick: () => void; disabled?: boolean; danger?: boolean }> = ({ icon, label, onClick, disabled, danger }) => (
  <button
    type="button"
    disabled={disabled}
    className={`w-full flex items-center gap-2 px-3 py-1.5 text-[12px] text-left bg-transparent border-none cursor-pointer hover:bg-[var(--nim-bg-hover)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent ${danger ? 'text-[var(--nim-error)]' : 'text-[var(--nim-text)]'}`}
    onClick={onClick}
  >
    <MaterialSymbol icon={icon} size={14} />
    {label}
  </button>
);

interface SessionGroupEditorProps {
  initial: SessionGroup | null;
  countMatches: (draft: SessionGroupDraft) => number;
  onCancel: () => void;
  onSave: (draft: SessionGroupDraft) => void;
}

export const SessionGroupEditor: React.FC<SessionGroupEditorProps> = ({ initial, countMatches, onCancel, onSave }) => {
  const [name, setName] = useState(initial?.name ?? '');
  const [kind, setKind] = useState<SessionGroupKind>(initial?.kind ?? 'tag');
  const [tags, setTags] = useState<string[]>(initial?.tags ?? []);
  const [tagQuery, setTagQuery] = useState('');
  const [tracker, setTracker] = useState<TrackerOption | null>(
    initial?.trackerItemId ? { id: initial.trackerItemId, label: initial.trackerItemLabel ?? initial.trackerItemId } : null,
  );
  const [trackerQuery, setTrackerQuery] = useState('');
  const nameRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { nameRef.current?.focus(); }, []);

  const workspaceTags = useAtomValue(sessionKanbanTagsAtom);
  const trackerItems = useAtomValue(trackerItemsByTypeAtom('all'));

  const tagOptions = useMemo(() => {
    const q = tagQuery.trim().toLowerCase().replace(/^#/, '');
    return workspaceTags
      .filter(t => !tags.includes(t.name) && !SESSION_LIST_VIRTUAL_TAGS.has(t.name))
      .filter(t => !q || t.name.toLowerCase().includes(q))
      .slice(0, 8);
  }, [workspaceTags, tags, tagQuery]);

  const trackerOptions = useMemo<TrackerOption[]>(() => {
    const q = trackerQuery.trim().toLowerCase();
    if (!q) return [];
    const options: TrackerOption[] = [];
    for (const record of trackerItems) {
      const label = getRecordTitle(record).trim() || record.id;
      const key = record.issueKey ?? record.localKey;
      if (label.toLowerCase().includes(q) || key?.toLowerCase().includes(q)) {
        options.push({ id: record.id, label, key });
        if (options.length >= 8) break;
      }
    }
    return options;
  }, [trackerItems, trackerQuery]);

  const draft: SessionGroupDraft = kind === 'tag'
    ? { name: name.trim(), kind, tags }
    : { name: name.trim(), kind, tags: [], trackerItemId: tracker?.id, trackerItemLabel: tracker?.label };
  const hasRule = kind === 'tag' ? tags.length > 0 : !!tracker;
  const matchCount = hasRule ? countMatches(draft) : 0;
  const canSave = hasRule && draft.name.length > 0;

  const addTag = (tag: string) => {
    const clean = tag.trim().replace(/^#/, '');
    if (!clean || tags.includes(clean)) return;
    setTags([...tags, clean]);
    setTagQuery('');
    if (!name.trim()) setName(clean);
  };

  const pickTracker = (option: TrackerOption) => {
    setTracker(option);
    setTrackerQuery('');
    if (!name.trim()) setName(option.label);
  };

  const submit = () => { if (canSave) onSave(draft); };

  return (
    <form
      className="w-[300px] p-3.5 bg-[var(--nim-bg)] border border-[var(--nim-border)] rounded-lg shadow-xl text-[12px] text-[var(--nim-text)]"
      onSubmit={(e) => { e.preventDefault(); submit(); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }}
      data-testid="session-group-editor"
    >
      <h3 className="m-0 mb-2.5 text-[13px] font-semibold">{initial ? 'Edit group' : 'New group'}</h3>

      <label className="block mb-1 text-[11px] text-[var(--nim-text-muted)]" htmlFor="session-group-name">Name</label>
      <input
        id="session-group-name"
        ref={nameRef}
        className="nim-input w-full px-2 py-1.5 text-[12px] bg-[var(--nim-bg-secondary)] border border-[var(--nim-border)] rounded outline-none focus:border-[var(--nim-primary)]"
        value={name}
        onChange={(e) => setName(e.target.value)}
        data-testid="session-group-name"
      />

      <div className="flex gap-1 mt-3 p-0.5 rounded-md bg-[var(--nim-bg-secondary)]" role="radiogroup" aria-label="Group by">
        {(['tag', 'tracker'] as const).map(option => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={kind === option}
            className={`flex-1 py-1 rounded text-[12px] border-none cursor-pointer ${kind === option ? 'bg-[var(--nim-bg)] text-[var(--nim-text)] shadow-sm' : 'bg-transparent text-[var(--nim-text-muted)] hover:text-[var(--nim-text)]'}`}
            onClick={() => setKind(option)}
            data-testid={`session-group-kind-${option}`}
          >
            {option === 'tag' ? 'Tags' : 'Tracker item'}
          </button>
        ))}
      </div>

      {kind === 'tag' ? (
        <>
          <label className="block mt-3 mb-1 text-[11px] text-[var(--nim-text-muted)]" htmlFor="session-group-tag-input">Sessions tagged</label>
          <div className="flex flex-wrap items-center gap-1 px-1.5 py-1 bg-[var(--nim-bg-secondary)] border border-[var(--nim-border)] rounded focus-within:border-[var(--nim-primary)]">
            {tags.map(tag => (
              <button
                key={tag}
                type="button"
                className="flex items-center gap-0.5 text-[11px] px-1.5 py-px rounded-full bg-[var(--nim-bg-tertiary)] text-[var(--nim-text)] border-none cursor-pointer"
                onClick={() => setTags(tags.filter(t => t !== tag))}
                title={`Remove #${tag}`}
              >
                #{tag}
                <MaterialSymbol icon="close" size={11} />
              </button>
            ))}
            <input
              id="session-group-tag-input"
              className="flex-1 min-w-[80px] py-0.5 text-[12px] bg-transparent border-none outline-none text-[var(--nim-text)] placeholder:text-[var(--nim-text-faint)]"
              placeholder={tags.length ? '' : 'Add a tag'}
              value={tagQuery}
              onChange={(e) => setTagQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && tagQuery.trim()) {
                  e.preventDefault();
                  addTag(tagOptions[0]?.name ?? tagQuery);
                } else if (e.key === 'Backspace' && !tagQuery && tags.length) {
                  setTags(tags.slice(0, -1));
                }
              }}
              data-testid="session-group-tag-input"
            />
          </div>
          {tagOptions.length > 0 && (
            <div className="mt-1 max-h-[150px] overflow-y-auto" data-testid="session-group-tag-options">
              {tagOptions.map(tag => (
                <button
                  key={tag.name}
                  type="button"
                  className="w-full flex items-center justify-between px-2 py-1 text-[12px] text-left rounded bg-transparent border-none cursor-pointer text-[var(--nim-text-muted)] hover:bg-[var(--nim-bg-hover)] hover:text-[var(--nim-text)]"
                  onClick={() => addTag(tag.name)}
                >
                  <span>#{tag.name}</span>
                  <span className="text-[11px] text-[var(--nim-text-faint)] tabular-nums">{tag.count}</span>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <label className="block mt-3 mb-1 text-[11px] text-[var(--nim-text-muted)]" htmlFor="session-group-tracker-input">Sessions linked to</label>
          {tracker ? (
            <div className="flex items-center gap-1.5 px-2 py-1.5 bg-[var(--nim-bg-secondary)] border border-[var(--nim-border)] rounded">
              <MaterialSymbol icon="task_alt" size={13} className="shrink-0 text-[var(--nim-text-muted)]" />
              <span className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{tracker.label}</span>
              <button
                type="button"
                className="shrink-0 flex bg-transparent border-none cursor-pointer text-[var(--nim-text-faint)] hover:text-[var(--nim-text)]"
                onClick={() => setTracker(null)}
                aria-label="Choose another tracker item"
              >
                <MaterialSymbol icon="close" size={13} />
              </button>
            </div>
          ) : (
            <>
              <input
                id="session-group-tracker-input"
                className="nim-input w-full px-2 py-1.5 text-[12px] bg-[var(--nim-bg-secondary)] border border-[var(--nim-border)] rounded outline-none focus:border-[var(--nim-primary)] placeholder:text-[var(--nim-text-faint)]"
                placeholder="Search tracker items"
                value={trackerQuery}
                onChange={(e) => setTrackerQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && trackerOptions[0]) {
                    e.preventDefault();
                    pickTracker(trackerOptions[0]);
                  }
                }}
                data-testid="session-group-tracker-input"
              />
              {trackerOptions.length > 0 && (
                <div className="mt-1 max-h-[170px] overflow-y-auto" data-testid="session-group-tracker-options">
                  {trackerOptions.map(option => (
                    <button
                      key={option.id}
                      type="button"
                      className="w-full flex items-center gap-2 px-2 py-1 text-[12px] text-left rounded bg-transparent border-none cursor-pointer text-[var(--nim-text-muted)] hover:bg-[var(--nim-bg-hover)] hover:text-[var(--nim-text)]"
                      onClick={() => pickTracker(option)}
                    >
                      {option.key && <span className="shrink-0 text-[11px] text-[var(--nim-text-faint)]">{option.key}</span>}
                      <span className="overflow-hidden text-ellipsis whitespace-nowrap">{option.label}</span>
                    </button>
                  ))}
                </div>
              )}
              {trackerQuery.trim() && trackerOptions.length === 0 && (
                <div className="mt-1 px-2 py-1 text-[11px] text-[var(--nim-text-faint)]">No matching tracker items</div>
              )}
            </>
          )}
        </>
      )}

      {hasRule && (
        <div className="mt-2 text-[11px] text-[var(--nim-text-faint)]" data-testid="session-group-match-count">
          {matchCount === 1 ? '1 session matches' : `${matchCount} sessions match`}
        </div>
      )}

      <div className="flex justify-end gap-1.5 mt-3">
        <button
          type="button"
          className="px-3 py-1 text-[12px] rounded border border-[var(--nim-border)] bg-transparent text-[var(--nim-text)] cursor-pointer hover:bg-[var(--nim-bg-hover)]"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!canSave}
          className="px-3 py-1 text-[12px] rounded border border-[var(--nim-primary)] bg-[var(--nim-primary)] text-white cursor-pointer hover:opacity-90 disabled:opacity-40 disabled:cursor-default"
          data-testid="session-group-save"
        >
          {initial ? 'Save' : 'Create group'}
        </button>
      </div>
    </form>
  );
};
