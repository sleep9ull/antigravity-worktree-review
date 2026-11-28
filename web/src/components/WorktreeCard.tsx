import React, { useEffect, useRef, useState } from 'react';
import type { FileEntry, GitActionType, PrLookupResult, WorktreeStatus } from '../types';

const DEFAULT_VISIBLE_FILES = 7;

interface WorktreeCardProps {
  worktree: WorktreeStatus;
  prResult?: PrLookupResult;
  diffMode: 'uncommitted' | 'branch';
  collapsed: boolean;
  selectedFile: { worktreePath: string; filePath: string; staged: boolean } | null;
  busyAction: string | null;
  canOpenLinks: boolean;
  onSelectFile: (worktreePath: string, file: FileEntry, staged: boolean) => void;
  onOpenInEditor: (absolutePath: string) => void;
  onOpenLink: (url: string) => void;
  onToggleCollapsed: () => void;
  onGitAction: (params: {
    worktreePath: string;
    action: GitActionType;
    filePath?: string;
    message?: string;
    includeUnstaged?: boolean;
    amend?: boolean;
  }) => Promise<boolean>;
}

function getPrStateClass(pr: NonNullable<PrLookupResult['pr']>): string {
  if (pr.isDraft) return 'badge-pr-draft';
  if (pr.state === 'MERGED') return 'badge-pr-merged';
  if (pr.state === 'CLOSED') return 'badge-pr-closed';
  return 'badge-pr-open';
}

function handleOpenPrUrl(
  e: React.MouseEvent,
  url: string,
  onOpenLink: (url: string) => void,
  canOpenLinks: boolean,
) {
  e.stopPropagation();
  if (!url) return;
  if (canOpenLinks) {
    onOpenLink(url);
  } else {
    navigator.clipboard?.writeText(url).catch(() => {});
  }
}

function renderPrBadge(
  prResult: PrLookupResult | undefined,
  onOpenLink: (url: string) => void,
  canOpenLinks: boolean,
) {
  if (!prResult) {
    return <span className="badge badge-src">PR …</span>;
  }
  if (prResult.status === 'no_pr' || prResult.status === 'not_github') {
    return null;
  }
  if (prResult.status === 'unauthenticated' || prResult.status === 'no_gh') {
    return (
      <span className="badge badge-src" title={prResult.message || 'GitHub CLI unavailable'}>
        PR: {prResult.status === 'no_gh' ? 'no gh' : 'auth needed'}
      </span>
    );
  }
  if (prResult.status === 'error') {
    return (
      <span className="badge badge-src" title={prResult.message}>
        PR err
      </span>
    );
  }
  const pr = prResult.pr;
  if (!pr) return null;

  const cls = getPrStateClass(pr);

  let checkLabel = '';
  if (pr.checks.total > 0) {
    if (pr.checks.summary === 'pass') checkLabel = ` · ✓${pr.checks.passed}/${pr.checks.total}`;
    else if (pr.checks.summary === 'fail') checkLabel = ` · ✕${pr.checks.failed}/${pr.checks.total}`;
    else checkLabel = ` · ◔${pr.checks.pending}/${pr.checks.total}`;
  }

  let reviewLabel = '';
  if (pr.reviewDecision === 'APPROVED') reviewLabel = ' · Approved';
  else if (pr.reviewDecision === 'CHANGES_REQUESTED') reviewLabel = ' · Changes req';

  const label = `#${pr.number} ${pr.isDraft ? 'Draft' : pr.state}${checkLabel}${reviewLabel}`;
  return (
    <button
      type="button"
      className={`badge ${cls}`}
      title={`${pr.title}\n${pr.headRefName} → ${pr.baseRefName}\n${pr.url}`}
      onClick={(e) => handleOpenPrUrl(e, pr.url, onOpenLink, canOpenLinks)}
    >
      {label}
    </button>
  );
}

