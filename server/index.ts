#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  cleanCandidatePath,
  discoverWorktreesForSession,
  getMostRecentlyViewedSession,
  isMoreRecentlyViewed,
  listSessions,
} from './discovery.js';
import {
  getFileDiff,
  getWorktreeStatus,
  listWorktreeBranches,
  resolveWorktreeInfo,
  runGitAction,
  verifyBaseBranchRef,
} from './git.js';
import { getPrStatusForWorktrees } from './github.js';
import {
  addPinnedWorktree,
  CONV_ID_RE,
  defaultDataDir,
  ensureDir,
  loadState,
  manageWorktreeVisibility,
  readStopSignal,
  recordStopSignal,
  setWorktreeBaseBranch,
  updateUiPrefs,
} from './storage.js';
import {
  type DiffMode,
  isRecord,
  type SessionItem,
  type SessionOverview,
  type StopSignal,
  type WorktreeInfo,
} from './types.js';
import { applyPluginUpdate, checkForUpdate, readPluginVersion } from './updater.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_URI = 'ui://worktree-review/app.html';
const APP_MIME = 'text/html;profile=mcp-app';
const GIT_CONCURRENCY = 6;

interface CliArgs {
  dataDir: string;
  htmlPath: string;
  pluginRoot: string;
}

function parseCliArgs(argv: readonly string[]): CliArgs {
  let dataDir = process.env.PLUGIN_DATA || defaultDataDir();
  let htmlPath =
    process.env.WORKTREE_REVIEW_HTML || join(__dirname, '..', '..', 'web', 'dist', 'app.html');
  let pluginRoot =
    process.env.WORKTREE_REVIEW_PLUGIN_ROOT || join(__dirname, '..', '..');

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (val) dataDir = val;
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg.startsWith('--html=')) {
      const val = arg.slice('--html='.length).trim();
      if (val) htmlPath = val;
    } else if (arg === '--html' && argv[i + 1]) {
      htmlPath = argv[++i];
    } else if (arg.startsWith('--plugin-root=')) {
      const val = arg.slice('--plugin-root='.length).trim();
      if (val) pluginRoot = val;
    } else if (arg === '--plugin-root' && argv[i + 1]) {
      pluginRoot = argv[++i];
    }
  }

  return { dataDir, htmlPath, pluginRoot };
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  async function worker(): Promise<void> {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx], idx);
    }
  }

  const count = Math.min(limit, Math.max(1, items.length));
  await Promise.all(Array.from({ length: count }, () => worker()));
  return results;
}

async function buildSessionOverview(
  dataDir: string,
  conversationId: string,
  diffMode?: DiffMode,
  forceRescan = false,
): Promise<SessionOverview> {
  const state = loadState(dataDir);
  const mode: DiffMode =
    diffMode === 'branch' || diffMode === 'uncommitted' ? diffMode : state.uiPrefs.diffMode;

  const discovered = conversationId
    ? await discoverWorktreesForSession(dataDir, conversationId, forceRescan)
    : [];

  const worktrees = await mapConcurrent(discovered, GIT_CONCURRENCY, (item) =>
    getWorktreeStatus(item.worktreePath, mode, {
      sources: item.sources,
      touchedFiles: item.touchedFiles,
      preferredBaseBranch: state.baseBranches[item.worktreePath],
    }),
  );

  let filesCount = 0;
  let added = 0;
  let deleted = 0;
  let linkedWorktrees = 0;

  for (const wt of worktrees) {
    if (wt.isLinkedWorktree) linkedWorktrees++;
    filesCount += wt.files.length;
    added += wt.totalAdded || 0;
    deleted += wt.totalDeleted || 0;
  }

  return {
    conversationId: conversationId || '',
    diffMode: mode,
    worktrees,
    totals: {
      repos: worktrees.length,
      linkedWorktrees,
      files: filesCount,
      added,
      deleted,
    },
    prefs: state.uiPrefs,
  };
}

function resolveDefaultSessionId(sessions: readonly SessionItem[]): string {
  if (!Array.isArray(sessions) || sessions.length === 0) return '';
  let bestViewed: SessionItem | null = null;
  for (const s of sessions) {
    if (isMoreRecentlyViewed(s, bestViewed)) {
      bestViewed = s;
    }
  }
  if (bestViewed) return bestViewed.id;
  const running = sessions.find((s) => s.runState === 'RUN_STATE_RUNNING');
  if (running) return running.id;
  const withHooks = sessions.find((s) => s.hasHookEvents || s.pinnedCount > 0);
  if (withHooks) return withHooks.id;
  return sessions[0].id;
}

