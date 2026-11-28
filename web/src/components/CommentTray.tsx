import React, { useState } from 'react';
import type { ReviewComment } from '../types';

interface CommentTrayProps {
  comments: ReviewComment[];
  canUpdateModelContext: boolean;
  canSendMessage: boolean;
  onRemoveComment: (id: string) => void;
  onClear: () => void;
  onAttachToPrompt: () => Promise<void>;
  onSendToChat: () => Promise<void>;
}

export function formatReviewMarkdown(comments: ReviewComment[]): string {
  const sections = comments.map((c, idx) => {
    const snippet = c.lineContent.trim().slice(0, 120);
    return [
      `${idx + 1}. **${c.repoName}** \`${c.filePath}#L${c.lineNumber}\` (${c.side})`,
      `   - Worktree: \`${c.worktreePath}\``,
      snippet ? `   - Line: \`${snippet}\`` : '',
      `   - Feedback: ${c.comment}`,
    ]
      .filter(Boolean)
      .join('\n');
  });

  return `Please address the following review feedback across these worktrees:\n\n${sections.join('\n\n')}`;
}

export const CommentTray: React.FC<CommentTrayProps> = ({
  comments,
  canUpdateModelContext,
  canSendMessage,
  onRemoveComment,
  onClear,
  onAttachToPrompt,
  onSendToChat,
}) => {
  const [expanded, setExpanded] = useState(true);
  const [busy, setBusy] = useState<'attach' | 'send' | null>(null);
  const [copied, setCopied] = useState(false);

  if (comments.length === 0) return null;

  const handleCopy = () => {
    navigator.clipboard?.writeText(formatReviewMarkdown(comments)).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="comment-tray">
      <div className="comment-tray-head">
        <button
          type="button"
          className="wt-collapse-btn"
          onClick={() => setExpanded((v) => !v)}
          style={{ fontSize: '14.5px' }}
        >
          <span>{expanded ? '▾' : '▸'}</span>
          <span>
            {comments.length} Review Comment{comments.length === 1 ? '' : 's'}
          </span>
        </button>

        <div className="comment-tray-actions">
          <button type="button" className="btn btn-xs" onClick={handleCopy}>
            {copied ? 'Copied' : 'Copy'}
          </button>
          {canUpdateModelContext && (
            <button
              type="button"
              className="btn btn-xs"
              disabled={busy !== null}
              onClick={async () => {
                setBusy('attach');
                try {
                  await onAttachToPrompt();
                } finally {
                  setBusy(null);
                }
              }}
            >
              {busy === 'attach' ? 'Attaching…' : 'Attach to Prompt'}
            </button>
          )}
          {canSendMessage && (
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={busy !== null}
              onClick={async () => {
                setBusy('send');
                try {
                  await onSendToChat();
                } finally {
                  setBusy(null);
                }
              }}
            >
              {busy === 'send' ? 'Sending…' : 'Send to Chat'}
            </button>
          )}
          <button type="button" className="btn btn-xs btn-ghost" onClick={onClear}>
            Clear
          </button>
        </div>
      </div>

      {expanded && (
        <div className="comment-tray-list">
          {comments.map((c) => (
            <div key={c.id} className="comment-tray-item">
              <div style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                <strong>{c.repoName}</strong>{' '}
                <span style={{ fontFamily: 'var(--font-mono)' }}>
                  {c.filePath}#L{c.lineNumber}
                </span>
                : {c.comment}
              </div>
              <button
                type="button"
                className="icon-btn danger"
                onClick={() => onRemoveComment(c.id)}
                title="Remove comment"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
