import React, { useMemo, useState } from 'react';
import { buildSplitRows, parseUnifiedDiff, type DiffLine } from '../diffParser';
import type { FileDiffPayload, ReviewComment } from '../types';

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
  isNarrow: boolean;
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
  isNarrow,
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
          <strong>L{c.lineNumber}</strong>: {c.comment}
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
        <div className="diff-title">
          {isNarrow && (
            <button type="button" className="btn btn-xs" onClick={onBack}>
              ← Files
            </button>
          )}
          <span className="badge badge-src">{repoName}</span>
          <span className="diff-file-name" title={filePath}>
            {filePath}
          </span>
          {diffMode === 'uncommitted' && staged && <span className="badge badge-wt">Staged</span>}
          {diffMode === 'branch' && <span className="badge badge-wt">Branch</span>}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <div className="segmented">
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
              className="btn btn-xs"
              onClick={() => onOpenInEditor(diff.absolutePath)}
              title="Open file in Antigravity side panel"
            >
              Open ↗
            </button>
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
              <div className="diff-hunk-hdr">{hunk.header}</div>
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
                              {prefix}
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
                                  <div style={{ fontSize: '12.5px', fontWeight: 600 }}>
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
                              {row.left ? `${row.left.type === 'del' ? '-' : ' '}${row.left.text}` : ''}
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
                              {row.right
                                ? `${row.right.type === 'add' ? '+' : ' '}${row.right.text}`
                                : ''}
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
                                  <div style={{ fontSize: '12.5px', fontWeight: 600 }}>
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
