import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_UI_PREFS = {
  diffMode: 'uncommitted',
  diffLayout: 'stacked',
  viewMode: 'normal',
  followLatest: true,
};

export const CONV_ID_RE = /^[a-zA-Z0-9_-]{4,128}$/;

export function defaultDataDir() {
  return join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'worktree-review');
}

export function ensureDir(dirPath) {
  mkdirSync(dirPath, { recursive: true });
}

export function loadState(dataDir) {
  const filePath = join(dataDir, 'state.json');
  const empty = {
    pinnedWorktrees: {},
    ignoredWorktrees: {},
    uiPrefs: { ...DEFAULT_UI_PREFS },
  };
  try {
    if (!existsSync(filePath)) return empty;
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    return {
      pinnedWorktrees:
        raw?.pinnedWorktrees && typeof raw.pinnedWorktrees === 'object' ? raw.pinnedWorktrees : {},
      ignoredWorktrees:
        raw?.ignoredWorktrees && typeof raw.ignoredWorktrees === 'object' ? raw.ignoredWorktrees : {},
      uiPrefs: {
        ...DEFAULT_UI_PREFS,
        ...(raw?.uiPrefs && typeof raw.uiPrefs === 'object' ? raw.uiPrefs : {}),
      },
    };
  } catch (err) {
    console.error('[worktree-review] Failed to read state.json:', err?.message || err);
    return empty;
  }
}

export function saveState(dataDir, state) {
  ensureDir(dataDir);
  const tmpPath = join(dataDir, `state.${process.pid}.tmp`);
  const targetPath = join(dataDir, 'state.json');
  writeFileSync(tmpPath, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, targetPath);
}

export function addPinnedWorktree(dataDir, conversationId, worktreePath) {
  const state = loadState(dataDir);
  const pinned = Array.isArray(state.pinnedWorktrees[conversationId])
    ? [...state.pinnedWorktrees[conversationId]]
    : [];
  if (!pinned.includes(worktreePath)) {
    pinned.push(worktreePath);
  }
  state.pinnedWorktrees[conversationId] = pinned;

  if (Array.isArray(state.ignoredWorktrees[conversationId])) {
    state.ignoredWorktrees[conversationId] = state.ignoredWorktrees[conversationId].filter(
      (p) => p !== worktreePath,
    );
  }

  saveState(dataDir, state);
  return state;
}

export function manageWorktreeVisibility(dataDir, conversationId, worktreePath, action) {
  const state = loadState(dataDir);
  const pinned = Array.isArray(state.pinnedWorktrees[conversationId])
    ? state.pinnedWorktrees[conversationId]
    : [];
  const ignored = Array.isArray(state.ignoredWorktrees[conversationId])
    ? state.ignoredWorktrees[conversationId]
    : [];

  if (action === 'unpin') {
    state.pinnedWorktrees[conversationId] = pinned.filter((p) => p !== worktreePath);
  } else if (action === 'ignore') {
    state.pinnedWorktrees[conversationId] = pinned.filter((p) => p !== worktreePath);
    if (!ignored.includes(worktreePath)) {
      state.ignoredWorktrees[conversationId] = [...ignored, worktreePath];
    }
  } else if (action === 'unignore') {
    state.ignoredWorktrees[conversationId] = ignored.filter((p) => p !== worktreePath);
  }

  saveState(dataDir, state);
  return state;
}

export function updateUiPrefs(dataDir, patch) {
  const state = loadState(dataDir);
  const next = { ...state.uiPrefs };
  if (patch.diffMode === 'uncommitted' || patch.diffMode === 'branch') {
    next.diffMode = patch.diffMode;
  }
  if (patch.diffLayout === 'stacked' || patch.diffLayout === 'split') {
    next.diffLayout = patch.diffLayout;
  }
  if (patch.viewMode === 'normal' || patch.viewMode === 'minimal') {
    next.viewMode = patch.viewMode;
  }
  if (typeof patch.followLatest === 'boolean') {
    next.followLatest = patch.followLatest;
  }
  state.uiPrefs = next;
  saveState(dataDir, state);
  return next;
}

export function readLsEnv(dataDir) {
  if (process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) {
    return {
      address: process.env.ANTIGRAVITY_LS_ADDRESS,
      csrfToken: process.env.ANTIGRAVITY_CSRF_TOKEN,
      appDataDir: process.env.ANTIGRAVITY_APP_DATA_DIR || '',
    };
  }
  try {
    const filePath = join(dataDir, 'ls_env.json');
    if (!existsSync(filePath)) return null;
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    if (raw?.address && raw?.csrfToken) {
      return {
        address: String(raw.address),
        csrfToken: String(raw.csrfToken),
        appDataDir: typeof raw.appDataDir === 'string' ? raw.appDataDir : '',
      };
    }
  } catch {
    // ignore malformed ls_env.json
  }
  return null;
}

export function resolveAppDataDir(dataDir) {
  if (process.env.ANTIGRAVITY_APP_DATA_DIR) {
    return process.env.ANTIGRAVITY_APP_DATA_DIR;
  }
  const lsEnv = readLsEnv(dataDir);
  if (lsEnv?.appDataDir) {
    return lsEnv.appDataDir;
  }
  return join(homedir(), '.gemini', 'antigravity');
}

export function readHookEvents(dataDir, conversationId) {
  if (!CONV_ID_RE.test(conversationId)) return [];
  const filePath = join(dataDir, 'hooks', `${conversationId}.jsonl`);
  if (!existsSync(filePath)) return [];
  try {
    const text = readFileSync(filePath, 'utf8');
    const events = [];
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        events.push(JSON.parse(trimmed));
      } catch {
        // skip corrupt line
      }
    }
    return events;
  } catch {
    return [];
  }
}

export function listHookSessionFiles(dataDir) {
  const hooksDir = join(dataDir, 'hooks');
  if (!existsSync(hooksDir)) return [];
  const out = [];
  try {
    for (const name of readdirSync(hooksDir)) {
      if (!name.endsWith('.jsonl')) continue;
      const id = name.slice(0, -'.jsonl'.length);
      if (!CONV_ID_RE.test(id)) continue;
      try {
        const st = statSync(join(hooksDir, name));
        out.push({ id, mtimeMs: st.mtimeMs });
      } catch {
        // ignore stat errors
      }
    }
  } catch {
    // ignore readdir errors
  }
  return out;
}
