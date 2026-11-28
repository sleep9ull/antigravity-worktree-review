import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostCapabilities,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { CommentTray, formatReviewMarkdown } from './components/CommentTray';
import { DiffViewer } from './components/DiffViewer';
import { HeaderBar } from './components/HeaderBar';
import { WorktreeCard } from './components/WorktreeCard';
import type {
  FileDiffPayload,
  FileEntry,
  GitActionType,
  PrLookupResult,
  ReviewComment,
  SessionItem,
  SessionOverview,
  UiPrefs,
} from './types';

const TogglePaneResponseSchema = z.looseObject({
  isError: z.boolean().optional(),
});

function applyThemeContext(ctx: Partial<McpUiHostContext> | undefined) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

function compareAnnotationMtimeNs(aNs?: string, bNs?: string): number {
  const a = typeof aNs === 'string' && /^\d+$/.test(aNs) ? aNs.replace(/^0+/, '') || '0' : '0';
  const b = typeof bNs === 'string' && /^\d+$/.test(bNs) ? bNs.replace(/^0+/, '') || '0' : '0';
  if (a.length !== b.length) return a.length > b.length ? 1 : -1;
  if (a === b) return 0;
  return a > b ? 1 : -1;
}

function pickDefaultSessionId(sessions: SessionItem[]): string {
  if (sessions.length === 0) return '';
  let bestViewed: SessionItem | null = null;
  for (const s of sessions) {
    const viewedMs = s.lastViewedMs ?? 0;
    if (viewedMs > 0) {
      let isBetter = false;
      if (!bestViewed) {
        isBetter = true;
      } else {
        const bestViewedMs = bestViewed.lastViewedMs ?? 0;
        if (viewedMs !== bestViewedMs) {
          isBetter = viewedMs > bestViewedMs;
        } else {
          const mtimeCmp = compareAnnotationMtimeNs(s.annotationMtimeNs, bestViewed.annotationMtimeNs);
          if (mtimeCmp !== 0) {
            isBetter = mtimeCmp > 0;
          } else {
            isBetter =
              s.runState === 'RUN_STATE_RUNNING' && bestViewed.runState !== 'RUN_STATE_RUNNING';
          }
        }
      }
      if (isBetter) {
        bestViewed = s;
      }
    }
  }
  if (bestViewed) return bestViewed.id;
  return (
    sessions.find((s) => s.runState === 'RUN_STATE_RUNNING')?.id ??
    sessions.find((s) => s.hasHookEvents || s.pinnedCount > 0)?.id ??
    sessions[0]?.id ??
    ''
  );
}

let sharedApp: McpApp | null = null;
let connectPromise: Promise<void> | null = null;

function getMcpApp(): McpApp {
  if (!sharedApp) {
    sharedApp = new McpApp({ name: 'Multi Git', version: '1.0.0' }, {});
  }
  return sharedApp;
}

