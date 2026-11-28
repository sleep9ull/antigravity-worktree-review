import React, { useMemo, useState } from 'react';
import {
  buildSplitRows,
  parseUnifiedDiff,
  type DiffHunk,
  type DiffLine,
} from '../diffParser';
import type { FileDiffPayload, ReviewComment } from '../types';
import { FileTypeIcon } from './FileTypeIcon';

function formatHunkRange(hunk: DiffHunk): string {
  const newNums = hunk.lines
    .map((l) => l.newNum)
    .filter((n): n is number => n !== null);
  if (newNums.length > 0) {
    const start = newNums[0];
    const end = newNums[newNums.length - 1];
    return start === end ? `Line ${start}` : `Lines ${start}–${end}`;
  }
  const oldNums = hunk.lines
    .map((l) => l.oldNum)
    .filter((n): n is number => n !== null);
  if (oldNums.length > 0) {
    const start = oldNums[0];
    const end = oldNums[oldNums.length - 1];
    return start === end ? `Deleted line ${start}` : `Deleted lines ${start}–${end}`;
  }
  return `Line ${hunk.newStart || hunk.oldStart}`;
}

interface DiffViewerProps {
  worktreePath: string;
  repoName: string;
  filePath: string;
  staged: boolean;
  diffMode: 'uncommitted' | 'branch';
  diffLayout: 'stacked' | 'split';
  diff: FileDiffPayload | null;
  loading: boolean;
  error: string | null;
  comments: ReviewComment[];
  onBack: () => void;
  onChangeLayout: (layout: 'stacked' | 'split') => void;
  onOpenInEditor: (absolutePath: string) => void;
  onAddComment: (entry: Omit<ReviewComment, 'id'>) => void;
  onRemoveComment: (id: string) => void;
}

interface DraftTarget {
  side: 'old' | 'new';
  lineNumber: number;
  lineContent: string;
  key: string;
}

