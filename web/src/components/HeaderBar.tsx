import React, { useMemo } from 'react';
import type { SessionItem } from '../types';

interface HeaderBarProps {
  sessions: SessionItem[];
  selectedSessionId: string;
  diffMode: 'uncommitted' | 'branch';
  viewMode: 'normal' | 'minimal';
  loading: boolean;
  onSelectSession: (id: string) => void;
  onChangeDiffMode: (mode: 'uncommitted' | 'branch') => void;
  onChangeViewMode: (mode: 'normal' | 'minimal') => void;
  onRefresh: () => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  sessions,
  selectedSessionId,
  diffMode,
  viewMode,
  loading,
  onSelectSession,
  onChangeDiffMode,
  onChangeViewMode,
  onRefresh,
}) => {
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

        <div className="segmented" role="group" aria-label="View mode" title="Switch card density between Normal and 1-line Minimal mode">
          <button
            type="button"
            className={viewMode === 'normal' ? 'active' : ''}
            onClick={() => onChangeViewMode('normal')}
          >
            Normal
          </button>
          <button
            type="button"
            className={viewMode === 'minimal' ? 'active' : ''}
            onClick={() => onChangeViewMode('minimal')}
          >
            Minimal
          </button>
        </div>
      </div>
    </header>
  );
};