function extractMetaConversationId(extra: unknown): string {
  if (!isRecord(extra)) return '';
  const meta = isRecord(extra._meta) ? extra._meta : null;
  const requestInfo = isRecord(extra.requestInfo) ? extra.requestInfo : null;
  const candidates: unknown[] = [
    meta?.conversationId,
    meta?.conversation_id,
    meta?.cascadeId,
    meta?.['com.google.antigravity/conversationId'],
    requestInfo?.conversationId,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && CONV_ID_RE.test(c.trim())) {
      return c.trim();
    }
  }
  return '';
}

function getCurrentStopSignal(dataDirPath: string, conversationId?: string): StopSignal {
  return readStopSignal(dataDirPath, conversationId, getMostRecentlyViewedSession(dataDirPath));
}

function formatOverviewText(overview: SessionOverview): string {
  if (!overview.conversationId) {
    return 'No Antigravity session detected yet. Open Worktree Review in the side panel to select a session or add custom worktree paths.';
  }
  if (overview.worktrees.length === 0) {
    return `Session ${overview.conversationId}: no Git worktrees discovered yet. Use register_worktrees or "Add Worktree Manually" in the Worktree Review panel to attach custom worktree directories.`;
  }
  const lines = [
    `Session ${overview.conversationId} (${overview.diffMode} mode) — ${overview.totals.repos} repo(s), ${overview.totals.files} changed file(s), +${overview.totals.added} -${overview.totals.deleted}:`,
  ];
  for (const wt of overview.worktrees) {
    const wtTag = wt.isLinkedWorktree ? ' [linked worktree]' : '';
    const srcTag = wt.sources.length ? ` (${wt.sources.join(',')})` : '';
    lines.push(
      `- ${wt.repoName}${wtTag}${srcTag} | branch: ${wt.branch} | +${wt.totalAdded} -${wt.totalDeleted} | ${wt.files.length} file(s) | ${wt.worktreePath}`,
    );
  }
  return lines.join('\n');
}

function loadAppHtml(path: string): string {
  if (!existsSync(path)) {
    return `<!doctype html><html><body style="font-family:system-ui;padding:16px"><h3>Worktree Review UI bundle missing</h3><p>Expected HTML at: <code>${path}</code></p><p>Run <code>npm run build:web</code> inside the plugin directory.</p></body></html>`;
  }
  return readFileSync(path, 'utf8');
}

function okResult(text: string, structuredContent?: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text }],
    ...(structuredContent !== undefined ? { structuredContent } : {}),
  };
}

const { dataDir, htmlPath, pluginRoot } = parseCliArgs(process.argv.slice(2));
ensureDir(dataDir);
const pluginVersion = readPluginVersion(pluginRoot);

const server = new McpServer({
  name: 'worktree-review',
  version: pluginVersion,
});

// UI resource served fresh on each open (limit: 10 MiB, mime: text/html;profile=mcp-app)
server.registerResource(
  'worktree-review-app',
  APP_URI,
  {
    title: 'Worktree Review',
    description: 'Interactive multi-repository & custom worktree Git/PR inspector',
    mimeType: APP_MIME,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: APP_MIME,
        text: loadAppHtml(htmlPath),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }),
);

// 1. Primary UI entrypoint tool (Model + App)
server.registerTool(
  'open_worktree_review',
  {
    title: 'Worktree Review',
    description:
      'Open the Worktree Review side-panel viewer to inspect Git status, diffs, and GitHub PRs across all repositories and custom worktree paths touched in a session.',
    inputSchema: {
      conversation_id: z
        .string()
        .optional()
        .describe('Antigravity conversation/session ID to inspect. Defaults to the latest active session.'),
      worktrees: z
        .array(z.string())
        .optional()
        .describe('Optional custom worktree paths to pin to this session before rendering.'),
      diff_mode: z
        .enum(['uncommitted', 'branch'])
        .optional()
        .describe('Diff comparison mode: uncommitted changes or branch diff against base.'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [{ type: 'aux_pane', title: 'Worktree Review' }],
      },
    },
  },
  async (args, extra) => {
    const sessions = await listSessions(dataDir, 60);
    const requestedId =
      typeof args.conversation_id === 'string' && CONV_ID_RE.test(args.conversation_id.trim())
        ? args.conversation_id.trim()
        : '';
    const targetConvId =
      requestedId || extractMetaConversationId(extra) || resolveDefaultSessionId(sessions);

    if (targetConvId && Array.isArray(args.worktrees)) {
      for (const rawPath of args.worktrees) {
        const cleaned = cleanCandidatePath(rawPath);
        if (!cleaned) continue;
        const info = await resolveWorktreeInfo(cleaned);
        if (info) {
          addPinnedWorktree(dataDir, targetConvId, info.worktreePath);
        }
      }
    }

    const overview = await buildSessionOverview(dataDir, targetConvId, args.diff_mode, true);

    // Keep trajectory Step payload safely below Antigravity's 1 MiB CallToolResult cap
    const compactWorktrees = overview.worktrees.map((wt) => ({
      ...wt,
      files: wt.files.slice(0, 250),
      filesTruncated: wt.files.length > 250,
    }));
    const compactOverview: SessionOverview = { ...overview, worktrees: compactWorktrees };

    return okResult(formatOverviewText(overview), {
      sessions,
      overview: compactOverview,
      stopSignal: getCurrentStopSignal(dataDir, targetConvId),
    });
  },
);