function renderCompactPrBadge(
  prResult: PrLookupResult | undefined,
  onOpenLink: (url: string) => void,
  canOpenLinks: boolean,
) {
  if (prResult?.status !== 'ok' || !prResult.pr) {
    return null;
  }
  const pr = prResult.pr;
  const cls = getPrStateClass(pr);
  return (
    <button
      type="button"
      className={`badge badge-pr-compact ${cls}`}
      title={`${pr.title}\n#${pr.number} ${pr.isDraft ? 'Draft' : pr.state} (${pr.headRefName} → ${pr.baseRefName})\n${pr.url}`}
      onClick={(e) => handleOpenPrUrl(e, pr.url, onOpenLink, canOpenLinks)}
    >
      {pr.state === 'MERGED' ? (
        <svg
          width="11"
          height="11"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="4.5" cy="3.5" r="1.75" />
          <circle cx="4.5" cy="12.5" r="1.75" />
          <circle cx="11.5" cy="9.5" r="1.75" />
          <path d="M4.5 5.25v5.5" />
          <path d="M4.5 5.5c2 2.5 3.5 3.5 5.25 3.8" />
        </svg>
      ) : (
        <svg
          width="11"
          height="11"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="4.5" cy="3.5" r="1.75" />
          <circle cx="4.5" cy="12.5" r="1.75" />
          <circle cx="11.5" cy="12.5" r="1.75" />
          <path d="M4.5 5.25v5.5" />
          <path d="M11.5 10.75V6.5a2 2 0 0 0-2-2H8" />
        </svg>
      )}
      <span>#{pr.number}</span>
    </button>
  );
}

