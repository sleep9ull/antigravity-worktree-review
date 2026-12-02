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
  PluginUpdateApplyResult,
  PluginUpdateInfo,
  PrLookupResult,
  ReviewComment,
  SessionItem,
  SessionOverview,
  StopSignal,
  UiPrefs,
  WorktreeBranchList,
} from './types';

const TogglePaneResponseSchema = z.looseObject({
  isError: z.boolean().optional(),
});

declare const __APP_VERSION__: string;

const UPDATE_CHECK_COOLDOWN_MS = 10 * 60 * 1000;
const STOP_POLL_INTERVAL_MS = 1500;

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

function isNewerViewedSignal(
  nextMs: number,
  nextMtimeNs: string,
  prevMs: number,
  prevMtimeNs: string,
): boolean {
  if (nextMs <= 0) return false;
  if (nextMs !== prevMs) return nextMs > prevMs;
  return compareAnnotationMtimeNs(nextMtimeNs, prevMtimeNs) > 0;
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
    const appVersion = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.1.0';
    sharedApp = new McpApp({ name: 'Worktree Review', version: appVersion }, {});
  }
  return sharedApp;
}

export const App: React.FC = () => {
  const [connected, setConnected] = useState(false);
  const [hostCaps, setHostCaps] = useState<McpUiHostCapabilities | undefined>(undefined);

  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [prefs, setPrefs] = useState<UiPrefs>({
    diffMode: 'uncommitted',
    diffLayout: 'stacked',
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
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() => new Set());
  const [updateInfo, setUpdateInfo] = useState<PluginUpdateInfo | null>(null);
  const [updatingPlugin, setUpdatingPlugin] = useState(false);

  useEffect(() => {
    setExpandedPaths(new Set());
  }, [selectedSessionId]);

  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const selectedSessionIdRef = useRef(selectedSessionId);
  selectedSessionIdRef.current = selectedSessionId;
  const selectedFileRef = useRef(selectedFile);
  selectedFileRef.current = selectedFile;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const busyActionRef = useRef(busyAction);
  busyActionRef.current = busyAction;
  const manualSessionLockRef = useRef(false);
  const seenConvStopMsRef = useRef<number | null>(null);
  const seenGlobalStopMsRef = useRef<number | null>(null);
  const seenViewedConvIdRef = useRef<string>('');
  const seenViewedMsRef = useRef<number>(0);
  const seenViewedMtimeNsRef = useRef<string>('0');
  const lastResolvedViewedKeyRef = useRef<string>('');
  const stopPollInFlightRef = useRef(false);
  const autoRefreshInFlightRef = useRef(false);
  const stopPollUnsupportedRef = useRef(false);
  const receivedToolResultRef = useRef(false);
  const lastUpdateCheckMsRef = useRef(0);
  const updateCheckInFlightRef = useRef(false);

  const syncStopSignalBaseline = useCallback((signal: StopSignal | undefined) => {
    if (!signal) return;
    if (!signal.conversationId || signal.conversationId === selectedSessionIdRef.current) {
      seenConvStopMsRef.current = Math.max(
        seenConvStopMsRef.current ?? 0,
        signal.conversationStopMs,
      );
    }
    seenGlobalStopMsRef.current = Math.max(seenGlobalStopMsRef.current ?? 0, signal.lastStopMs);
    if (
      signal.activeViewedConvId &&
      isNewerViewedSignal(
        signal.activeViewedMs,
        signal.activeViewedMtimeNs,
        seenViewedMsRef.current,
        seenViewedMtimeNsRef.current,
      )
    ) {
      seenViewedConvIdRef.current = signal.activeViewedConvId;
      seenViewedMsRef.current = signal.activeViewedMs;
      seenViewedMtimeNsRef.current = signal.activeViewedMtimeNs;
      if (signal.activeViewedConvId === selectedSessionIdRef.current) {
        lastResolvedViewedKeyRef.current = `${signal.activeViewedConvId}:${signal.activeViewedMs}:${signal.activeViewedMtimeNs}`;
      }
    }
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
      silent = false,
    ) => {
      if (!conversationId) {
        setOverview(null);
        setPrs({});
        return;
      }
      if (!silent) {
        setLoading(true);
        setBanner(null);
      }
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
          if (!silent) {
            const msg = res.content?.find((c) => c.type === 'text')?.text || 'Failed to inspect session';
            setBanner({ kind: 'error', text: msg });
          }
          return;
        }
        const sc = res.structuredContent as
          | { overview?: SessionOverview; stopSignal?: StopSignal }
          | undefined;
        if (sc?.stopSignal) {
          syncStopSignalBaseline(sc.stopSignal);
        }
        if (sc?.overview) {
          setOverview(sc.overview);
          setPrefs(sc.overview.prefs);
          void fetchPrs(sc.overview.worktrees, refreshPrs);
        }
      } catch (err) {
        if (!silent) {
          setBanner({
            kind: 'error',
            text: err instanceof Error ? err.message : 'Failed to load session overview',
          });
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [fetchPrs, syncStopSignalBaseline],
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
          selectedSessionIdRef.current = target;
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
        | { sessions?: SessionItem[]; overview?: SessionOverview; stopSignal?: StopSignal }
        | undefined;

      if (Array.isArray(sc?.sessions)) {
        setSessions(sc.sessions);
      }
      if (sc?.overview) {
        if (sc.overview.conversationId) {
          selectedSessionIdRef.current = sc.overview.conversationId;
          setSelectedSessionId(sc.overview.conversationId);
        }
        setOverview(sc.overview);
        setPrefs(sc.overview.prefs);
        void fetchPrs(sc.overview.worktrees, false);
      }
      if (sc?.stopSignal) {
        syncStopSignalBaseline(sc.stopSignal);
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
  }, [fetchPrs, loadSessionsAndInitial, syncStopSignalBaseline]);

  const loadFileDiff = useCallback(
    async (
      target: { worktreePath: string; filePath: string; staged: boolean },
      mode: 'uncommitted' | 'branch',
      silent = false,
    ) => {
      if (!silent) {
        setDiffLoading(true);
        setDiffError(null);
      }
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
          if (!silent) {
            const msg = res.content?.find((c) => c.type === 'text')?.text || 'Failed to load diff';
            setDiffError(msg);
            setFileDiff(null);
          }
          return;
        }
        const sc = res.structuredContent as { diff?: FileDiffPayload } | undefined;
        setDiffError(null);
        setFileDiff(sc?.diff ?? null);
      } catch (err) {
        if (!silent) {
          setDiffError(err instanceof Error ? err.message : 'Failed to load diff');
          setFileDiff(null);
        }
      } finally {
        if (!silent) {
          setDiffLoading(false);
        }
      }
    },
    [],
  );

  const handleSelectSession = async (id: string) => {
    manualSessionLockRef.current = true;
    seenConvStopMsRef.current = null;
    selectedSessionIdRef.current = id;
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

  const handleRefresh = async () => {
    manualSessionLockRef.current = false;
    const app = getMcpApp();
    setLoading(true);
    void checkForUpdates(true);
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
        seenConvStopMsRef.current = null;
        selectedSessionIdRef.current = target;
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

  const handleListBranches = useCallback(async (worktreePath: string): Promise<WorktreeBranchList | null> => {
    try {
      const res = await getMcpApp().callServerTool({
        name: 'app_list_branches',
        arguments: { worktreePath },
      });
      if (res.isError) return null;
      const sc = res.structuredContent as { branchList?: WorktreeBranchList } | undefined;
      return sc?.branchList ?? null;
    } catch {
      return null;
    }
  }, []);

  const handleSelectBaseBranch = useCallback(
    async (worktreePath: string, baseBranch: string | null) => {
      setBanner(null);
      try {
        const res = await getMcpApp().callServerTool({
          name: 'app_set_base_branch',
          arguments: { worktreePath, baseBranch },
        });
        if (res.isError) {
          const msg =
            res.content?.find((c) => c.type === 'text')?.text || 'Failed to update base branch';
          setBanner({ kind: 'error', text: msg });
          return;
        }
        const convId = selectedSessionIdRef.current;
        if (convId) {
          await loadSessionOverview(convId, prefsRef.current.diffMode, false, false);
        }
        const currentFile = selectedFileRef.current;
        if (
          currentFile &&
          currentFile.worktreePath === worktreePath &&
          prefsRef.current.diffMode === 'branch'
        ) {
          await loadFileDiff(currentFile, 'branch');
        }
      } catch (err) {
        setBanner({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Failed to update base branch',
        });
      }
    },
    [loadFileDiff, loadSessionOverview],
  );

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

  const checkForUpdates = useCallback(async (force = false) => {
    if (updateCheckInFlightRef.current) return;
    if (
      !force &&
      lastUpdateCheckMsRef.current > 0 &&
      Date.now() - lastUpdateCheckMsRef.current < UPDATE_CHECK_COOLDOWN_MS
    ) {
      return;
    }
    updateCheckInFlightRef.current = true;
    lastUpdateCheckMsRef.current = Date.now();
    try {
      const app = getMcpApp();
      const res = await app.callServerTool({
        name: 'app_check_update',
        arguments: {},
      });
      if (res.isError) return;
      const sc = res.structuredContent as { update?: PluginUpdateInfo } | undefined;
      if (sc?.update) {
        setUpdateInfo(sc.update);
      }
    } catch {
      // Silent background update check
    } finally {
      updateCheckInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!connected) return;
    void checkForUpdates(true);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void checkForUpdates(false);
      }
    };
    const intervalId = setInterval(() => {
      void checkForUpdates(false);
    }, 30 * 60 * 1000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [connected, checkForUpdates]);

  const pollStopSignal = useCallback(async () => {
    if (
      !connected ||
      stopPollUnsupportedRef.current ||
      stopPollInFlightRef.current ||
      autoRefreshInFlightRef.current ||
      loadingRef.current ||
      Boolean(busyActionRef.current) ||
      document.visibilityState !== 'visible'
    ) {
      return;
    }

    const requestedConvId = selectedSessionIdRef.current;
    stopPollInFlightRef.current = true;
    try {
      const app = getMcpApp();
      const res = await app.callServerTool({
        name: 'app_get_stop_signal',
        arguments: requestedConvId ? { conversationId: requestedConvId } : {},
      });
      if (res.isError) {
        const rawMsg = res.content?.find((c) => c.type === 'text')?.text || '';
        if (/not found on mcp server/i.test(rawMsg)) {
          stopPollUnsupportedRef.current = true;
        }
        return;
      }

      const sc = res.structuredContent as { signal?: StopSignal } | undefined;
      const signal = sc?.signal;
      if (!signal) return;
      if (requestedConvId !== selectedSessionIdRef.current) return;

      const viewedKey = signal.activeViewedConvId
        ? `${signal.activeViewedConvId}:${signal.activeViewedMs}:${signal.activeViewedMtimeNs}`
        : '';
      const viewedStrictlyNewer =
        Boolean(signal.activeViewedConvId) &&
        isNewerViewedSignal(
          signal.activeViewedMs,
          signal.activeViewedMtimeNs,
          seenViewedMsRef.current,
          seenViewedMtimeNsRef.current,
        );
      const switchedToDifferentViewedConv =
        viewedStrictlyNewer &&
        Boolean(seenViewedConvIdRef.current) &&
        signal.activeViewedConvId !== seenViewedConvIdRef.current;
      const shouldSyncActiveViewed =
        Boolean(signal.activeViewedConvId) &&
        signal.activeViewedConvId !== requestedConvId &&
        viewedKey !== lastResolvedViewedKeyRef.current &&
        (!manualSessionLockRef.current || switchedToDifferentViewedConv);

      if (viewedStrictlyNewer) {
        seenViewedConvIdRef.current = signal.activeViewedConvId;
        seenViewedMsRef.current = signal.activeViewedMs;
        seenViewedMtimeNsRef.current = signal.activeViewedMtimeNs;
      }

      if (seenConvStopMsRef.current === null) {
        seenConvStopMsRef.current = signal.conversationStopMs;
        if (seenGlobalStopMsRef.current === null || signal.lastStopMs > seenGlobalStopMsRef.current) {
          seenGlobalStopMsRef.current = signal.lastStopMs;
        }
        if (!shouldSyncActiveViewed) {
          return;
        }
      }

      const convStopped =
        Boolean(requestedConvId) &&
        seenConvStopMsRef.current !== null &&
        signal.conversationStopMs > seenConvStopMsRef.current;
      const globalStopped = signal.lastStopMs > (seenGlobalStopMsRef.current ?? 0);
      if (!shouldSyncActiveViewed && !convStopped && !globalStopped) return;

      autoRefreshInFlightRef.current = true;
      seenConvStopMsRef.current = Math.max(seenConvStopMsRef.current ?? 0, signal.conversationStopMs);
      seenGlobalStopMsRef.current = Math.max(seenGlobalStopMsRef.current ?? 0, signal.lastStopMs);

      try {
        if (shouldSyncActiveViewed) {
          lastResolvedViewedKeyRef.current = viewedKey;
          if (switchedToDifferentViewedConv) {
            manualSessionLockRef.current = false;
          }
          const listRes = await app.callServerTool({
            name: 'app_list_sessions',
            arguments: { limit: 60 },
          });
          if (listRes.isError) return;
          const listSc = listRes.structuredContent as { sessions?: SessionItem[] } | undefined;
          if (!Array.isArray(listSc?.sessions)) return;

          setSessions(listSc.sessions);
          const activeId = pickDefaultSessionId(listSc.sessions);
          if (activeId && activeId !== requestedConvId) {
            seenConvStopMsRef.current = null;
            selectedSessionIdRef.current = activeId;
            setSelectedSessionId(activeId);
            setSelectedFile(null);
            setFileDiff(null);
            await loadSessionOverview(activeId, prefsRef.current.diffMode, true, false, true);
          }
          return;
        }

        if (convStopped) {
          await loadSessionOverview(requestedConvId, prefsRef.current.diffMode, true, false, true);
          const currentFile = selectedFileRef.current;
          if (currentFile && selectedSessionIdRef.current === requestedConvId) {
            await loadFileDiff(currentFile, prefsRef.current.diffMode, true);
          }
          return;
        }

        if (globalStopped && !manualSessionLockRef.current) {
          const listRes = await app.callServerTool({
            name: 'app_list_sessions',
            arguments: { limit: 60 },
          });
          if (listRes.isError) return;
          const listSc = listRes.structuredContent as { sessions?: SessionItem[] } | undefined;
          if (!Array.isArray(listSc?.sessions)) return;

          setSessions(listSc.sessions);
          const activeId = pickDefaultSessionId(listSc.sessions);
          if (activeId && activeId !== requestedConvId) {
            seenConvStopMsRef.current = null;
            selectedSessionIdRef.current = activeId;
            setSelectedSessionId(activeId);
            setSelectedFile(null);
            setFileDiff(null);
            await loadSessionOverview(activeId, prefsRef.current.diffMode, true, false, true);
          } else if (requestedConvId) {
            await loadSessionOverview(requestedConvId, prefsRef.current.diffMode, true, false, true);
            const currentFile = selectedFileRef.current;
            if (currentFile && selectedSessionIdRef.current === requestedConvId) {
              await loadFileDiff(currentFile, prefsRef.current.diffMode, true);
            }
          }
        }
      } finally {
        autoRefreshInFlightRef.current = false;
      }
    } catch {
      // Keep auto-refresh silent across transient host reloads
    } finally {
      stopPollInFlightRef.current = false;
    }
  }, [connected, loadFileDiff, loadSessionOverview]);

  useEffect(() => {
    if (!connected) return;
    void pollStopSignal();
    const intervalId = setInterval(() => {
      void pollStopSignal();
    }, STOP_POLL_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void pollStopSignal();
      }
    };
    const onFocus = () => {
      void pollStopSignal();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onFocus);
    };
  }, [connected, pollStopSignal]);

  const formatUpdateToolError = (rawMessage: string, fallback: string): string => {
    const trimmed = rawMessage.trim();
    if (/not found on mcp server/i.test(trimmed)) {
      return 'Worktree Review MCP server is running an older version. Please restart it in MCP Servers settings, then reopen the panel.';
    }
    return trimmed || fallback;
  };

  const handleApplyUpdate = useCallback(async () => {
    setUpdatingPlugin(true);
    try {
      const app = getMcpApp();
      const res = await app.callServerTool({
        name: 'app_apply_update',
        arguments: {},
      });
      if (res.isError) {
        const rawMsg = res.content?.find((c) => c.type === 'text')?.text || '';
        setBanner({
          kind: 'error',
          text: formatUpdateToolError(rawMsg, 'Update failed.'),
        });
        return;
      }
      const sc = res.structuredContent as { result?: PluginUpdateApplyResult } | undefined;
      const result = sc?.result;
      if (result?.ok) {
        setUpdateInfo({
          status: 'up_to_date',
          hasUpdate: false,
          behindCount: 0,
          currentVersion: result.currentVersion,
          latestVersion: result.currentVersion,
          latestTag: result.targetTag,
          localSha: result.currentSha,
          remoteSha: result.currentSha,
          branch: updateInfo?.branch ?? 'main',
          remoteRef: result.targetTag ?? updateInfo?.remoteRef ?? 'origin/main',
          message: result.message,
        });
        setBanner({ kind: 'info', text: result.message });
      } else {
        setBanner({
          kind: 'error',
          text: result?.message || 'Update failed.',
        });
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      setBanner({
        kind: 'error',
        text: formatUpdateToolError(rawMsg, 'Update failed.'),
      });
    } finally {
      setUpdatingPlugin(false);
    }
  }, [updateInfo]);

  const worktrees = useMemo(() => overview?.worktrees ?? [], [overview]);

  const allExpanded =
    worktrees.length > 0 && worktrees.every((wt) => expandedPaths.has(wt.worktreePath));

  const handleToggleExpandAll = () => {
    if (worktrees.length === 0) return;
    setExpandedPaths(
      allExpanded ? new Set() : new Set(worktrees.map((wt) => wt.worktreePath)),
    );
  };

  const handleToggleCard = (worktreePath: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(worktreePath)) {
        next.delete(worktreePath);
      } else {
        next.add(worktreePath);
      }
      return next;
    });
  };

  return (
    <div className="app-shell">
      <HeaderBar
        sessions={sessions}
        selectedSessionId={selectedSessionId}
        diffMode={prefs.diffMode}
        allExpanded={allExpanded}
        hasWorktrees={worktrees.length > 0}
        loading={loading}
        onSelectSession={(id) => void handleSelectSession(id)}
        onChangeDiffMode={(m) => void handleChangeDiffMode(m)}
        onToggleExpandAll={handleToggleExpandAll}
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

      <div className="workspace-body">
        {selectedFile ? (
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
          <div className="repo-list-pane">
            {!connected && !overview && (
              <div className="empty-state">Connecting to Antigravity…</div>
            )}

            {connected && !loading && worktrees.length === 0 && (
              <div className="empty-state">
                <div style={{ fontWeight: 600 }}>No Git worktrees detected for this session yet</div>
                <div style={{ maxWidth: '300px', fontSize: '14.5px' }}>
                  Edits and terminal commands in custom worktrees are captured automatically via hooks
                  and transcript scanning.
                </div>
              </div>
            )}

            {worktrees.map((wt) => (
              <WorktreeCard
                key={wt.worktreePath}
                worktree={wt}
                prResult={prs[wt.worktreePath]}
                diffMode={prefs.diffMode}
                collapsed={!expandedPaths.has(wt.worktreePath)}
                selectedFile={selectedFile}
                busyAction={busyAction}
                canOpenLinks={Boolean(hostCaps?.openLinks)}
                onSelectFile={handleSelectFile}
                onOpenLink={(url) => void handleOpenLink(url)}
                onToggleCollapsed={() => handleToggleCard(wt.worktreePath)}
                onGitAction={handleGitAction}
                onListBranches={handleListBranches}
                onSelectBaseBranch={handleSelectBaseBranch}
              />
            ))}
          </div>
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
        <div className="app-footer-row">
          {updateInfo?.hasUpdate ? (
            <button
              type="button"
              className="footer-capsule-btn footer-capsule-update"
              disabled={updatingPlugin}
              onClick={() => void handleApplyUpdate()}
              title={`Update v${updateInfo.currentVersion} → ${updateInfo.latestTag ?? updateInfo.remoteSha} — click to update`}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M8 12.5V3.5" />
                <path d="M4.25 7.25L8 3.5L11.75 7.25" />
              </svg>
              <span>
                {updatingPlugin ? 'updating…' : `update ${updateInfo.latestTag ?? ''}`.trim()}
              </span>
            </button>
          ) : updateInfo?.status === 'up_to_date' ? (
            <button
              type="button"
              className="footer-capsule-btn footer-capsule-idle"
              onClick={() => void checkForUpdates(true)}
              title={`Worktree Review v${updateInfo.currentVersion} (${updateInfo.localSha}) — click to check for new releases`}
            >
              <span>{`v${updateInfo.currentVersion} · up to date`}</span>
            </button>
          ) : (
            <span className="footer-capsule-placeholder" aria-hidden="true" />
          )}
        </div>
      </footer>
    </div>
  );
};
