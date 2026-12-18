/**
 * One button beside the session search that holds the list's less common
 * controls: unread and archived filters, phase visibility, sort order, row
 * display and collapse or expand all. Replaces the filter row and the phase
 * chip row that used to sit under the search box.
 */

import React from 'react';
import { useAtomValue } from 'jotai';
import { MaterialSymbol } from '@nimbalyst/runtime/ui/icons/MaterialSymbol';
import { FloatingPortal, useFloatingMenu } from '../../hooks/useFloatingMenu';
import { sessionListUnreadIdsAtom } from '../../store/atoms/sessions';
import { SESSION_PHASE_COLUMNS, type SessionPhase } from '../../store/atoms/sessionKanban';
import type { SessionListSortOrder } from '../../store/atoms/agentMode';

export interface SessionListOptionsMenuProps {
  /** e.g. "11 sessions" or "4 of 11 sessions". */
  countLabel: string;
  countTitle: string;
  unreadScopeKey: string;
  unreadOnly: boolean;
  onToggleUnread: () => void;
  showArchived: boolean;
  onToggleArchived: () => void;
  /** Phase visibility. Left out inside a saved group, where phases are headings. */
  showPhases: boolean;
  hiddenPhases: readonly SessionPhase[];
  onTogglePhase: (phase: SessionPhase) => void;
  sortBy: SessionListSortOrder;
  onSort: (order: SessionListSortOrder) => void;
  /** Manual sort is offered only where the list supports it. */
  manualSortAvailable: boolean;
  compactRows: boolean;
  onToggleCompactRows: () => void;
  showContextUsage: boolean;
  onToggleContextUsage: () => void;
}

const SORT_OPTIONS: { value: SessionListSortOrder; label: string }[] = [
  { value: 'updated', label: 'Last updated' },
  { value: 'created', label: 'Created' },
  { value: 'manual', label: 'Manual' },
];

export const SessionListOptionsMenu: React.FC<SessionListOptionsMenuProps> = (props) => {
  const menu = useFloatingMenu({ placement: 'bottom-end', offsetPx: 4 });
  const unreadCount = useAtomValue(sessionListUnreadIdsAtom(props.unreadScopeKey)).length;
  const filtering = props.unreadOnly || props.showArchived || (props.showPhases && props.hiddenPhases.length > 0);

  return (
    <>
      <button
        ref={menu.refs.setReference}
        {...menu.getReferenceProps()}
        type="button"
        className={`session-list-options-button relative flex items-center justify-center w-[30px] h-[34px] rounded border cursor-pointer transition-colors duration-150 ${filtering || menu.isOpen
          ? 'border-[var(--nim-primary)] text-[var(--nim-primary)] bg-[var(--nim-bg-secondary)]'
          : 'border-[var(--nim-border)] text-[var(--nim-text-muted)] bg-[var(--nim-bg-secondary)] hover:text-[var(--nim-text)] hover:border-[var(--nim-primary)]'}`}
        onClick={() => menu.setIsOpen(!menu.isOpen)}
        aria-label="List options"
        title="Filter, sort and display"
        data-testid="session-list-options-button"
      >
        <MaterialSymbol icon="tune" size={16} />
        {unreadCount > 0 && !props.unreadOnly && (
          <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[var(--nim-primary)]" aria-hidden="true" />
        )}
      </button>
      {menu.isOpen && (
        <FloatingPortal>
          <div
            ref={menu.refs.setFloating}
            style={menu.floatingStyles}
            {...menu.getFloatingProps()}
            className="z-[1000] w-[220px] py-1 overflow-y-auto bg-[var(--nim-bg)] border border-[var(--nim-border)] rounded-md shadow-lg text-[12px] text-[var(--nim-text)]"
            data-testid="session-list-options-menu"
          >
            <div className="px-3 pt-1 pb-1.5 text-[11px] text-[var(--nim-text-faint)] tabular-nums" title={props.countTitle} data-testid="session-list-match-count">
              {props.countLabel}
            </div>

            <Heading>Show</Heading>
            <Check
              checked={props.unreadOnly}
              onClick={props.onToggleUnread}
              label="Unread only"
              trailing={unreadCount > 0 ? String(unreadCount) : undefined}
              testId="session-list-unread-filter"
            />
            <Check checked={props.showArchived} onClick={props.onToggleArchived} label="Archived" testId="session-list-archived-filter" />

            {props.showPhases && (
              <>
                <Heading>Phases</Heading>
                {SESSION_PHASE_COLUMNS.map(column => (
                  <Check
                    key={column.value}
                    checked={!props.hiddenPhases.includes(column.value)}
                    onClick={() => props.onTogglePhase(column.value)}
                    label={column.label}
                    dot={column.color}
                    testId={`session-list-phase-filter-${column.value}`}
                  />
                ))}
              </>
            )}

            <Heading>Sort by</Heading>
            {SORT_OPTIONS.filter(option => option.value !== 'manual' || props.manualSortAvailable).map(option => (
              <Check
                key={option.value}
                radio
                checked={props.sortBy === option.value}
                onClick={() => props.onSort(option.value)}
                label={option.label}
                testId={`session-list-sort-${option.value}`}
              />
            ))}

            <Heading>Display</Heading>
            <Check checked={props.compactRows} onClick={props.onToggleCompactRows} label="Compact rows" />
            <Check checked={props.showContextUsage} onClick={props.onToggleContextUsage} label="Context usage" />

          </div>
        </FloatingPortal>
      )}
    </>
  );
};