// 2. Register custom worktree paths from agent turns (Model + App)
server.registerTool(
  'register_worktrees',
  {
    title: 'Register Worktrees',
    description:
      'Pin one or more custom Git worktree or repository directory paths to an Antigravity session so Worktree Review tracks them.',
    inputSchema: {
      paths: z
        .array(z.string())
        .min(1)
        .describe('Absolute directory or file paths inside custom Git worktrees to pin.'),
      conversation_id: z
        .string()
        .optional()
        .describe('Target session ID. Defaults to the latest active session.'),
    },
    _meta: {
      ui: {
        visibility: ['model', 'app'],
      },
    },
  },
  async ({ paths, conversation_id }) => {
    const sessions = await listSessions(dataDir, 20);
    const targetConvId =
      typeof conversation_id === 'string' && CONV_ID_RE.test(conversation_id.trim())
        ? conversation_id.trim()
        : resolveDefaultSessionId(sessions);

    if (!targetConvId) {
      throw new Error('Could not determine a target conversation_id to register worktrees.');
    }

    const registered: WorktreeInfo[] = [];
    const rejected: string[] = [];

    for (const rawPath of paths) {
      const cleaned = cleanCandidatePath(rawPath);
      const info = cleaned ? await resolveWorktreeInfo(cleaned) : null;
      if (!info) {
        rejected.push(rawPath);
        continue;
      }
      addPinnedWorktree(dataDir, targetConvId, info.worktreePath);
      registered.push(info);
    }

    if (registered.length > 0) {
      recordStopSignal(dataDir, targetConvId);
    }

    const lines: string[] = [];
    if (registered.length > 0) {
      lines.push(
        `Registered ${registered.length} worktree(s) for session ${targetConvId}:\n` +
          registered
            .map(
              (r) =>
                `- ${r.repoName}${r.isLinkedWorktree ? ' [linked worktree]' : ''}: ${r.worktreePath}`,
            )
            .join('\n'),
      );
    }
    if (rejected.length > 0) {
      lines.push(`Ignored non-git or missing path(s): ${rejected.join(', ')}`);
    }

    return okResult(lines.join('\n\n') || 'No valid Git worktrees found.', {
      conversationId: targetConvId,
      registered,
      rejected,
    });
  },
);

const APP_ONLY: Record<string, unknown> = { ui: { visibility: ['app'] } };

// 3. App-only: list sessions
server.registerTool(
  'app_list_sessions',
  {
    title: 'List Sessions',
    description: 'Internal app tool to list recent Antigravity sessions.',
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional(),
    },
    _meta: APP_ONLY,
  },
  async ({ limit }) => {
    const sessions = await listSessions(dataDir, limit ?? 60);
    const state = loadState(dataDir);
    return okResult(`Loaded ${sessions.length} session(s).`, {
      sessions,
      prefs: state.uiPrefs,
    });
  },
);

// 4. App-only: batched overview for one session
server.registerTool(
  'app_get_session_overview',
  {
    title: 'Get Session Overview',
    description: 'Internal app tool to inspect all worktrees discovered for a session.',
    inputSchema: {
      conversationId: z.string(),
      diffMode: z.enum(['uncommitted', 'branch']).optional(),
      forceRescan: z.boolean().optional(),
    },
    _meta: APP_ONLY,
  },
  async ({ conversationId, diffMode, forceRescan }) => {
    const overview = await buildSessionOverview(
      dataDir,
      conversationId,
      diffMode,
      Boolean(forceRescan),
    );
    return okResult(formatOverviewText(overview), {
      overview,
      stopSignal: getCurrentStopSignal(dataDir, conversationId),
    });
  },
);