export const WorktreeCard: React.FC<WorktreeCardProps> = ({
  worktree,
  prResult,
  diffMode,
  collapsed,
  selectedFile,
  busyAction,
  canOpenLinks,
  onSelectFile,
  onOpenInEditor,
  onOpenLink,
  onToggleCollapsed,
  onGitAction,
}) => {
  const [showCommit, setShowCommit] = useState(false);
  const [showActionsMenu, setShowActionsMenu] = useState(false);
  const [menuAlign, setMenuAlign] = useState<'left' | 'right'>('left');
  const actionsMenuRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [commitMsg, setCommitMsg] = useState('');
  const [includeUnstaged, setIncludeUnstaged] = useState(worktree.stagedCount === 0);
  const [amend, setAmend] = useState(false);
  const [confirmDiscardPath, setConfirmDiscardPath] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [showAllStaged, setShowAllStaged] = useState(false);
  const [showAllChanges, setShowAllChanges] = useState(false);
  const [showAllBranch, setShowAllBranch] = useState(false);
  const [stagedCollapsed, setStagedCollapsed] = useState(false);
  const [changesCollapsed, setChangesCollapsed] = useState(false);
  const [branchCollapsed, setBranchCollapsed] = useState(false);

  useEffect(() => {
    setShowCommit(false);
  }, [worktree.worktreePath]);

  useEffect(() => {
    if (collapsed) {
      setShowCommit(false);
      setShowActionsMenu(false);
    }
  }, [collapsed]);

  useEffect(() => {
    setShowAllStaged(false);
    setShowAllChanges(false);
    setShowAllBranch(false);
    setStagedCollapsed(false);
    setChangesCollapsed(false);
    setBranchCollapsed(false);
    setShowActionsMenu(false);
  }, [worktree.worktreePath, diffMode]);

  useEffect(() => {
    if (!showActionsMenu) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (actionsMenuRef.current && !actionsMenuRef.current.contains(e.target as Node)) {
        setShowActionsMenu(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowActionsMenu(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showActionsMenu]);

  const isBusy = busyAction !== null && busyAction.startsWith(`${worktree.worktreePath}::`);

  const behindBaseCount = worktree.behindBase ?? 0;
  const conflictedCount = worktree.files.filter((f) => f.conflicted).length;
  const hasConflictedFiles = conflictedCount > 0;

  const hasUnstagedOrUntracked =
    diffMode === 'uncommitted' &&
    worktree.files.some((f) => !f.staged || f.unstaged || f.untracked || f.conflicted);
  const canMergeBase = Boolean(
    worktree.baseBranch &&
      worktree.branch !== worktree.baseBranch &&
      worktree.branch !== '(detached)',
  );
  const pushLabel =
    worktree.ahead > 0
      ? `Push (↑${worktree.ahead})`
      : !worktree.upstream
        ? 'Push (Publish)'
        : 'Push';

  const handleToggleActionsMenu = () => {
    if (!showActionsMenu && actionsMenuRef.current) {
      const btnRect = actionsMenuRef.current.getBoundingClientRect();
      const cardEl = actionsMenuRef.current.closest('.wt-card');
      const cardRect = cardEl?.getBoundingClientRect();
      if (cardRect && cardRect.right - btnRect.left < 185 && btnRect.right - cardRect.left >= 185) {
        setMenuAlign('right');
      } else {
        setMenuAlign('left');
      }
    }
    setShowActionsMenu((v) => !v);
  };

  const triggerMenuAction = (action: GitActionType) => {
    setShowActionsMenu(false);
    void onGitAction({ worktreePath: worktree.worktreePath, action });
  };

  const stagedFiles = diffMode === 'uncommitted' ? worktree.files.filter((f) => f.staged) : [];
  const unstagedFiles =
    diffMode === 'uncommitted'
      ? worktree.files.filter((f) => f.unstaged || f.untracked || f.conflicted || !f.staged)
      : worktree.files;

  const handleCopyPath = () => {
    const fallbackCopy = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = worktree.worktreePath;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        // Ignore fallback failure in restricted environments
      }
    };

    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(worktree.worktreePath).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }

    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
    }
    setCopiedPath(true);
    copyTimerRef.current = setTimeout(() => {
      setCopiedPath(false);
      copyTimerRef.current = null;
    }, 1500);
  };

  const handleCommitSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await onGitAction({
      worktreePath: worktree.worktreePath,
      action: 'commit',
      message: commitMsg,
      includeUnstaged,
      amend,
    });
    if (ok) {
      setCommitMsg('');
      setAmend(false);
      setShowCommit(false);
    }
  };

  const renderFileRow = (file: FileEntry, stagedGroup: boolean) => {
    const isSelected =
      selectedFile?.worktreePath === worktree.worktreePath &&
      selectedFile?.filePath === file.path &&
      selectedFile?.staged === stagedGroup;
    const isConfirmingDiscard = confirmDiscardPath === `${stagedGroup}:${file.path}`;
    const absPath = `${worktree.worktreePath}/${file.path}`;

    const addedVal =
      diffMode === 'uncommitted'
        ? stagedGroup
          ? file.stagedAdded ?? file.added
          : file.unstagedAdded ?? file.added
        : file.added;
    const deletedVal =
      diffMode === 'uncommitted'
        ? stagedGroup
          ? file.stagedDeleted ?? file.deleted
          : file.unstagedDeleted ?? file.deleted
        : file.deleted;

    return (
      <div
        key={`${stagedGroup ? 'staged' : 'unstaged'}:${file.path}`}
        className={`file-row ${isSelected ? 'selected' : ''}`}
        onClick={() => onSelectFile(worktree.worktreePath, file, stagedGroup)}
        title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
      >
        <span className={`file-status status-${file.status}`}>{file.status}</span>
        {file.touchedInSession && (
          <span className="file-touched-dot" title="Edited in this session" />
        )}
        <span className="file-path">
          {file.origPath ? `${file.origPath} → ${file.path}` : file.path}
        </span>

        <span className="file-stats">
          {file.isBinary ? (
            <span className="muted">bin</span>
          ) : (
            <>
              {addedVal > 0 && <span className="stat-add">+{addedVal}</span>}
              {deletedVal > 0 && <span className="stat-del">-{deletedVal}</span>}
            </>
          )}
        </span>

        <span className="file-actions" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="icon-btn"
            title="Open file in Antigravity side panel"
            onClick={() => onOpenInEditor(absPath)}
          >
            ↗
          </button>

          {diffMode === 'uncommitted' && stagedGroup && (
            <button
              type="button"
              className="icon-btn"
              title="Unstage file"
              disabled={isBusy}
              onClick={() =>
                onGitAction({
                  worktreePath: worktree.worktreePath,
                  action: 'unstage_file',
                  filePath: file.path,
                })
              }
            >
              −
            </button>
          )}

          {diffMode === 'uncommitted' && !stagedGroup && (
            <>
              <button
                type="button"
                className="icon-btn"
                title="Stage file"
                disabled={isBusy}
                onClick={() =>
                  onGitAction({
                    worktreePath: worktree.worktreePath,
                    action: 'stage_file',
                    filePath: file.path,
                  })
                }
              >
                +
              </button>
              {isConfirmingDiscard ? (
                <>
                  <button
                    type="button"
                    className="btn btn-danger btn-xs"
                    disabled={isBusy}
                    onClick={async () => {
                      await onGitAction({
                        worktreePath: worktree.worktreePath,
                        action: 'discard_file',
                        filePath: file.path,
                      });
                      setConfirmDiscardPath(null);
                    }}
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setConfirmDiscardPath(null)}
                  >
                    ✕
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="icon-btn danger"
                  title={file.untracked ? 'Delete untracked file' : 'Discard unstaged changes'}
                  disabled={isBusy}
                  onClick={() => setConfirmDiscardPath(`${stagedGroup}:${file.path}`)}
                >
                  ↺
                </button>
              )}
            </>
          )}
        </span>
      </div>
    );
  };

  const renderFileSection = (
    files: FileEntry[],
    stagedGroup: boolean,
    expanded: boolean,
    onToggle: () => void,
  ) => {
    const visibleFiles = expanded ? files : files.slice(0, DEFAULT_VISIBLE_FILES);
    const hiddenCount = files.length - DEFAULT_VISIBLE_FILES;
    return (
      <div className="file-section">
        <div className={`file-list-scroll ${expanded ? 'expanded' : ''}`}>
          {visibleFiles.map((f) => renderFileRow(f, stagedGroup))}
        </div>
        {hiddenCount > 0 && (
          <button type="button" className="show-more-btn" onClick={onToggle}>
            {expanded
              ? `Show less (showing all ${files.length})`
              : `Show more (${hiddenCount} more)`}
          </button>
        )}
      </div>
    );
  };

  return (
    <section className={`wt-card ${collapsed ? 'collapsed' : ''}`}>
      <div className="wt-header">
        <div
          role="button"
          tabIndex={0}
          className="wt-title-row wt-title-btn"
          aria-expanded={!collapsed}
          onClick={onToggleCollapsed}
          onKeyDown={(e) => {
            if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              onToggleCollapsed();
            }
          }}
        >
          <div className="wt-title-left">
            <span className="wt-collapse-btn">
              <span className="wt-chevron">{collapsed ? '▸' : '▾'}</span>
              <span className="wt-repo-name">{worktree.repoName}</span>
            </span>

            {worktree.exists &&
              (worktree.isLinkedWorktree ? (
                <span className="badge badge-wt" title="Git linked worktree">
                  worktree
                </span>
              ) : (
                <span className="badge badge-main-repo" title="Main repository working tree">
                  main repo
                </span>
              ))}

            {collapsed && renderCompactPrBadge(prResult, onOpenLink, canOpenLinks)}
          </div>

          <span className="file-stats" style={{ flexShrink: 0 }}>
            <span className="stat-add">+{worktree.totalAdded}</span>
            <span className="stat-del">-{worktree.totalDeleted}</span>
          </span>
        </div>

        {!collapsed && (
          <div className="wt-path-row">
            <button
              type="button"
              className={`wt-path-btn ${copiedPath ? 'copied' : ''}`}
              onClick={handleCopyPath}
              title={copiedPath ? 'Copied path' : `Click to copy: ${worktree.worktreePath}`}
            >
              <span className="wt-path-text">{worktree.worktreePath}</span>
              <span className="wt-path-copy-icon" aria-hidden="true">
                {copiedPath ? (
                  <>✓ Copied</>
                ) : (
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                    <path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
                  </svg>
                )}
              </span>
            </button>
          </div>
        )}

        {!collapsed && (
          <div className="wt-meta-row">
            <div className="wt-meta-left">
              <span className="badge badge-branch" title={worktree.branch}>
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  style={{ flexShrink: 0 }}
                >
                  <circle cx="4.5" cy="3.5" r="1.75" />
                  <circle cx="4.5" cy="12.5" r="1.75" />
                  <circle cx="11.5" cy="5.5" r="1.75" />
                  <path d="M4.5 5.25v5.5" />
                  <path d="M11.5 7.25c0 2.2-1.8 3.25-7 3.25" />
                </svg>
                <span className="wt-branch-label">
                  {worktree.branch}
                  {(worktree.ahead > 0 || worktree.behind > 0) &&
                    ` (${worktree.ahead > 0 ? `↑${worktree.ahead}` : ''}${worktree.behind > 0 ? ` ↓${worktree.behind}` : ''})`}
                </span>
              </span>

              {worktree.exists &&
                !worktree.error &&
                (diffMode === 'uncommitted' ? (
                  <>
                    {conflictedCount > 0 && (
                      <span className="badge badge-git-conflict" title="Conflicted files">
                        {conflictedCount} conflict{conflictedCount === 1 ? '' : 's'}
                      </span>
                    )}
                    {worktree.stagedCount > 0 && (
                      <span className="badge badge-git-staged" title="Staged files">
                        {worktree.stagedCount} staged
                      </span>
                    )}
                    {worktree.unstagedCount > 0 && (
                      <span className="badge badge-git-unstaged" title="Modified unstaged files">
                        {worktree.unstagedCount} unstaged
                      </span>
                    )}
                    {worktree.untrackedCount > 0 && (
                      <span className="badge badge-git-untracked" title="Untracked new files">
                        {worktree.untrackedCount} untracked
                      </span>
                    )}
                  </>
                ) : (
                  worktree.files.length > 0 && (
                    <span className="badge badge-git-unstaged" title="Files changed on branch">
                      {worktree.files.length} changed
                    </span>
                  )
                ))}

              {diffMode === 'branch' && worktree.baseBranch && !worktree.branchFallback && (
                <span className="badge badge-src" title={`Comparing working tree against merge-base of ${worktree.baseBranch}`}>
                  vs {worktree.baseBranch}
                </span>
              )}
              {renderPrBadge(prResult, onOpenLink, canOpenLinks)}
            </div>

            {worktree.exists && (
              <div className="wt-actions-row">
                <button
                  type="button"
                  className={`btn btn-xs ${behindBaseCount > 0 ? 'btn-primary' : ''}`}
                  disabled={isBusy}
                  title={`Pull latest from ${worktree.baseBranch || 'origin/main'} into this worktree (no push)`}
                  onClick={() => triggerMenuAction('pull_base')}
                >
                  {behindBaseCount > 0 ? `Pull (↓${behindBaseCount})` : 'Pull'}
                </button>

                <div className="actions-menu-wrap" ref={actionsMenuRef}>
                  <button
                    type="button"
                    className={`btn btn-xs ${showActionsMenu ? 'btn-active' : ''}`}
                    disabled={isBusy}
                    aria-haspopup="menu"
                    aria-expanded={showActionsMenu}
                    onClick={handleToggleActionsMenu}
                  >
                    Actions ▾
                  </button>

                  {showActionsMenu && (
                    <div
                      className={`actions-menu ${menuAlign === 'right' ? 'actions-menu-right' : ''}`}
                      role="menu"
                    >
                      <button
                        type="button"
                        className="actions-menu-item"
                        role="menuitem"
                        disabled={isBusy || (worktree.files.length === 0 && !worktree.lastCommit)}
                        onClick={() => {
                          setShowActionsMenu(false);
                          setIncludeUnstaged(worktree.stagedCount === 0);
                          setShowCommit((v) => !v);
                        }}
                      >
                        Commit…
                      </button>

                      {hasUnstagedOrUntracked && (
                        <button
                          type="button"
                          className="actions-menu-item"
                          role="menuitem"
                          disabled={isBusy}
                          onClick={() => triggerMenuAction('stage_all')}
                        >
                          Stage All
                        </button>
                      )}

                      {diffMode === 'uncommitted' && worktree.stagedCount > 0 && (
                        <button
                          type="button"
                          className="actions-menu-item"
                          role="menuitem"
                          disabled={isBusy}
                          onClick={() => triggerMenuAction('unstage_all')}
                        >
                          Unstage All
                        </button>
                      )}

                      <div className="actions-menu-divider" role="separator" />

                      <button
                        type="button"
                        className="actions-menu-item"
                        role="menuitem"
                        disabled={isBusy}
                        onClick={() => triggerMenuAction('push')}
                      >
                        {pushLabel}
                      </button>

                      <button
                        type="button"
                        className="actions-menu-item"
                        role="menuitem"
                        disabled={isBusy || !worktree.upstream}
                        onClick={() => triggerMenuAction('pull_rebase')}
                      >
                        Pull (Rebase)
                      </button>

                      <button
                        type="button"
                        className="actions-menu-item"
                        role="menuitem"
                        disabled={isBusy}
                        onClick={() => triggerMenuAction('fetch')}
                      >
                        Fetch
                      </button>

                      {canMergeBase && (
                        <button
                          type="button"
                          className="actions-menu-item"
                          role="menuitem"
                          disabled={isBusy}
                          onClick={() => triggerMenuAction('merge_base')}
                        >
                          Merge {worktree.baseBranch}
                        </button>
                      )}

                      {hasConflictedFiles && (
                        <button
                          type="button"
                          className="actions-menu-item"
                          role="menuitem"
                          disabled={isBusy}
                          onClick={() => triggerMenuAction('merge_abort')}
                        >
                          Abort Merge
                        </button>
                      )}

                      <div className="actions-menu-divider" role="separator" />

                      <button
                        type="button"
                        className="actions-menu-item"
                        role="menuitem"
                        disabled={isBusy || worktree.files.length === 0}
                        onClick={() => triggerMenuAction('stash')}
                      >
                        Stash Changes
                      </button>

                      <button
                        type="button"
                        className="actions-menu-item"
                        role="menuitem"
                        disabled={isBusy}
                        onClick={() => triggerMenuAction('stash_pop')}
                      >
                        Pop Stash
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {!collapsed && showCommit && (
        <form className="commit-drawer" onSubmit={handleCommitSubmit}>
          <textarea
            placeholder="Commit message…"
            value={commitMsg}
            onChange={(e) => setCommitMsg(e.target.value)}
            autoFocus
          />
          <div className="commit-options">
            <div className="commit-checks">
              <label>
                <input
                  type="checkbox"
                  checked={includeUnstaged}
                  onChange={(e) => setIncludeUnstaged(e.target.checked)}
                />
                Include unstaged
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={amend}
                  onChange={(e) => setAmend(e.target.checked)}
                />
                Amend
              </label>
            </div>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button type="button" className="btn btn-xs" onClick={() => setShowCommit(false)}>
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary btn-xs"
                disabled={isBusy || (!amend && !commitMsg.trim())}
              >
                {isBusy ? 'Committing…' : amend ? 'Amend Commit' : 'Commit'}
              </button>
            </div>
          </div>
        </form>
      )}

      {!collapsed && (
        <div className="wt-body">
          {worktree.error && (
            <div className="banner banner-error">{worktree.error}</div>
          )}

          {!worktree.error &&
            (diffMode === 'uncommitted' ? (
              <>
                {stagedFiles.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="file-group-label file-group-btn"
                      aria-expanded={!stagedCollapsed}
                      onClick={() => setStagedCollapsed((v) => !v)}
                    >
                      <span>{stagedCollapsed ? '▸' : '▾'}</span>
                      <span>Staged Changes ({stagedFiles.length})</span>
                    </button>
                    {!stagedCollapsed &&
                      renderFileSection(stagedFiles, true, showAllStaged, () =>
                        setShowAllStaged((v) => !v),
                      )}
                  </>
                )}

                {(unstagedFiles.length > 0 || stagedFiles.length === 0) &&
                  (unstagedFiles.length === 0 ? (
                    <div className="file-group-label">Changes (0)</div>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="file-group-label file-group-btn"
                        aria-expanded={!changesCollapsed}
                        onClick={() => setChangesCollapsed((v) => !v)}
                      >
                        <span>{changesCollapsed ? '▸' : '▾'}</span>
                        <span>Changes ({unstagedFiles.length})</span>
                      </button>
                      {!changesCollapsed &&
                        renderFileSection(unstagedFiles, false, showAllChanges, () =>
                          setShowAllChanges((v) => !v),
                        )}
                    </>
                  ))}
              </>
            ) : worktree.files.length === 0 ? (
              <div className="file-group-label">Changes (0)</div>
            ) : (
              <>
                <button
                  type="button"
                  className="file-group-label file-group-btn"
                  aria-expanded={!branchCollapsed}
                  onClick={() => setBranchCollapsed((v) => !v)}
                >
                  <span>{branchCollapsed ? '▸' : '▾'}</span>
                  <span>Changes ({worktree.files.length})</span>
                </button>
                {!branchCollapsed &&
                  renderFileSection(worktree.files, false, showAllBranch, () =>
                    setShowAllBranch((v) => !v),
                  )}
              </>
            ))}
        </div>
      )}
    </section>
  );
};