export const App: React.FC = () => {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [isWide, setIsWide] = useState(false);

  const [connected, setConnected] = useState(false);
  const [hostCaps, setHostCaps] = useState<McpUiHostCapabilities | undefined>(undefined);

  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [prefs, setPrefs] = useState<UiPrefs>({
    diffMode: 'uncommitted',
    diffLayout: 'stacked',
    viewMode: 'normal',
    followLatest: true,
  });
  const [overview, setOverview] = useState<SessionOverview | null>(null);
  const [prs, setPrs] = useState<Record<string, PrLookupResult>>({});
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);

  const [selectedFile, setSelectedFile] = useState<{
    worktreePath: string;
    repoName: string;
    filePath: string;
    staged: boolean;
  } | null>(null);
  const [fileDiff, setFileDiff] = useState<FileDiffPayload | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [showManualAdd, setShowManualAdd] = useState(false);
  const [manualPathInput, setManualPathInput] = useState('');
  const [addingWorktree, setAddingWorktree] = useState(false);

  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const receivedToolResultRef = useRef(false);

  // Responsive wide vs narrow pane detection
  useEffect(() => {
    const el = shellRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setIsWide(entry.contentRect.width >= 820);
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const fetchPrs = useCallback(async (worktrees: SessionOverview['worktrees'], forceRefresh = false) => {
    if (!worktrees || worktrees.length === 0) {
      setPrs({});
      return;
    }
    const items = worktrees
      .filter((w) => w.exists && w.branch && w.branch !== '(detached)')
      .map((w) => ({ worktreePath: w.worktreePath, branch: w.branch }));
    if (items.length === 0) {
      setPrs({});
      return;
    }

    try {
      const app = getMcpApp();
      const res = await app.callServerTool({
        name: 'app_get_prs',
        arguments: { items, forceRefresh },
      });
      const sc = res.structuredContent as { prs?: Record<string, PrLookupResult> } | undefined;
      if (sc?.prs) {
        setPrs(sc.prs);
      }
    } catch {
      // PR status is supplementary; avoid noisy errors
    }
  }, []);

  const loadSessionOverview = useCallback(
    async (
      conversationId: string,
      diffMode?: 'uncommitted' | 'branch',
      forceRescan = false,
      refreshPrs = false,
    ) => {
      if (!conversationId) {
        setOverview(null);
        setPrs({});
        return;
      }
      setLoading(true);
      setBanner(null);
      try {
        const app = getMcpApp();
        const res = await app.callServerTool({
          name: 'app_get_session_overview',
          arguments: {
            conversationId,
            diffMode: diffMode ?? prefsRef.current.diffMode,
            forceRescan,
          },
        });
        if (res.isError) {
          const msg = res.content?.find((c) => c.type === 'text')?.text || 'Failed to inspect session';
          setBanner({ kind: 'error', text: msg });
          return;
        }
        const sc = res.structuredContent as { overview?: SessionOverview } | undefined;
        if (sc?.overview) {
          setOverview(sc.overview);
          setPrefs(sc.overview.prefs);
          void fetchPrs(sc.overview.worktrees, refreshPrs);
        }
      } catch (err) {
        setBanner({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Failed to load session overview',
        });
      } finally {
        setLoading(false);
      }
    },
    [fetchPrs],
  );

  const loadSessionsAndInitial = useCallback(async () => {
    setLoading(true);
    try {
      const app = getMcpApp();
      const res = await app.callServerTool({
        name: 'app_list_sessions',
        arguments: { limit: 60 },
      });
      const sc = res.structuredContent as
        | { sessions?: SessionItem[]; prefs?: UiPrefs }
        | undefined;
      if (sc?.prefs) setPrefs(sc.prefs);
      if (Array.isArray(sc?.sessions)) {
        setSessions(sc.sessions);
        const target = pickDefaultSessionId(sc.sessions);
        if (target) {
          setSelectedSessionId(target);
          await loadSessionOverview(target, sc.prefs?.diffMode, true, false);
        }
      }
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to list sessions',
      });
    } finally {
      setLoading(false);
    }
  }, [loadSessionOverview]);

  // Connect MCP App SDK once, registering handlers BEFORE connect()
  useEffect(() => {
    const app = getMcpApp();

    const onToolInput = () => {
      setLoading(true);
    };

    const onToolResult = (result: { structuredContent?: Record<string, unknown>; isError?: boolean }) => {
      receivedToolResultRef.current = true;
      setLoading(false);
      if (result.isError) return;

      const sc = result.structuredContent as
        | { sessions?: SessionItem[]; overview?: SessionOverview }
        | undefined;

      if (Array.isArray(sc?.sessions)) {
        setSessions(sc.sessions);
      }
      if (sc?.overview) {
        setOverview(sc.overview);
        setPrefs(sc.overview.prefs);
        if (sc.overview.conversationId) {
          setSelectedSessionId(sc.overview.conversationId);
        }
        void fetchPrs(sc.overview.worktrees, false);
      }
    };

    const onHostContextChanged = (ctx: Partial<McpUiHostContext>) => {
      applyThemeContext(ctx);
    };

    app.addEventListener('toolinput', onToolInput);
    app.addEventListener('toolresult', onToolResult as (p: unknown) => void);
    app.addEventListener('hostcontextchanged', onHostContextChanged);

    if (!connectPromise) {
      connectPromise = app.connect();
    }

    let cancelled = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;

    connectPromise
      .then(() => {
        if (cancelled) return;
        setConnected(true);
        setHostCaps(app.getHostCapabilities());
        applyThemeContext(app.getHostContext());

        fallbackTimer = setTimeout(() => {
          if (!cancelled && !receivedToolResultRef.current) {
            void loadSessionsAndInitial();
          }
        }, 350);
      })
      .catch((err) => {
        if (!cancelled) {
          setBanner({
            kind: 'error',
            text: err instanceof Error ? err.message : 'Failed to connect to Antigravity host',
          });
        }
      });

    return () => {
      cancelled = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      app.removeEventListener('toolinput', onToolInput);
      app.removeEventListener('toolresult', onToolResult as (p: unknown) => void);
      app.removeEventListener('hostcontextchanged', onHostContextChanged);
    };
  }, [fetchPrs, loadSessionsAndInitial]);

  const loadFileDiff = useCallback(
    async (
      target: { worktreePath: string; filePath: string; staged: boolean },
      mode: 'uncommitted' | 'branch',
    ) => {
      setDiffLoading(true);
      setDiffError(null);
      try {
        const app = getMcpApp();
        const res = await app.callServerTool({
          name: 'app_get_file_diff',
          arguments: {
            worktreePath: target.worktreePath,
            filePath: target.filePath,
            mode,
            staged: target.staged,
          },
        });
        if (res.isError) {
          const msg = res.content?.find((c) => c.type === 'text')?.text || 'Failed to load diff';
          setDiffError(msg);
          setFileDiff(null);
          return;
        }
        const sc = res.structuredContent as { diff?: FileDiffPayload } | undefined;
        setFileDiff(sc?.diff ?? null);
      } catch (err) {
        setDiffError(err instanceof Error ? err.message : 'Failed to load diff');
        setFileDiff(null);
      } finally {
        setDiffLoading(false);
      }
    },
    [],
  );

  const handleSelectSession = async (id: string) => {
    setSelectedSessionId(id);
    setSelectedFile(null);
    setFileDiff(null);
    await loadSessionOverview(id, prefs.diffMode, true, false);
  };

  const handleChangeDiffMode = async (mode: 'uncommitted' | 'branch') => {
    setPrefs((p) => ({ ...p, diffMode: mode }));
    setSelectedFile(null);
    setFileDiff(null);
    try {
      await getMcpApp().callServerTool({
        name: 'app_save_prefs',
        arguments: { diffMode: mode },
      });
    } catch {
      // ignore
    }
    if (selectedSessionId) {
      await loadSessionOverview(selectedSessionId, mode, false, false);
    }
  };

  const handleChangeLayout = async (layout: 'stacked' | 'split') => {
    setPrefs((p) => ({ ...p, diffLayout: layout }));
    try {
      await getMcpApp().callServerTool({
        name: 'app_save_prefs',
        arguments: { diffLayout: layout },
      });
    } catch {
      // ignore
    }
  };

  const handleChangeViewMode = async (mode: 'normal' | 'minimal') => {
    setPrefs((p) => ({ ...p, viewMode: mode }));
    try {
      await getMcpApp().callServerTool({
        name: 'app_save_prefs',
        arguments: { viewMode: mode },
      });
    } catch {
      // ignore
    }
  };

  const handleRefresh = async () => {
    const app = getMcpApp();
    setLoading(true);
    try {
      const res = await app.callServerTool({
        name: 'app_list_sessions',
        arguments: { limit: 60 },
      });
      const sc = res.structuredContent as { sessions?: SessionItem[] } | undefined;
      let target = selectedSessionId;
      if (Array.isArray(sc?.sessions)) {
        setSessions(sc.sessions);
        if (sc.sessions.length > 0) {
          target = pickDefaultSessionId(sc.sessions) || selectedSessionId;
        }
      }
      const switchedSession = Boolean(target && target !== selectedSessionId);
      if (switchedSession) {
        setSelectedSessionId(target);
        setSelectedFile(null);
        setFileDiff(null);
      }
      if (target) {
        await loadSessionOverview(target, prefs.diffMode, true, true);
        if (!switchedSession && selectedFile) {
          await loadFileDiff(selectedFile, prefs.diffMode);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const handleAddWorktree = async (rawPath: string): Promise<boolean> => {
    const targetConv = selectedSessionId || sessions[0]?.id;
    if (!targetConv) {
      setBanner({ kind: 'error', text: 'Select or start a session before pinning a worktree.' });
      return false;
    }
    setBanner(null);
    try {
      const res = await getMcpApp().callServerTool({
        name: 'app_manage_worktree',
        arguments: { conversationId: targetConv, action: 'add', path: rawPath },
      });
      if (res.isError) {
        const msg = res.content?.find((c) => c.type === 'text')?.text || 'Invalid worktree path';
        setBanner({ kind: 'error', text: msg });
        return false;
      }
      await loadSessionOverview(targetConv, prefs.diffMode, false, false);
      return true;
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to pin worktree',
      });
      return false;
    }
  };

  const handleManualAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = manualPathInput.trim();
    if (!trimmed || addingWorktree) return;
    setAddingWorktree(true);
    try {
      const ok = await handleAddWorktree(trimmed);
      if (ok) {
        setManualPathInput('');
        setShowManualAdd(false);
      }
    } finally {
      setAddingWorktree(false);
    }
  };

  const handleRemoveWorktree = async (worktreePath: string, isPinned: boolean) => {
    if (!selectedSessionId) return;
    try {
      await getMcpApp().callServerTool({
        name: 'app_manage_worktree',
        arguments: {
          conversationId: selectedSessionId,
          action: isPinned ? 'unpin' : 'ignore',
          path: worktreePath,
        },
      });
      if (selectedFile?.worktreePath === worktreePath) {
        setSelectedFile(null);
        setFileDiff(null);
      }
      await loadSessionOverview(selectedSessionId, prefs.diffMode, false, false);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to remove worktree',
      });
    }
  };

  const handleSelectFile = (worktreePath: string, file: FileEntry, staged: boolean) => {
    const wt = overview?.worktrees.find((w) => w.worktreePath === worktreePath);
    const next = {
      worktreePath,
      repoName: wt?.repoName || worktreePath,
      filePath: file.path,
      staged,
    };
    setSelectedFile(next);
    void loadFileDiff(next, prefs.diffMode);
  };

  const handleGitAction = async (params: {
    worktreePath: string;
    action: GitActionType;
    filePath?: string;
    message?: string;
    includeUnstaged?: boolean;
    amend?: boolean;
  }): Promise<boolean> => {
    const tag = `${params.worktreePath}::${params.action}`;
    setBusyAction(tag);
    setBanner(null);
    try {
      const res = await getMcpApp().callServerTool({
        name: 'app_git_action',
        arguments: params,
      });
      const text = res.content?.find((c) => c.type === 'text')?.text || '';
      const shouldRefreshPr =
        params.action === 'push' ||
        params.action === 'fetch' ||
        params.action === 'sync' ||
        params.action === 'pull_rebase' ||
        params.action === 'merge_base' ||
        params.action === 'pull_base';
      if (res.isError) {
        setBanner({ kind: 'error', text: text || 'Git command failed' });
        if (selectedSessionId) {
          await loadSessionOverview(selectedSessionId, prefs.diffMode, false, shouldRefreshPr);
        }
        if (selectedFile && selectedFile.worktreePath === params.worktreePath) {
          await loadFileDiff(selectedFile, prefs.diffMode);
        }
        return false;
      }
      if (text) {
        setBanner({ kind: 'info', text });
      }
      if (selectedSessionId) {
        await loadSessionOverview(selectedSessionId, prefs.diffMode, false, shouldRefreshPr);
      }
      if (selectedFile && selectedFile.worktreePath === params.worktreePath) {
        if (params.action === 'discard_file' && params.filePath === selectedFile.filePath) {
          setSelectedFile(null);
          setFileDiff(null);
        } else {
          await loadFileDiff(selectedFile, prefs.diffMode);
        }
      }
      return true;
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Git action failed',
      });
      return false;
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenInEditor = async (absolutePath: string) => {
    try {
      const encoded = encodeURI(absolutePath);
      const uri = encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
      const res = await getMcpApp().request(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri },
        },
        TogglePaneResponseSchema,
      );
      if (res?.isError) {
        setBanner({
          kind: 'info',
          text: `Unable to open ${absolutePath} in native side pane; path copied to clipboard.`,
        });
        navigator.clipboard?.writeText(absolutePath).catch(() => {});
      }
    } catch {
      navigator.clipboard?.writeText(absolutePath).catch(() => {});
      setBanner({
        kind: 'info',
        text: `Native file viewer unavailable on this surface; copied ${absolutePath}.`,
      });
    }
  };

  const handleOpenLink = async (url: string) => {
    try {
      await getMcpApp().openLink({ url });
    } catch {
      navigator.clipboard?.writeText(url).catch(() => {});
    }
  };

  const handleAddComment = (entry: Omit<ReviewComment, 'id'>) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setComments((prev) => [...prev, { ...entry, id }]);
  };

  const handleRemoveComment = (id: string) => {
    setComments((prev) => prev.filter((c) => c.id !== id));
  };

  const handleAttachToPrompt = async () => {
    if (comments.length === 0) return;
    const text = formatReviewMarkdown(comments);
    await getMcpApp().updateModelContext({
      content: [{ type: 'text', text }],
    });
    setBanner({
      kind: 'info',
      text: `Attached ${comments.length} comment(s) to your next prompt.`,
    });
  };

  const handleSendToChat = async () => {
    if (comments.length === 0) return;
    const text = formatReviewMarkdown(comments);
    const res = await getMcpApp().sendMessage({
      role: 'user',
      content: [{ type: 'text', text }],
    });
    if (res.isError) {
      setBanner({ kind: 'error', text: 'Host rejected sending review comments to chat.' });
      return;
    }
    setComments([]);
    setBanner({ kind: 'info', text: 'Sent review comments to conversation.' });
  };

  const showRepoList = isWide || !selectedFile;
  const showDiffPane = Boolean(selectedFile);

  const worktrees = useMemo(() => overview?.worktrees ?? [], [overview]);

  return (
    <div ref={shellRef} className="app-shell">
      <HeaderBar
        sessions={sessions}
        selectedSessionId={selectedSessionId}
        diffMode={prefs.diffMode}
        viewMode={prefs.viewMode ?? 'normal'}
        loading={loading}
        onSelectSession={(id) => void handleSelectSession(id)}
        onChangeDiffMode={(m) => void handleChangeDiffMode(m)}
        onChangeViewMode={(v) => void handleChangeViewMode(v)}
        onRefresh={() => void handleRefresh()}
      />

      {banner && (
        <div className={`banner ${banner.kind === 'error' ? 'banner-error' : 'banner-info'}`}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{banner.text}</span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setBanner(null)}
            title="Dismiss"
          >
            ✕
          </button>
        </div>
      )}

      <div className={`workspace-body ${isWide ? 'wide' : 'narrow'}`}>
        {showRepoList && (
          <div className="repo-list-pane">
            {!connected && !overview && (
              <div className="empty-state">Connecting to Antigravity…</div>
            )}

            {connected && !loading && worktrees.length === 0 && (
              <div className="empty-state">
                <div style={{ fontWeight: 600 }}>No Git worktrees detected for this session yet</div>
                <div style={{ maxWidth: '300px', fontSize: '11.5px' }}>
                  Edits and terminal commands in custom worktrees are captured automatically via hooks
                  and transcript scanning. You can also paste any worktree path with{' '}
                  <strong>Add Worktree Manually</strong> below.
                </div>
              </div>
            )}

            {worktrees.map((wt) => (
              <WorktreeCard
                key={wt.worktreePath}
                worktree={wt}
                prResult={prs[wt.worktreePath]}
                diffMode={prefs.diffMode}
                viewMode={prefs.viewMode ?? 'normal'}
                selectedFile={selectedFile}
                busyAction={busyAction}
                canOpenLinks={Boolean(hostCaps?.openLinks)}
                onSelectFile={handleSelectFile}
                onOpenInEditor={(abs) => void handleOpenInEditor(abs)}
                onOpenLink={(url) => void handleOpenLink(url)}
                onGitAction={handleGitAction}
                onRemoveWorktree={(p, pinned) => void handleRemoveWorktree(p, pinned)}
              />
            ))}
          </div>
        )}

        {showDiffPane && selectedFile ? (
          <DiffViewer
            worktreePath={selectedFile.worktreePath}
            repoName={selectedFile.repoName}
            filePath={selectedFile.filePath}
            staged={selectedFile.staged}
            diffMode={prefs.diffMode}
            diffLayout={prefs.diffLayout}
            diff={fileDiff}
            loading={diffLoading}
            error={diffError}
            isNarrow={!isWide}
            comments={comments}
            onBack={() => {
              setSelectedFile(null);
              setFileDiff(null);
            }}
            onChangeLayout={(l) => void handleChangeLayout(l)}
            onOpenInEditor={(abs) => void handleOpenInEditor(abs)}
            onAddComment={handleAddComment}
            onRemoveComment={handleRemoveComment}
          />
        ) : (
          isWide &&
          worktrees.length > 0 && (
            <div className="diff-pane">
              <div className="empty-state" style={{ margin: 'auto' }}>
                Select a changed file on the left to inspect its diff and add review comments.
              </div>
            </div>
          )
        )}
      </div>

      <CommentTray
        comments={comments}
        canUpdateModelContext={Boolean(hostCaps?.updateModelContext)}
        canSendMessage={Boolean(hostCaps?.message)}
        onRemoveComment={handleRemoveComment}
        onClear={() => setComments([])}
        onAttachToPrompt={handleAttachToPrompt}
        onSendToChat={handleSendToChat}
      />

      <footer className="app-footer">
        {showManualAdd ? (
          <form className="add-worktree-bar" onSubmit={(e) => void handleManualAddSubmit(e)}>
            <input
              type="text"
              placeholder="/abs/path/to/custom-worktree (or ~/...)"
              value={manualPathInput}
              onChange={(e) => setManualPathInput(e.target.value)}
              autoFocus
            />
            <button
              type="submit"
              className="btn btn-primary btn-xs"
              disabled={addingWorktree || !manualPathInput.trim()}
            >
              {addingWorktree ? 'Adding…' : 'Add'}
            </button>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => setShowManualAdd(false)}
            >
              Cancel
            </button>
          </form>
        ) : (
          <div className="app-footer-row">
            <button
              type="button"
              className="footer-link-btn"
              onClick={() => setShowManualAdd(true)}
            >
              Add Worktree Manually
            </button>
          </div>
        )}
      </footer>
    </div>
  );
};