// 5. App-only: GitHub PR status
server.registerTool(
  'app_get_prs',
  {
    title: 'Get GitHub PR Status',
    description: 'Internal app tool to fetch GitHub PR metadata via gh CLI.',
    inputSchema: {
      items: z.array(
        z.object({
          worktreePath: z.string(),
          branch: z.string(),
        }),
      ),
      forceRefresh: z.boolean().optional(),
    },
    _meta: APP_ONLY,
  },
  async ({ items, forceRefresh }) => {
    const prs = await getPrStatusForWorktrees(items, Boolean(forceRefresh));
    return okResult(`Checked PR status for ${items.length} worktree(s).`, { prs });
  },
);

// 6. App-only: single file diff (on-demand)
server.registerTool(
  'app_get_file_diff',
  {
    title: 'Get File Diff',
    description: 'Internal app tool to fetch unified diff for a single file.',
    inputSchema: {
      worktreePath: z.string(),
      filePath: z.string(),
      mode: z.enum(['uncommitted', 'branch']).optional(),
      staged: z.boolean().optional(),
    },
    _meta: APP_ONLY,
  },
  async ({ worktreePath, filePath, mode, staged }) => {
    const info = await resolveWorktreeInfo(worktreePath);
    const canonicalRoot = info?.worktreePath ?? worktreePath;
    const preferredBaseBranch = loadState(dataDir).baseBranches[canonicalRoot];
    const diff = await getFileDiff({
      worktreePath,
      filePath,
      mode: mode ?? 'uncommitted',
      staged: Boolean(staged),
      preferredBaseBranch,
    });
    return okResult(`Loaded diff for ${filePath}.`, { diff });
  },
);

// 7. App-only: Git actions
server.registerTool(
  'app_git_action',
  {
    title: 'Run Git Action',
    description:
      'Internal app tool to stage, unstage, discard, commit, push, fetch, sync, pull_rebase, merge_base, pull_base, merge_abort, stash, or stash_pop.',
    inputSchema: {
      worktreePath: z.string(),
      action: z.enum([
        'stage_file',
        'unstage_file',
        'stage_all',
        'unstage_all',
        'discard_file',
        'commit',
        'push',
        'fetch',
        'sync',
        'pull_rebase',
        'merge_base',
        'pull_base',
        'merge_abort',
        'stash',
        'stash_pop',
      ]),
      filePath: z.string().optional(),
      message: z.string().optional(),
      includeUnstaged: z.boolean().optional(),
      amend: z.boolean().optional(),
    },
    _meta: APP_ONLY,
  },
  async (params) => {
    const info = await resolveWorktreeInfo(params.worktreePath);
    const canonicalRoot = info?.worktreePath ?? params.worktreePath;
    const preferredBaseBranch = loadState(dataDir).baseBranches[canonicalRoot];
    const result = await runGitAction({ ...params, preferredBaseBranch });
    return okResult(result.message, { result });
  },
);

// 8. App-only: pin / unpin / ignore worktrees
server.registerTool(
  'app_manage_worktree',
  {
    title: 'Manage Worktrees',
    description: 'Internal app tool to pin, unpin, or ignore worktree paths for a session.',
    inputSchema: {
      conversationId: z.string(),
      action: z.enum(['add', 'unpin', 'ignore', 'unignore']),
      path: z.string(),
    },
    _meta: APP_ONLY,
  },
  async ({ conversationId, action, path }) => {
    if (!CONV_ID_RE.test(conversationId)) {
      throw new Error('Invalid conversationId');
    }
    const cleaned = cleanCandidatePath(path);
    if (!cleaned) {
      throw new Error(`Invalid path: ${path}. Provide an absolute path or ~/... path.`);
    }

    if (action === 'add') {
      const info = await resolveWorktreeInfo(cleaned);
      if (!info) {
        throw new Error(`Directory is not inside a Git repository or worktree: ${cleaned}`);
      }
      addPinnedWorktree(dataDir, conversationId, info.worktreePath);
      return okResult(`Pinned worktree ${info.worktreePath}`, {
        resolvedPath: info.worktreePath,
        repoName: info.repoName,
        isLinkedWorktree: info.isLinkedWorktree,
      });
    }

    manageWorktreeVisibility(dataDir, conversationId, cleaned, action);
    return okResult(`Updated worktree visibility (${action}) for ${cleaned}`, {
      resolvedPath: cleaned,
    });
  },
);

