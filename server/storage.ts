import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  type ActiveViewedSession,
  getErrorMessage,
  type HookEventRecord,
  type HookSessionFile,
  isRecord,
  type LsEnv,
  type PluginState,
  type StopSignal,
  toStringArray,
  type UiPrefs,
  type UiPrefsPatch,
  type WorktreeVisibilityAction,
} from './types.js';

export const DEFAULT_UI_PREFS: UiPrefs = {
  diffMode: 'uncommitted',
  diffLayout: 'stacked',
  followLatest: true,
};

export const CONV_ID_RE = /^[a-zA-Z0-9_-]{4,128}$/;

export function defaultDataDir(): string {
  return join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'worktree-review');
}

export function ensureDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true });
}

function parsePathMap(rawMap: unknown): Record<string, string[]> {
  if (!isRecord(rawMap)) return {};
  const result: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(rawMap)) {
    const arr = toStringArray(value);
    if (arr.length > 0 || Array.isArray(value)) {
      result[key] = arr;
    }
  }
  return result;
}

function parseStringMap(rawMap: unknown): Record<string, string> {
  if (!isRecord(rawMap)) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawMap)) {
    if (typeof value === 'string' && value.trim()) {
      result[key] = value.trim();
    }
  }
  return result;
}

function parseUiPrefs(rawPrefs: unknown): UiPrefs {
  const next: UiPrefs = { ...DEFAULT_UI_PREFS };
  if (!isRecord(rawPrefs)) return next;
  if (rawPrefs.diffMode === 'uncommitted' || rawPrefs.diffMode === 'branch') {
    next.diffMode = rawPrefs.diffMode;
  }
  if (rawPrefs.diffLayout === 'stacked' || rawPrefs.diffLayout === 'split') {
    next.diffLayout = rawPrefs.diffLayout;
  }
  if (typeof rawPrefs.followLatest === 'boolean') {
    next.followLatest = rawPrefs.followLatest;
  }
  return next;
}

export function loadState(dataDir: string): PluginState {
  const filePath = join(dataDir, 'state.json');
  const empty: PluginState = {
    pinnedWorktrees: {},
    ignoredWorktrees: {},
    baseBranches: {},
    uiPrefs: { ...DEFAULT_UI_PREFS },
  };
  try {
    if (!existsSync(filePath)) return empty;
    const raw: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!isRecord(raw)) return empty;
    return {
      pinnedWorktrees: parsePathMap(raw.pinnedWorktrees),
      ignoredWorktrees: parsePathMap(raw.ignoredWorktrees),
      baseBranches: parseStringMap(raw.baseBranches),
      uiPrefs: parseUiPrefs(raw.uiPrefs),
    };
  } catch (err: unknown) {
    console.error('[worktree-review] Failed to read state.json:', getErrorMessage(err));
    return empty;
  }
}

export function saveState(dataDir: string, state: PluginState): void {
  ensureDir(dataDir);
  const tmpPath = join(dataDir, `state.${process.pid}.tmp`);
  const targetPath = join(dataDir, 'state.json');
  writeFileSync(tmpPath, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, targetPath);
}