const Heading: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="px-3 pt-2 pb-0.5 text-[10px] uppercase tracking-wider text-[var(--nim-text-faint)]">{children}</div>
);

const Check: React.FC<{
  checked: boolean;
  onClick: () => void;
  label: string;
  radio?: boolean;
  dot?: string;
  trailing?: string;
  testId?: string;
}> = ({ checked, onClick, label, radio, dot, trailing, testId }) => (
  <button
    type="button"
    role={radio ? 'menuitemradio' : 'menuitemcheckbox'}
    aria-checked={checked}
    className="w-full flex items-center gap-2 px-3 py-1 text-left bg-transparent border-none cursor-pointer text-[var(--nim-text)] hover:bg-[var(--nim-bg-hover)]"
    onClick={onClick}
    data-testid={testId}
  >
    <span className="w-3.5 shrink-0 flex justify-center text-[var(--nim-primary)]">
      {checked && <MaterialSymbol icon={radio ? 'radio_button_checked' : 'check'} size={13} />}
    </span>
    {dot && <span className="w-[7px] h-[7px] shrink-0 rounded-full" style={{ backgroundColor: dot }} aria-hidden="true" />}
    <span className="flex-1">{label}</span>
    {trailing && <span className="text-[11px] text-[var(--nim-text-faint)] tabular-nums">{trailing}</span>}
  </button>
);

/** One button that collapses every nested list when any is open, and expands them all otherwise. */
export const SessionListExpandToggle: React.FC<{ anyExpanded: boolean; onSetAllExpanded: (expanded: boolean) => void }> = ({ anyExpanded, onSetAllExpanded }) => {
  const label = anyExpanded ? 'Collapse all' : 'Expand all';
  return (
    <button
      type="button"
      className="flex items-center justify-center w-[30px] h-[34px] rounded border cursor-pointer transition-colors duration-150 border-[var(--nim-border)] text-[var(--nim-text-muted)] bg-[var(--nim-bg-secondary)] hover:text-[var(--nim-text)] hover:border-[var(--nim-primary)]"
      onClick={() => onSetAllExpanded(!anyExpanded)}
      aria-label={label}
      title={label}
      data-testid="session-list-expand-toggle"
    >
      <MaterialSymbol icon={anyExpanded ? 'unfold_less' : 'unfold_more'} size={16} />
    </button>
  );
};
