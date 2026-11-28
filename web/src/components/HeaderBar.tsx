import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { SessionItem } from '../types';

interface HeaderBarProps {
  sessions: SessionItem[];
  selectedSessionId: string;
  diffMode: 'uncommitted' | 'branch';
  allExpanded: boolean;
  hasWorktrees: boolean;
  loading: boolean;
  onSelectSession: (id: string) => void;
  onChangeDiffMode: (mode: 'uncommitted' | 'branch') => void;
  onToggleExpandAll: () => void;
  onRefresh: () => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  sessions,
  selectedSessionId,
  diffMode,
  allExpanded,
  hasWorktrees,
  loading,
  onSelectSession,
  onChangeDiffMode,
  onToggleExpandAll,
  onRefresh,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && e.target instanceof Node && !menuRef.current.contains(e.target)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const groupedSessions = useMemo(() => {
    const map = new Map<
      string,
      { name: string; sessions: SessionItem[]; firstIdx: number; hasRunning: boolean }
    >();

    sessions.forEach((s, idx) => {
      const name = s.projectName || 'No Project';
      let group = map.get(name);
      if (!group) {
        group = { name, sessions: [], firstIdx: idx, hasRunning: false };
        map.set(name, group);
      }
      group.sessions.push(s);
      if (s.runState === 'RUN_STATE_RUNNING') {
        group.hasRunning = true;
      }
    });

    const groups = Array.from(map.values());
    groups.sort((a, b) => {
      if (a.hasRunning !== b.hasRunning) return a.hasRunning ? -1 : 1;
      const aNoProj = a.name === 'No Project';
      const bNoProj = b.name === 'No Project';
      if (aNoProj !== bNoProj) return aNoProj ? 1 : -1;
      return a.firstIdx - b.firstIdx;
    });
    return groups;
  }, [sessions]);

  return (
    <header className="header-bar">
      <div className="header-row">
        <button
          type="button"
          className="btn btn-xs"
          onClick={onRefresh}
          disabled={loading}
          title="Refresh git status, PRs, and recalibrate to the current active session"
        >
          {loading ? 'Scanning…' : 'Refresh'}
        </button>

        <div className="session-select-wrap">
          <select
            className="session-select"
            value={selectedSessionId}
            onChange={(e) => onSelectSession(e.target.value)}
            title="Select Antigravity session"
          >
            {sessions.length === 0 && <option value="">No sessions found</option>}
            {groupedSessions.map((group) => (
              <optgroup key={group.name} label={`${group.name} (${group.sessions.length})`}>
                {group.sessions.map((s) => {
                  const runningMark = s.runState === 'RUN_STATE_RUNNING' ? '● ' : '';
                  return (
                    <option key={s.id} value={s.id}>
                      {runningMark}
                      {s.title}
                    </option>
                  );
                })}
              </optgroup>
            ))}
          </select>
        </div>

        <div className="actions-menu-wrap" ref={menuRef}>
          <button
            type="button"
            className={`btn btn-xs header-menu-btn ${menuOpen ? 'btn-active' : ''}`}
            aria-label="Diff mode menu"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title={`Diff mode: ${diffMode === 'branch' ? 'Branch' : 'Uncommitted'}`}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M2.5 4h11" />
              <path d="M2.5 8h11" />
              <path d="M2.5 12h11" />
            </svg>
          </button>

          {menuOpen && (
            <div className="actions-menu actions-menu-right header-diff-menu" role="menu">
              <div className="header-menu-label">Diff Mode</div>
              <button
                type="button"
                className="actions-menu-item header-menu-item"
                role="menuitemradio"
                aria-checked={diffMode === 'uncommitted'}
                onClick={() => {
                  onChangeDiffMode('uncommitted');
                  setMenuOpen(false);
                }}
              >
                <span className="header-menu-check">
                  {diffMode === 'uncommitted' ? '✓' : ''}
                </span>
                <span>Uncommitted</span>
              </button>
              <button
                type="button"
                className="actions-menu-item header-menu-item"
                role="menuitemradio"
                aria-checked={diffMode === 'branch'}
                onClick={() => {
                  onChangeDiffMode('branch');
                  setMenuOpen(false);
                }}
              >
                <span className="header-menu-check">{diffMode === 'branch' ? '✓' : ''}</span>
                <span>Branch</span>
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          className="btn btn-xs"
          disabled={!hasWorktrees}
          onClick={onToggleExpandAll}
          title={allExpanded ? 'Collapse all repositories' : 'Expand all repositories'}
        >
          <span className="header-expand-label">
            <span className={allExpanded ? '' : 'is-hidden'} aria-hidden={!allExpanded}>
              Collapse All
            </span>
            <span className={allExpanded ? 'is-hidden' : ''} aria-hidden={allExpanded}>
              Expand All
            </span>
          </span>
        </button>
      </div>
    </header>
  );
};