// 9. App-only: persist UI preferences
server.registerTool(
  'app_save_prefs',
  {
    title: 'Save UI Preferences',
    description: 'Internal app tool to persist UI preferences in PLUGIN_DATA.',
    inputSchema: {
      diffMode: z.enum(['uncommitted', 'branch']).optional(),
      diffLayout: z.enum(['stacked', 'split']).optional(),
      followLatest: z.boolean().optional(),
    },
    _meta: APP_ONLY,
  },
  async (patch) => {
    const prefs = updateUiPrefs(dataDir, patch);
    return okResult('Saved preferences.', { prefs });
  },
);

// 10. App-only: check remote for plugin updates
server.registerTool(
  'app_check_update',
  {
    title: 'Check Plugin Updates',
    description: 'Internal app tool to check whether the Worktree Review plugin repository has upstream updates.',
    inputSchema: {},
    _meta: APP_ONLY,
  },
  async () => {
    const update = await checkForUpdate(pluginRoot);
    return okResult(update.message || 'Checked for updates.', { update });
  },
);

// 11. App-only: pull and rebuild plugin updates
server.registerTool(
  'app_apply_update',
  {
    title: 'Apply Plugin Update',
    description: 'Internal app tool to pull upstream updates and rebuild Worktree Review.',
    inputSchema: {},
    _meta: APP_ONLY,
  },
  async () => {
    const result = await applyPluginUpdate(pluginRoot);
    return okResult(result.message, { result });
  },
);

// 12. App-only: read lightweight conversation Stop hook signal for auto-refresh
server.registerTool(
  'app_get_stop_signal',
  {
    title: 'Get Conversation Stop Signal',
    description:
      'Internal app tool to check the latest Stop hook timestamp for auto-refreshing Worktree Review.',
    inputSchema: {
      conversationId: z.string().optional(),
    },
    _meta: APP_ONLY,
  },
  async ({ conversationId }) => {
    const signal = getCurrentStopSignal(dataDir, conversationId);
    return okResult('Checked stop signal.', { signal });
  },
);

// 13. App-only: list available local/remote branches for a worktree
server.registerTool(
  'app_list_branches',
  {
    title: 'List Worktree Branches',
    description:
      'Internal app tool to list available remote and local branches for aligning a worktree.',
    inputSchema: {
      worktreePath: z.string(),
    },
    _meta: APP_ONLY,
  },
  async ({ worktreePath }) => {
    const info = await resolveWorktreeInfo(worktreePath);
    if (!info) {
      throw new Error(`Not a valid git worktree: ${worktreePath}`);
    }
    const { defaultBase, branches } = await listWorktreeBranches(info.worktreePath);
    const currentBase = loadState(dataDir).baseBranches[info.worktreePath] ?? null;
    return okResult(`Found ${branches.length} branch(es) for ${info.repoName}.`, {
      branchList: {
        worktreePath: info.worktreePath,
        branches,
        defaultBase,
        currentBase,
      },
    });
  },
);

// 14. App-only: persist custom comparison base branch for a worktree
server.registerTool(
  'app_set_base_branch',
  {
    title: 'Set Worktree Base Branch',
    description:
      'Internal app tool to set or reset the preferred comparison/pull base branch for a worktree.',
    inputSchema: {
      worktreePath: z.string(),
      baseBranch: z.string().nullable(),
    },
    _meta: APP_ONLY,
  },
  async ({ worktreePath, baseBranch }) => {
    const info = await resolveWorktreeInfo(worktreePath);
    if (!info) {
      throw new Error(`Not a valid git worktree: ${worktreePath}`);
    }
    const trimmed = typeof baseBranch === 'string' ? baseBranch.trim() : '';
    if (trimmed) {
      const valid = await verifyBaseBranchRef(info.worktreePath, trimmed);
      if (!valid) {
        throw new Error(`Branch ref not found in ${info.repoName}: ${trimmed}`);
      }
    }
    setWorktreeBaseBranch(dataDir, info.worktreePath, trimmed || null);
    return okResult(
      trimmed
        ? `Aligned ${info.repoName} against ${trimmed}.`
        : `Reset ${info.repoName} base branch to auto-detect.`,
      {
        worktreePath: info.worktreePath,
        baseBranch: trimmed || null,
      },
    );
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[worktree-review] MCP server started (dataDir=${dataDir})`);