export function addPinnedWorktree(
  dataDir: string,
  conversationId: string,
  worktreePath: string,
): PluginState {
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

export function manageWorktreeVisibility(
  dataDir: string,
  conversationId: string,
  worktreePath: string,
  action: WorktreeVisibilityAction,
): PluginState {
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

export function updateUiPrefs(dataDir: string, patch: UiPrefsPatch): UiPrefs {
  const state = loadState(dataDir);
  const next: UiPrefs = { ...state.uiPrefs };
  if (patch.diffMode === 'uncommitted' || patch.diffMode === 'branch') {
    next.diffMode = patch.diffMode;
  }
  if (patch.diffLayout === 'stacked' || patch.diffLayout === 'split') {
    next.diffLayout = patch.diffLayout;
  }
  if (typeof patch.followLatest === 'boolean') {
    next.followLatest = patch.followLatest;
  }
  state.uiPrefs = next;
  saveState(dataDir, state);
  return next;
}

export function setWorktreeBaseBranch(
  dataDir: string,
  worktreePath: string,
  baseBranch: string | null,
): PluginState {
  const state = loadState(dataDir);
  const nextBaseBranches = { ...state.baseBranches };
  const trimmed = typeof baseBranch === 'string' ? baseBranch.trim() : '';
  if (trimmed) {
    nextBaseBranches[worktreePath] = trimmed;
  } else {
    delete nextBaseBranches[worktreePath];
  }
  state.baseBranches = nextBaseBranches;
  saveState(dataDir, state);
  return state;
}

export function readLsEnv(dataDir: string): LsEnv | null {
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
    const raw: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (isRecord(raw) && raw.address && raw.csrfToken) {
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

export function resolveAppDataDir(dataDir: string): string {
  if (process.env.ANTIGRAVITY_APP_DATA_DIR) {
    return process.env.ANTIGRAVITY_APP_DATA_DIR;
  }
  const lsEnv = readLsEnv(dataDir);
  if (lsEnv?.appDataDir) {
    return lsEnv.appDataDir;
  }
  return join(homedir(), '.gemini', 'antigravity');
}

function parseHookEventRecord(raw: unknown): HookEventRecord | null {
  if (!isRecord(raw)) return null;
  const record: HookEventRecord = {};
  if (typeof raw.schemaVersion === 'number') record.schemaVersion = raw.schemaVersion;
  if (typeof raw.ts === 'string') record.ts = raw.ts;
  if (typeof raw.event === 'string') record.event = raw.event;
  if (typeof raw.convId === 'string') record.convId = raw.convId;
  if (typeof raw.tool === 'string') record.tool = raw.tool;
  if (typeof raw.kind === 'string') record.kind = raw.kind;
  if (Array.isArray(raw.paths)) record.paths = toStringArray(raw.paths);
  if (Array.isArray(raw.createdPaths)) record.createdPaths = toStringArray(raw.createdPaths);
  if (typeof raw.cwd === 'string') record.cwd = raw.cwd;
  if (typeof raw.transcriptPath === 'string') record.transcriptPath = raw.transcriptPath;
  if (Array.isArray(raw.workspacePaths)) record.workspacePaths = toStringArray(raw.workspacePaths);
  return record;
}

export function readHookEvents(dataDir: string, conversationId: string): HookEventRecord[] {
  if (!CONV_ID_RE.test(conversationId)) return [];
  const filePath = join(dataDir, 'hooks', `${conversationId}.jsonl`);
  if (!existsSync(filePath)) return [];
  try {
    const text = readFileSync(filePath, 'utf8');
    const events: HookEventRecord[] = [];
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed: unknown = JSON.parse(trimmed);
        const rec = parseHookEventRecord(parsed);
        if (rec) events.push(rec);
      } catch {
        // skip corrupt line
      }
    }
    return events;
  } catch {
    return [];
  }
}

export function listHookSessionFiles(dataDir: string): HookSessionFile[] {
  const hooksDir = join(dataDir, 'hooks');
  if (!existsSync(hooksDir)) return [];
  const out: HookSessionFile[] = [];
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

interface StopMarkerData {
  convId: string;
  ts: string;
  epochMs: number;
}

function readStopMarker(filePath: string): StopMarkerData | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!isRecord(raw)) return null;
    const convId = typeof raw.convId === 'string' ? raw.convId : '';
    const ts = typeof raw.ts === 'string' ? raw.ts : '';
    const epochMs =
      typeof raw.epochMs === 'number' && Number.isFinite(raw.epochMs) ? raw.epochMs : 0;
    return { convId, ts, epochMs };
  } catch {
    return null;
  }
}

export function readStopSignal(
  dataDir: string,
  conversationId?: string,
  activeViewed?: ActiveViewedSession,
): StopSignal {
  const validConvId =
    typeof conversationId === 'string' && CONV_ID_RE.test(conversationId.trim())
      ? conversationId.trim()
      : '';
  const convMarker = validConvId
    ? readStopMarker(join(dataDir, 'hooks', `${validConvId}.stop`))
    : null;
  const lastMarker = readStopMarker(join(dataDir, 'last_stop.json'));

  let conversationStopMs = convMarker?.epochMs ?? 0;
  let conversationStopTs = convMarker?.ts ?? '';
  if (
    lastMarker &&
    validConvId &&
    lastMarker.convId === validConvId &&
    lastMarker.epochMs > conversationStopMs
  ) {
    conversationStopMs = lastMarker.epochMs;
    conversationStopTs = lastMarker.ts;
  }

  return {
    conversationId: validConvId,
    conversationStopMs,
    conversationStopTs,
    lastStopConvId: lastMarker?.convId ?? '',
    lastStopMs: lastMarker?.epochMs ?? 0,
    lastStopTs: lastMarker?.ts ?? '',
    activeViewedConvId: activeViewed?.conversationId ?? '',
    activeViewedMs: activeViewed?.lastViewedMs ?? 0,
    activeViewedMtimeNs: activeViewed?.annotationMtimeNs ?? '0',
  };
}

export function recordStopSignal(dataDir: string, conversationId: string): StopSignal {
  if (!CONV_ID_RE.test(conversationId)) {
    return readStopSignal(dataDir, conversationId);
  }
  const hooksDir = join(dataDir, 'hooks');
  ensureDir(hooksDir);
  const prev = readStopSignal(dataDir, conversationId);
  const epochMs = Math.max(Date.now(), prev.conversationStopMs + 1, prev.lastStopMs + 1);
  const ts = new Date(epochMs).toISOString();
  const payload = JSON.stringify({
    convId: conversationId,
    ts,
    epochMs,
  });

  const convTmp = join(hooksDir, `${conversationId}.stop.${process.pid}.tmp`);
  writeFileSync(convTmp, payload, { encoding: 'utf8', mode: 0o600 });
  renameSync(convTmp, join(hooksDir, `${conversationId}.stop`));

  const lastTmp = join(dataDir, `last_stop.${process.pid}.tmp`);
  writeFileSync(lastTmp, payload, { encoding: 'utf8', mode: 0o600 });
  renameSync(lastTmp, join(dataDir, 'last_stop.json'));

  return {
    conversationId,
    conversationStopMs: epochMs,
    conversationStopTs: ts,
    lastStopConvId: conversationId,
    lastStopMs: epochMs,
    lastStopTs: ts,
    activeViewedConvId: '',
    activeViewedMs: 0,
    activeViewedMtimeNs: '0',
  };
}