export const DiffViewer: React.FC<DiffViewerProps> = ({
  worktreePath,
  repoName,
  filePath,
  staged,
  diffMode,
  diffLayout,
  diff,
  loading,
  error,
  comments,
  onBack,
  onChangeLayout,
  onOpenInEditor,
  onAddComment,
  onRemoveComment,
}) => {
  const [draft, setDraft] = useState<DraftTarget | null>(null);
  const [draftText, setDraftText] = useState('');

  const hunks = useMemo(() => (diff?.patch ? parseUnifiedDiff(diff.patch) : []), [diff?.patch]);

  const fileTotals = useMemo(() => {
    let added = 0;
    let deleted = 0;
    for (const hunk of hunks) {
      for (const line of hunk.lines) {
        if (line.type === 'add') added++;
        else if (line.type === 'del') deleted++;
      }
    }
    return { added, deleted };
  }, [hunks]);

  const fileComments = useMemo(
    () => comments.filter((c) => c.worktreePath === worktreePath && c.filePath === filePath),
    [comments, worktreePath, filePath],
  );

  const openDraft = (line: DiffLine, key: string) => {
    const side: 'old' | 'new' = line.type === 'del' ? 'old' : 'new';
    const lineNumber = (side === 'old' ? line.oldNum : line.newNum) ?? 1;
    setDraft({
      side,
      lineNumber,
      lineContent: line.text,
      key,
    });
    setDraftText('');
  };

  const submitDraft = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft || !draftText.trim()) return;
    onAddComment({
      worktreePath,
      repoName,
      filePath,
      side: draft.side,
      lineNumber: draft.lineNumber,
      lineContent: draft.lineContent,
      comment: draftText.trim(),
    });
    setDraft(null);
    setDraftText('');
  };

  const renderCommentsForLine = (side: 'old' | 'new', lineNum: number | null) => {
    if (lineNum === null) return null;
    const matched = fileComments.filter((c) => c.side === side && c.lineNumber === lineNum);
    if (matched.length === 0) return null;
    return matched.map((c) => (
      <div key={c.id} className="existing-comment-card">
        <div>
          <span className="existing-comment-ln">L{c.lineNumber}</span>
          {c.comment}
        </div>
        <button
          type="button"
          className="icon-btn danger"
          onClick={() => onRemoveComment(c.id)}
          title="Delete comment"
        >
          ✕
        </button>
      </div>
    ));
  };

  return (
    <div className="diff-pane">
      <div className="diff-header">
        <div className="diff-header-top">
          <div className="diff-header-nav">
            <button type="button" className="btn btn-xs diff-ghost-btn" onClick={onBack}>
              ← Files
            </button>
            <span className="diff-repo-name" title={repoName}>
              {repoName}
            </span>
            {diffMode === 'uncommitted' && staged && (
              <span className="badge badge-wt diff-mode-badge">staged</span>
            )}
            {diffMode === 'branch' && (
              <span className="badge badge-wt diff-mode-badge">branch</span>
            )}
          </div>

          <div className="diff-header-controls">
            <div className="segmented diff-segmented">
              <button
                type="button"
                className={diffLayout === 'stacked' ? 'active' : ''}
                onClick={() => onChangeLayout('stacked')}
              >
                Stacked
              </button>
              <button
                type="button"
                className={diffLayout === 'split' ? 'active' : ''}
                onClick={() => onChangeLayout('split')}
              >
                Split
              </button>
            </div>
            {diff?.absolutePath && (
              <button
                type="button"
                className="btn btn-xs diff-ghost-btn"
                onClick={() => onOpenInEditor(diff.absolutePath)}
                title="Open file in Antigravity side panel"
              >
                Open ↗
              </button>
            )}
          </div>
        </div>

        <div className="diff-header-file">
          <div className="diff-file-left">
            <FileTypeIcon filePath={filePath} />
            <span className="diff-file-name" title={filePath}>
              {filePath}
            </span>
          </div>

          {(fileTotals.added > 0 || fileTotals.deleted > 0) && (
            <span className="file-stats diff-file-stats">
              {fileTotals.added > 0 && <span className="stat-add">+{fileTotals.added}</span>}
              {fileTotals.deleted > 0 && <span className="stat-del">-{fileTotals.deleted}</span>}
            </span>
          )}
        </div>
      </div>

      <div className="diff-scroll">
        {loading && <div className="empty-state">Loading diff…</div>}
        {error && <div className="banner banner-error">{error}</div>}
        {!loading && !error && diff?.isBinary && (
          <div className="empty-state">Binary file changed ({filePath}).</div>
        )}
        {!loading && !error && !diff?.isBinary && hunks.length === 0 && (
          <div className="empty-state">No textual diff available for this selection.</div>
        )}

        {diff?.truncated && (
          <div className="banner banner-info">
            Diff truncated at 200 KB. Open the file in the native viewer for full inspection.
          </div>
        )}

        {!loading &&
          !error &&
          !diff?.isBinary &&
          hunks.map((hunk, hIdx) => (
            <div key={hIdx}>
              <div className="diff-hunk-hdr" title={hunk.header}>
                {formatHunkRange(hunk)}
              </div>
              {diffLayout === 'stacked' ? (
                <table className="diff-table">
                  <tbody>
                    {hunk.lines.map((line, lIdx) => {
                      const key = `${hIdx}:${lIdx}`;
                      const side: 'old' | 'new' = line.type === 'del' ? 'old' : 'new';
                      const targetLine = side === 'old' ? line.oldNum : line.newNum;
                      const rowCls =
                        line.type === 'add'
                          ? 'diff-line-add'
                          : line.type === 'del'
                            ? 'diff-line-del'
                            : '';
                      const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
                      const prefixCls =
                        line.type === 'add'
                          ? 'diff-prefix-add'
                          : line.type === 'del'
                            ? 'diff-prefix-del'
                            : 'diff-prefix-ctx';

                      return (
                        <React.Fragment key={key}>
                          <tr className={`diff-line-row ${rowCls}`}>
                            <td className="diff-ln">{line.oldNum ?? ''}</td>
                            <td className="diff-ln">{line.newNum ?? ''}</td>
                            <td className="diff-cmt-col">
                              <button
                                type="button"
                                className="diff-add-cmt"
                                title="Comment on this line"
                                onClick={() => openDraft(line, key)}
                              >
                                +
                              </button>
                            </td>
                            <td className="diff-code">
                              <span className={`diff-prefix ${prefixCls}`}>{prefix}</span>
                              {line.text}
                            </td>
                          </tr>
                          {renderCommentsForLine(side, targetLine) && (
                            <tr>
                              <td colSpan={4}>{renderCommentsForLine(side, targetLine)}</td>
                            </tr>
                          )}
                          {draft?.key === key && (
                            <tr>
                              <td colSpan={4}>
                                <form className="diff-inline-comment-box" onSubmit={submitDraft}>
                                  <div className="diff-inline-comment-title">
                                    Comment on {filePath} L{draft.lineNumber} ({draft.side})
                                  </div>
                                  <textarea
                                    placeholder="Write review feedback for the agent…"
                                    value={draftText}
                                    onChange={(e) => setDraftText(e.target.value)}
                                    autoFocus
                                  />
                                  <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
                                    <button
                                      type="button"
                                      className="btn btn-xs"
                                      onClick={() => setDraft(null)}
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="submit"
                                      className="btn btn-primary btn-xs"
                                      disabled={!draftText.trim()}
                                    >
                                      Add Comment
                                    </button>
                                  </div>
                                </form>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              ) : (
                <table className="diff-table">
                  <tbody>
                    {buildSplitRows(hunk).map((row, rIdx) => {
                      const key = `split:${hIdx}:${rIdx}`;
                      const commentTarget = row.right ?? row.left;
                      return (
                        <React.Fragment key={key}>
                          <tr className="diff-line-row">
                            <td className={`diff-ln ${row.left?.type === 'del' ? 'diff-line-del' : ''}`}>
                              {row.left?.oldNum ?? ''}
                            </td>
                            <td
                              className={`diff-code diff-split-cell ${
                                row.left?.type === 'del' ? 'diff-line-del' : ''
                              }`}
                            >
                              {row.left && (
                                <>
                                  <span
                                    className={`diff-prefix ${
                                      row.left.type === 'del' ? 'diff-prefix-del' : 'diff-prefix-ctx'
                                    }`}
                                  >
                                    {row.left.type === 'del' ? '-' : ' '}
                                  </span>
                                  {row.left.text}
                                </>
                              )}
                            </td>
                            <td className={`diff-ln ${row.right?.type === 'add' ? 'diff-line-add' : ''}`}>
                              {row.right?.newNum ?? ''}
                            </td>
                            <td className="diff-cmt-col">
                              {commentTarget && (
                                <button
                                  type="button"
                                  className="diff-add-cmt"
                                  title="Comment on this line"
                                  onClick={() => openDraft(commentTarget, key)}
                                >
                                  +
                                </button>
                              )}
                            </td>
                            <td className={`diff-code ${row.right?.type === 'add' ? 'diff-line-add' : ''}`}>
                              {row.right && (
                                <>
                                  <span
                                    className={`diff-prefix ${
                                      row.right.type === 'add' ? 'diff-prefix-add' : 'diff-prefix-ctx'
                                    }`}
                                  >
                                    {row.right.type === 'add' ? '+' : ' '}
                                  </span>
                                  {row.right.text}
                                </>
                              )}
                            </td>
                          </tr>
                          {(renderCommentsForLine('old', row.left?.oldNum ?? null) ||
                            renderCommentsForLine('new', row.right?.newNum ?? null)) && (
                            <tr>
                              <td colSpan={5}>
                                {renderCommentsForLine('old', row.left?.oldNum ?? null)}
                                {renderCommentsForLine('new', row.right?.newNum ?? null)}
                              </td>
                            </tr>
                          )}
                          {draft?.key === key && (
                            <tr>
                              <td colSpan={5}>
                                <form className="diff-inline-comment-box" onSubmit={submitDraft}>
                                  <div className="diff-inline-comment-title">
                                    Comment on {filePath} L{draft.lineNumber} ({draft.side})
                                  </div>
                                  <textarea
                                    placeholder="Write review feedback for the agent…"
                                    value={draftText}
                                    onChange={(e) => setDraftText(e.target.value)}
                                    autoFocus
                                  />
                                  <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
                                    <button
                                      type="button"
                                      className="btn btn-xs"
                                      onClick={() => setDraft(null)}
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="submit"
                                      className="btn btn-primary btn-xs"
                                      disabled={!draftText.trim()}
                                    >
                                      Add Comment
                                    </button>
                                  </div>
                                </form>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          ))}
      </div>
    </div>
  );
};
