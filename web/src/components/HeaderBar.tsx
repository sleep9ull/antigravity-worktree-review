import React, { useMemo, useState } from 'react';
import type { SessionItem } from '../types';

interface HeaderBarProps {
  sessions: SessionItem[];
  selectedSessionId: string;
  followLatest: boolean;
  diffMode: 'uncommitted' | 'branch';
  loading: boolean;
  onSelectSession: (id: string) => void;
  onToggleFollowLatest: () => void;
  onChangeDiffMode: (mode: 'uncommitted' | 'branch') => void;
  onRefresh: () => void;
  onAddWorktree: (path: string) => Promise<boolean>;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  sessions,
  selectedSessionId,
  followLatest,
  diffMode,
  loading,
  onSelectSession,
  onToggleFollowLatest,
  onChangeDiffMode,
  onRefresh,
  onAddWorktree,
}) => {
  const [showAdd, setShowAdd] = useState(false);
  const [pathInput, setPathInput] = useState('');
  const [adding, setAdding] = useState(false);

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pathInput.trim();
    if (!trimmed || adding) return;
    setAdding(true);
    try {
      const ok = await onAddWorktree(trimmed);
      if (ok) {
        setPathInput('');
        setShowAdd(false);
      }
    } finally {
      setAdding(false);
    }
  };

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
          <button
            type="button"
            className={`btn btn-xs ${followLatest ? 'btn-active' : ''}`}
            onClick={onToggleFollowLatest}
            title="Default to the latest active session when opening the panel (Refresh always stays on the selected session)"
          >
            Auto
          </button>
        </div>

        <div className="segmented" role="group" aria-label="Diff mode">
          <button
            type="button"
            className={diffMode === 'uncommitted' ? 'active' : ''}
            onClick={() => onChangeDiffMode('uncommitted')}
          >
            Uncommitted
          </button>
          <button
            type="button"
            className={diffMode === 'branch' ? 'active' : ''}
            onClick={() => onChangeDiffMode('branch')}
          >
            Branch
          </button>
        </div>

        <button
          type="button"
          className="btn btn-xs"
          onClick={onRefresh}
          disabled={loading}
          title="Rescan session transcript, git status, and PRs"
        >
          {loading ? 'Scanning…' : 'Refresh'}
        </button>

        <button
          type="button"
          className={`btn btn-xs ${showAdd ? 'btn-active' : ''}`}
          onClick={() => setShowAdd((v) => !v)}
          title="Pin a custom worktree or repo directory path to this session"
        >
          + Worktree
        </button>
      </div>

      {showAdd && (
        <form className="add-worktree-bar" onSubmit={handleAddSubmit}>
          <input
            type="text"
            placeholder="/abs/path/to/custom-worktree (or ~/...)"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            autoFocus
          />
          <button type="submit" className="btn btn-primary btn-xs" disabled={adding || !pathInput.trim()}>
            {adding ? 'Adding…' : 'Pin'}
          </button>
          <button type="button" className="btn btn-xs" onClick={() => setShowAdd(false)}>
            Cancel
          </button>
        </form>
      )}
    </header>
  );
};
