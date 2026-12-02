import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWorktreeInfo } from './git.js';
import {
  CONV_ID_RE,
  listHookSessionFiles,
  loadState,
  readHookEvents,
  readLsEnv,
  resolveAppDataDir,
} from './storage.js';
import {
  type ActiveViewedSession,
  type DiscoveredWorktree,
  getErrorMessage,
  isRecord,
  type SessionItem,
  toStringArray,
  type WorktreeInfo,
  type WorktreeSource,
} from './types.js';

const SOURCE_PRIORITY: Record<WorktreeSource, number> = {
  pinned: 0,
  created: 1,
  edited: 2,
  command: 3,
};

interface TranscriptRecord {
  kind: 'edited' | 'created' | 'command';
  paths: string[];
}

interface TranscriptCacheEntry {
  sig: string;
  records: TranscriptRecord[];
}

interface CommandTargets {
  created: string[];
  command: string[];
}

interface AnnotationMeta {
  title: string;
  archived: boolean;
  lastViewedMs: number;
  annotationMtimeNs: string;
  sideQuestionIds: string[];
}

interface ViewedCandidate {
  id: string;
  lastViewedMs: number;
  annotationMtimeNs: string;
  meta: AnnotationMeta;
}

interface ConversationSummaryRow {
  conversation_id: string;
  title: string;
  project_id: string;
  parent_conversation_id: string;
  status: string;
  last_modified_time: string;
}

interface ConversationSummaryDbResult {
  rows: ConversationSummaryRow[];
  childIds: Set<string>;
  extraRows: Map<string, ConversationSummaryRow>;
}

interface WorktreeObservation {
  rawPath: string;
  source: WorktreeSource;
  isPinned: boolean;
  requireLinkedWorktree?: boolean;
}

interface InternalSessionItem extends SessionItem {
  updatedMs: number;
}

export interface ViewedComparable {
  lastViewedMs?: number;
  annotationMtimeNs?: string;
  runState?: string;
}

interface AggregatedWorktreeEntry extends WorktreeInfo {
  sources: Set<WorktreeSource>;
  touchedFiles: Set<string>;
}

const transcriptCache = new Map<string, TranscriptCacheEntry>();

const IGNORED_GEMINI_SUBDIRS = [
  '/.gemini/config',
  '/.gemini/antigravity/brain',
  '/.gemini/antigravity/builtin',
  '/.gemini/antigravity/plugin_data',
  '/.gemini/antigravity/sidecar_data',
  '/.gemini/antigravity/bin',
  '/.gemini/antigravity/implicit',
  '/.gemini/antigravity/knowledge',
  '/.gemini/antigravity/code_tracker',
];

function isIgnoredGeminiPath(p: string): boolean {
  return IGNORED_GEMINI_SUBDIRS.some((sub) => p.includes(`${sub}/`) || p.endsWith(sub));
}

function isIgnoredSystemPath(p: string): boolean {
  return (
    p.startsWith('/dev/') ||
    p.startsWith('/System/') ||
    p.startsWith('/usr/') ||
    p.startsWith('/bin/') ||
    p.startsWith('/sbin/') ||
    p.startsWith('/etc/') ||
    p.startsWith('/var/run/') ||
    p.startsWith('/Applications/') ||
    p.startsWith('/Library/') ||
    isIgnoredGeminiPath(p)
  );
}

export function cleanCandidatePath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';
  s = s.replace(/^['"`]+|['"`]+$/g, '');
  s = s.replace(/[;,)}\]]+$/, '');
  if (s.startsWith('~/')) {
    s = join(homedir(), s.slice(2));
  }
  if (!s.startsWith('/')) return '';
  if (s.includes('\0') || s.length > 1024) return '';
  if (/[*?^|]/.test(s) || s.includes('[^')) return '';
  return s;
}

export function unwrapArgString(val: unknown): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // fall back to original string
    }
  }
  return val;
}

function resolveMaybeRelative(rawToken: string, baseDir: string): string {
  const tok = String(rawToken || '').trim().replace(/^['"`]+|['"`]+$/g, '');
  if (!tok) return '';
  if (tok.startsWith('~/')) {
    return join(homedir(), tok.slice(2));
  }
  if (tok.startsWith('/')) return tok;
  if (baseDir && baseDir.startsWith('/')) {
    return resolve(baseDir, tok);
  }
  return '';
}

const MUTATING_GIT_SUBCMDS = new Set([
  'init',
  'add',
  'commit',
  'merge',
  'rebase',
  'cherry-pick',
  'checkout',
  'switch',
  'reset',
  'revert',
  'stash',
  'apply',
  'am',
  'rm',
  'mv',
  'pull',
  'push',
  'restore',
  'clean',
  'tag',
  'submodule',
  'clone',
]);

const PKG_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const PKG_MUTATING_SUBCMDS = new Set([
  'install',
  'i',
  'add',
  'remove',
  'rm',
  'uninstall',
  'update',
  'up',
  'upgrade',
  'ci',
  'init',
  'create',
  'link',
  'unlink',
]);

function splitShellSegments(cmd: string): string[] {
  const segments: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      cur += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      cur += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      cur += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '\n' || ch === ';') {
        if (cur.trim()) segments.push(cur.trim());
        cur = '';
        continue;
      }
      if ((ch === '&' && cmd[i + 1] === '&') || (ch === '|' && cmd[i + 1] === '|')) {
        if (cur.trim()) segments.push(cur.trim());
        cur = '';
        i++;
        continue;
      }
      if (ch === '|') {
        if (cur.trim()) segments.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

function tokenizeShellSegment(seg: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let hasToken = false;

  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      hasToken = true;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      hasToken = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      hasToken = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      hasToken = true;
      continue;
    }
    if (!inSingle && !inDouble && /\s/.test(ch)) {
      if (hasToken) {
        tokens.push(cur);
        cur = '';
        hasToken = false;
      }
      continue;
    }
    cur += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(cur);
  return tokens;
}

function stripSegmentWrappers(tokens: readonly string[]): string[] {
  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok === '(' || tok === '{') {
      idx++;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      idx++;
      continue;
    }
    if (tok === 'env' || tok === 'time' || tok === 'command' || tok === 'nohup') {
      idx++;
      continue;
    }
    break;
  }
  const sliced = tokens.slice(idx).map((t, i, arr) => {
    let v = t;
    if (i === 0) v = v.replace(/^[({]+/, '');
    if (i === arr.length - 1) v = v.replace(/[)}]+$/, '');
    return v;
  });
  return sliced.filter(Boolean);
}

export function extractActionableCommandTargets(cmd: string, baseCwd = ''): CommandTargets {
  const created = new Set<string>();
  const command = new Set<string>();
  if (typeof cmd !== 'string' || !cmd.trim()) {
    return { created: [], command: [] };
  }

  let effectiveBase = cleanCandidatePath(baseCwd);
  const segments = splitShellSegments(cmd);

  for (const rawSeg of segments) {
    const tokens = stripSegmentWrappers(tokenizeShellSegment(rawSeg));
    if (tokens.length === 0) continue;

    const head = basename(tokens[0]);

    if (head === 'cd' || head === 'pushd') {
      const arg = tokens[1];
      if (arg && arg !== '-') {
        const nextDir = resolveMaybeRelative(arg, effectiveBase);
        if (nextDir) effectiveBase = nextDir;
      }
      continue;
    }

    if (head === 'git') {
      let repoBase = effectiveBase;
      let i = 1;
      while (i < tokens.length) {
        const tok = tokens[i];
        if (tok === '-C' && i + 1 < tokens.length) {
          const resolved = resolveMaybeRelative(tokens[i + 1], effectiveBase);
          if (resolved) repoBase = resolved;
          i += 2;
          continue;
        }
        if (tok.startsWith('-C') && tok.length > 2) {
          const resolved = resolveMaybeRelative(tok.slice(2), effectiveBase);
          if (resolved) repoBase = resolved;
          i++;
          continue;
        }
        if (
          (tok === '-c' || tok === '--git-dir' || tok === '--work-tree') &&
          i + 1 < tokens.length
        ) {
          if (tok === '--work-tree') {
            const resolved = resolveMaybeRelative(tokens[i + 1], effectiveBase);
            if (resolved) repoBase = resolved;
          }
          i += 2;
          continue;
        }
        if (tok.startsWith('--work-tree=')) {
          const resolved = resolveMaybeRelative(tok.slice('--work-tree='.length), effectiveBase);
          if (resolved) repoBase = resolved;
          i++;
          continue;
        }
        if (tok.startsWith('-')) {
          i++;
          continue;
        }
        break;
      }

      const subcmd = (tokens[i] || '').toLowerCase();
      if (!subcmd) continue;

      if (subcmd === 'worktree') {
        let j = i + 1;
        while (j < tokens.length && tokens[j].startsWith('-')) j++;
        if (tokens[j] === 'add') {
          for (let k = j + 1; k < tokens.length; k++) {
            const arg = tokens[k];
            if (arg === '-b' || arg === '-B' || arg === '--orphan' || arg === '--reason') {
              k++;
              continue;
            }
            if (arg.startsWith('-')) continue;
            const wtTarget = resolveMaybeRelative(arg, repoBase || effectiveBase);
            if (wtTarget) created.add(wtTarget);
            break;
          }
        }
        continue;
      }

      if (!MUTATING_GIT_SUBCMDS.has(subcmd)) {
        continue;
      }

      const rest = tokens.slice(i + 1).filter((t) => !t.startsWith('-'));
      if (subcmd === 'stash' && (rest[0] === 'list' || rest[0] === 'show')) {
        continue;
      }
      if (subcmd === 'tag' && tokens.slice(i + 1).some((t) => t === '-l' || t === '--list')) {
        continue;
      }
      if (subcmd === 'submodule' && rest[0] === 'status') {
        continue;
      }

      if (subcmd === 'clone') {
        const destArg = rest[1];
        if (destArg) {
          const resolved = resolveMaybeRelative(destArg, effectiveBase);
          if (resolved) command.add(resolved);
        } else if (rest[0] && effectiveBase) {
          const slug = rest[0].split('/').pop()?.replace(/\.git$/, '') || '';
          if (slug) command.add(resolve(effectiveBase, slug));
        }
        continue;
      }

      if (subcmd === 'init' && rest[0]) {
        const resolved = resolveMaybeRelative(rest[0], repoBase || effectiveBase);
        if (resolved) {
          command.add(resolved);
          continue;
        }
      }

      if (repoBase) command.add(repoBase);
      continue;
    }

    if (PKG_MANAGERS.has(head)) {
      let pkgTarget = effectiveBase;
      const pos: string[] = [];
      for (let i = 1; i < tokens.length; i++) {
        const tok = tokens[i];
        if ((tok === '--prefix' || tok === '-C' || tok === '--cwd') && i + 1 < tokens.length) {
          const resolved = resolveMaybeRelative(tokens[i + 1], effectiveBase);
          if (resolved) pkgTarget = resolved;
          i++;
          continue;
        }
        if (tok.startsWith('--prefix=')) {
          const resolved = resolveMaybeRelative(tok.slice('--prefix='.length), effectiveBase);
          if (resolved) pkgTarget = resolved;
          continue;
        }
        if (tok.startsWith('-')) continue;
        pos.push(tok);
      }
      if (PKG_MUTATING_SUBCMDS.has((pos[0] || '').toLowerCase()) && pkgTarget) {
        command.add(pkgTarget);
      }
      continue;
    }

    if (head === 'npx' && tokens.slice(1).some((t) => t.startsWith('create-'))) {
      if (effectiveBase) command.add(effectiveBase);
      continue;
    }

    if ((head === 'pip' || head === 'pip3') && tokens.slice(1).includes('install')) {
      if (effectiveBase) command.add(effectiveBase);
      continue;
    }

    if (head === 'cargo' && ['add', 'init', 'new'].includes(tokens[1] || '')) {
      const targetArg = tokens.slice(2).find((t) => !t.startsWith('-'));
      const resolved =
        targetArg && (tokens[1] === 'init' || tokens[1] === 'new')
          ? resolveMaybeRelative(targetArg, effectiveBase)
          : effectiveBase;
      if (resolved) command.add(resolved);
      continue;
    }

    if (
      head === 'swift' &&
      tokens[1] === 'package' &&
      ['init', 'update', 'resolve'].includes(tokens[2] || '')
    ) {
      if (effectiveBase) command.add(effectiveBase);
      continue;
    }

    if (head === 'pod' && ['install', 'update'].includes(tokens[1] || '')) {
      if (effectiveBase) command.add(effectiveBase);
      continue;
    }

    if (
      head === 'touch' ||
      head === 'mkdir' ||
      head === 'cp' ||
      head === 'mv' ||
      head === 'rm' ||
      head === 'tee' ||
      (head === 'sed' && tokens.slice(1).some((t) => t === '-i' || t.startsWith('-i')))
    ) {
      if (effectiveBase) {
        command.add(effectiveBase);
      } else {
        const pos = tokens.slice(1).filter((t) => !t.startsWith('-'));
        const explicitTargets =
          head === 'cp' || head === 'mv' || head === 'sed' ? pos.slice(-1) : pos;
        for (const p of explicitTargets) {
          const resolved = resolveMaybeRelative(p, '');
          if (resolved) command.add(resolved);
        }
      }
    }
  }

  return {
    created: Array.from(created),
    command: Array.from(command),
  };
}

function classifyTool(toolName: string): 'edited' | 'command' | 'other' {
  const n = String(toolName || '').toLowerCase();
  if (
    n === 'edit_file' ||
    n === 'write_file' ||
    n === 'replace_file_content' ||
    n === 'multi_replace_file_content' ||
    n === 'write_to_file' ||
    n.includes('edit') ||
    n.includes('write')
  ) {
    return 'edited';
  }
  if (n === 'run_command' || n.includes('command') || n.includes('bash') || n.includes('shell')) {
    return 'command';
  }
  return 'other';
}

function findNearestExistingDir(candidatePath: string): string | null {
  let curr = candidatePath;
  for (let i = 0; i < 4; i++) {
    if (existsSync(curr)) {
      try {
        const st = statSync(curr);
        return st.isDirectory() ? curr : dirname(curr);
      } catch {
        return null;
      }
    }
    const parent = dirname(curr);
    if (!parent || parent === curr) break;
    if (basename(parent) === 'worktrees') return null;
    curr = parent;
  }
  return null;
}

function extractTitleFromTranscript(transcriptPath: string): string {
  if (!existsSync(transcriptPath)) return '';
  let fd: number | undefined;
  try {
    fd = openSync(transcriptPath, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const bytes = readSync(fd, buf, 0, buf.length, 0);
    const chunk = buf.subarray(0, bytes).toString('utf8');
    for (const line of chunk.split('\n')) {
      if (!line.trim()) continue;
      try {
        const row: unknown = JSON.parse(line);
        if (isRecord(row) && row.type === 'USER_INPUT' && typeof row.content === 'string') {
          let text = row.content
            .replace(/<\/?USER_REQUEST>/g, ' ')
            .replace(/<\/?ADDITIONAL_METADATA>[\s\S]*/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          if (text.length > 72) text = `${text.slice(0, 69)}...`;
          if (text) return text;
        }
      } catch {
        // ignore partial final line
      }
    }
  } catch {
    // ignore read error
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
  return '';
}

function parseTranscriptEntries(transcriptPath: string, forceRescan = false): TranscriptRecord[] {
  if (!existsSync(transcriptPath)) return [];
  let st;
  try {
    st = statSync(transcriptPath);
  } catch {
    return [];
  }
  const cacheKey = `${transcriptPath}`;
  const sig = `${st.size}:${st.mtimeMs}`;
  if (!forceRescan) {
    const cached = transcriptCache.get(cacheKey);
    if (cached && cached.sig === sig) {
      return cached.records;
    }
  }

  const records: TranscriptRecord[] = [];
  const editKeys = [
    'Path',
    'path',
    'TargetFile',
    'targetFile',
    'AbsolutePath',
    'absolutePath',
  ];

  const filterSafe = (candidates: readonly string[]): string[] => {
    const out = new Set<string>();
    for (const rawPath of candidates) {
      const unwrapped = unwrapArgString(rawPath);
      const cleaned = cleanCandidatePath(unwrapped);
      if (cleaned && !isIgnoredSystemPath(cleaned)) {
        out.add(cleaned);
      }
    }
    return Array.from(out);
  };

  try {
    const raw = readFileSync(transcriptPath, 'utf8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let step: unknown;
      try {
        step = JSON.parse(trimmed);
      } catch {
        continue;
      }

      if (isRecord(step) && step.type === 'PLANNER_RESPONSE' && Array.isArray(step.tool_calls)) {
        for (const tc of step.tool_calls) {
          if (!isRecord(tc)) continue;
          const tcName = typeof tc.name === 'string' ? tc.name : '';
          const kind = classifyTool(tcName);
          if (kind === 'other') continue;
          const args = isRecord(tc.args) ? tc.args : {};

          if (kind === 'edited') {
            const rawEdited: string[] = [];
            for (const k of editKeys) {
              const val = args[k];
              if (typeof val === 'string') {
                rawEdited.push(val);
              }
            }
            const safeEdited = filterSafe(rawEdited);
            if (safeEdited.length > 0) {
              records.push({ kind: 'edited', paths: safeEdited });
            }
          } else if (kind === 'command') {
            const rawCmd = args.CommandLine ?? args.commandLine ?? args.command ?? '';
            const rawCwd = args.Cwd ?? args.cwd ?? '';
            const baseCwd =
              typeof rawCwd === 'string' && rawCwd
                ? cleanCandidatePath(unwrapArgString(rawCwd))
                : '';
            if (typeof rawCmd === 'string' && rawCmd) {
              const cmd = unwrapArgString(rawCmd);
              const { created, command } = extractActionableCommandTargets(cmd, baseCwd);
              const safeCreated = filterSafe(created);
              const safeCommand = filterSafe(command);
              if (safeCreated.length > 0) {
                records.push({ kind: 'created', paths: safeCreated });
              }
              if (safeCommand.length > 0) {
                records.push({ kind: 'command', paths: safeCommand });
              }
            }
          }
        }
      }
    }
  } catch (err: unknown) {
    console.error('[worktree-review] Failed to parse transcript:', getErrorMessage(err));
  }

  if (transcriptCache.size > 50) {
    const firstKey = transcriptCache.keys().next().value;
    if (firstKey) transcriptCache.delete(firstKey);
  }
  transcriptCache.set(cacheKey, { sig, records });
  return records;
}

function resolveConfigDir(): string {
  if (process.env.ANTIGRAVITY_CONFIG_DIR && process.env.ANTIGRAVITY_CONFIG_DIR.trim()) {
    return process.env.ANTIGRAVITY_CONFIG_DIR.trim();
  }
  return join(homedir(), '.gemini', 'config');
}

function loadProjectNames(): Map<string, string> {
  const map = new Map<string, string>();
  const projectsDir = join(resolveConfigDir(), 'projects');
  if (!existsSync(projectsDir)) return map;
  try {
    for (const name of readdirSync(projectsDir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const raw: unknown = JSON.parse(readFileSync(join(projectsDir, name), 'utf8'));
        if (
          isRecord(raw) &&
          typeof raw.id === 'string' &&
          raw.id &&
          typeof raw.name === 'string' &&
          raw.name
        ) {
          map.set(raw.id, raw.name);
        }
      } catch {
        // skip malformed project json
      }
    }
  } catch {
    // ignore readdir failure
  }
  return map;
}

export function compareAnnotationMtimeNs(
  aNs: string | undefined,
  bNs: string | undefined,
): number {
  const a =
    typeof aNs === 'string' && /^\d+$/.test(aNs) ? aNs.replace(/^0+/, '') || '0' : '0';
  const b =
    typeof bNs === 'string' && /^\d+$/.test(bNs) ? bNs.replace(/^0+/, '') || '0' : '0';
  if (a.length !== b.length) return a.length > b.length ? 1 : -1;
  if (a === b) return 0;
  return a > b ? 1 : -1;
}

export function isMoreRecentlyViewed(
  candidate: ViewedComparable | null | undefined,
  currentBest: ViewedComparable | null | undefined,
): boolean {
  const cViewed = Number(candidate?.lastViewedMs || 0);
  if (cViewed <= 0) return false;
  if (!currentBest) return true;
  const bViewed = Number(currentBest?.lastViewedMs || 0);
  if (cViewed !== bViewed) return cViewed > bViewed;
  const mtimeCmp = compareAnnotationMtimeNs(
    candidate?.annotationMtimeNs,
    currentBest?.annotationMtimeNs,
  );
  if (mtimeCmp !== 0) return mtimeCmp > 0;
  return (
    candidate?.runState === 'RUN_STATE_RUNNING' &&
    currentBest?.runState !== 'RUN_STATE_RUNNING'
  );
}

function readAnnotationMeta(appDataDir: string, conversationId: string): AnnotationMeta {
  const result: AnnotationMeta = {
    title: '',
    archived: false,
    lastViewedMs: 0,
    annotationMtimeNs: '0',
    sideQuestionIds: [],
  };
  if (!CONV_ID_RE.test(conversationId)) return result;
  const pbtxtPath = join(appDataDir, 'annotations', `${conversationId}.pbtxt`);
  if (!existsSync(pbtxtPath)) return result;
  try {
    try {
      const stNs = statSync(pbtxtPath, { bigint: true });
      result.annotationMtimeNs = stNs.mtimeNs.toString();
    } catch {
      const stMs = statSync(pbtxtPath);
      result.annotationMtimeNs = String(Math.round(stMs.mtimeMs * 1e6));
    }
    const raw = readFileSync(pbtxtPath, 'utf8');
    const titleMatch = /(?:^|\s)title:\s*"((?:[^"\\]|\\.)*)"/.exec(raw);
    if (titleMatch) {
      try {
        const parsedTitle: unknown = JSON.parse(`"${titleMatch[1]}"`);
        if (typeof parsedTitle === 'string') {
          result.title = parsedTitle;
        }
      } catch {
        result.title = titleMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
    }
    if (/(?:^|\s)archived:\s*true\b/.test(raw)) {
      result.archived = true;
    }
    const viewMatch =
      /last_user_view_time:\s*\{[^}]*?seconds:\s*(\d+)(?:[^}]*?nanos:\s*(\d+))?/.exec(raw);
    if (viewMatch) {
      const sec = Number(viewMatch[1]) || 0;
      const ns = Number(viewMatch[2]) || 0;
      result.lastViewedMs = sec * 1000 + ns / 1e6;
    }
    for (const m of raw.matchAll(/side_question_cascade_ids:\s*"([^"]+)"/g)) {
      if (m[1]) result.sideQuestionIds.push(m[1]);
    }
  } catch {
    // ignore unreadable annotation file
  }
  return result;
}

function scanRecentAnnotations(appDataDir: string, maxFiles = 80): {
  annotationCache: Map<string, AnnotationMeta>;
  sideQuestionIds: Set<string>;
  viewedCandidates: ViewedCandidate[];
} {
  const annotationCache = new Map<string, AnnotationMeta>();
  const sideQuestionIds = new Set<string>();
  const viewedCandidates: ViewedCandidate[] = [];
  const annDir = join(appDataDir, 'annotations');
  if (!existsSync(annDir)) {
    return { annotationCache, sideQuestionIds, viewedCandidates };
  }

  try {
    const files: { id: string; mtimeMs: number }[] = [];
    for (const name of readdirSync(annDir)) {
      if (!name.endsWith('.pbtxt')) continue;
      const id = name.slice(0, -'.pbtxt'.length);
      if (!CONV_ID_RE.test(id)) continue;
      try {
        const st = statSync(join(annDir, name));
        files.push({ id, mtimeMs: st.mtimeMs });
      } catch {
        // ignore stat errors
      }
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const f of files.slice(0, maxFiles)) {
      const meta = readAnnotationMeta(appDataDir, f.id);
      annotationCache.set(f.id, meta);
      for (const sqId of meta.sideQuestionIds) {
        sideQuestionIds.add(sqId);
      }
      if (!meta.archived && meta.lastViewedMs > 0) {
        viewedCandidates.push({
          id: f.id,
          lastViewedMs: meta.lastViewedMs,
          annotationMtimeNs: meta.annotationMtimeNs,
          meta,
        });
      }
    }
    viewedCandidates.sort((a, b) => {
      if (b.lastViewedMs !== a.lastViewedMs) return b.lastViewedMs - a.lastViewedMs;
      return compareAnnotationMtimeNs(b.annotationMtimeNs, a.annotationMtimeNs);
    });
  } catch {
    // ignore readdir failure
  }

  return { annotationCache, sideQuestionIds, viewedCandidates };
}

export function getMostRecentlyViewedSession(dataDir: string): ActiveViewedSession {
  const appDataDir = resolveAppDataDir(dataDir);
  const { sideQuestionIds, viewedCandidates } = scanRecentAnnotations(appDataDir, 24);
  const top = viewedCandidates.find((v) => !sideQuestionIds.has(v.id));
  if (!top) {
    return {
      conversationId: '',
      lastViewedMs: 0,
      annotationMtimeNs: '0',
    };
  }
  return {
    conversationId: top.id,
    lastViewedMs: top.lastViewedMs,
    annotationMtimeNs: top.annotationMtimeNs,
  };
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parseConversationSummaryRow(raw: unknown): ConversationSummaryRow | null {
  if (!isRecord(raw)) return null;
  const conversation_id = asString(raw.conversation_id);
  if (!conversation_id) return null;
  return {
    conversation_id,
    title: asString(raw.title),
    project_id: asString(raw.project_id),
    parent_conversation_id: asString(raw.parent_conversation_id),
    status: asString(raw.status),
    last_modified_time: asString(raw.last_modified_time),
  };
}

async function readConversationSummariesDb(
  appDataDir: string,
  limit = 60,
  extraIds: readonly string[] = [],
): Promise<ConversationSummaryDbResult> {
  const dbPath = join(appDataDir, 'conversation_summaries.db');
  if (!existsSync(dbPath)) return { rows: [], childIds: new Set(), extraRows: new Map() };
  let db: InstanceType<typeof import('node:sqlite').DatabaseSync> | undefined;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 500;');
    } catch {
      // ignore if unsupported in readOnly mode
    }
    const rawRows = db
      .prepare(
        `SELECT conversation_id, title, project_id, status, last_modified_time
         FROM conversation_summaries
         WHERE parent_conversation_id = ''
         ORDER BY last_modified_time DESC
         LIMIT ?`,
      )
      .all(Math.max(limit * 3, 120));

    const rows: ConversationSummaryRow[] = [];
    for (const r of rawRows) {
      const parsed = parseConversationSummaryRow(r);
      if (parsed) rows.push(parsed);
    }

    const rawChildRows = db
      .prepare(
        `SELECT conversation_id
         FROM conversation_summaries
         WHERE parent_conversation_id != ''`,
      )
      .all();

    const childIds = new Set<string>();
    for (const r of rawChildRows) {
      if (isRecord(r) && typeof r.conversation_id === 'string' && r.conversation_id) {
        childIds.add(r.conversation_id);
      }
    }

    const extraRows = new Map<string, ConversationSummaryRow>();
    const stmtById = db.prepare(
      `SELECT conversation_id, title, project_id, parent_conversation_id, status, last_modified_time
       FROM conversation_summaries
       WHERE conversation_id = ?`,
    );
    for (const id of extraIds) {
      if (!id || !CONV_ID_RE.test(id)) continue;
      const rawRow = stmtById.get(id);
      const parsed = parseConversationSummaryRow(rawRow);
      if (parsed) extraRows.set(id, parsed);
    }

    return { rows, childIds, extraRows };
  } catch (err: unknown) {
    console.error('[worktree-review] Failed to read conversation_summaries.db:', getErrorMessage(err));
    return { rows: [], childIds: new Set(), extraRows: new Map() };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

function parseTimestampMs(raw: string): number {
  if (!raw || typeof raw !== 'string') return 0;
  const iso = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

async function fetchLsConversations(
  dataDir: string,
  limit = 60,
): Promise<Record<string, unknown>[]> {
  const lsEnv = readLsEnv(dataDir);
  if (!lsEnv) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(
      `http://${lsEnv.address}/product.v1.ConversationService/ListConversations`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': lsEnv.csrfToken,
        },
        body: JSON.stringify({ pageSize: limit, includeArchived: false }),
        signal: controller.signal,
      },
    );
    if (!res.ok) return [];
    const json: unknown = await res.json();
    if (!isRecord(json) || !Array.isArray(json.conversations)) return [];
    const out: Record<string, unknown>[] = [];
    for (const item of json.conversations) {
      if (isRecord(item)) out.push(item);
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function getNestedString(obj: Record<string, unknown>, key1: string, key2: string): string {
  const nested = obj[key1];
  if (!isRecord(nested)) return '';
  const val = nested[key2];
  return typeof val === 'string' ? val : '';
}

export async function listSessions(dataDir: string, limit = 60): Promise<SessionItem[]> {
  const state = loadState(dataDir);
  const appDataDir = resolveAppDataDir(dataDir);
  const brainDir = join(appDataDir, 'brain');
  const projectNames = loadProjectNames();

  const resolveProjectName = (projectId: string): string => {
    if (!projectId || projectId === 'outside-of-project') return 'No Project';
    return projectNames.get(projectId) || 'No Project';
  };

  const { annotationCache, sideQuestionIds, viewedCandidates } = scanRecentAnnotations(appDataDir);
  const topViewedIds = viewedCandidates.slice(0, 10).map((v) => v.id);

  const [lsConversations, dbResult, hookFiles] = await Promise.all([
    fetchLsConversations(dataDir, limit),
    readConversationSummariesDb(appDataDir, limit, topViewedIds),
    Promise.resolve(listHookSessionFiles(dataDir)),
  ]);

  const { rows: dbRows, childIds, extraRows } = dbResult;
  const getAnnotation = (id: string): AnnotationMeta => {
    const existing = annotationCache.get(id);
    if (existing) return existing;
    const meta = readAnnotationMeta(appDataDir, id);
    annotationCache.set(id, meta);
    for (const sqId of meta.sideQuestionIds) {
      sideQuestionIds.add(sqId);
    }
    return meta;
  };

  const byId = new Map<string, InternalSessionItem>();

  for (const c of lsConversations) {
    const id = typeof c.id === 'string' ? c.id : '';
    if (!id || !CONV_ID_RE.test(id)) continue;
    const ann = getAnnotation(id);
    const title =
      ann.title ||
      getNestedString(c, 'annotations', 'title') ||
      getNestedString(c, 'state', 'summary') ||
      id;
    const projectId = getNestedString(c, 'metadata', 'projectId');
    const updatedAt =
      getNestedString(c, 'state', 'updateTime') || getNestedString(c, 'metadata', 'createTime');
    const updatedMs = updatedAt ? Date.parse(updatedAt) || 0 : 0;
    byId.set(id, {
      id,
      title,
      projectId,
      projectName: resolveProjectName(projectId),
      runState: getNestedString(c, 'state', 'runState'),
      updatedAt: updatedAt || (updatedMs ? new Date(updatedMs).toISOString() : ''),
      updatedMs,
      lastViewedMs: ann.lastViewedMs || 0,
      lastViewedAt: ann.lastViewedMs ? new Date(ann.lastViewedMs).toISOString() : '',
      annotationMtimeNs: ann.annotationMtimeNs || '0',
      hasHookEvents: false,
      hasTranscript: false,
      pinnedCount: Array.isArray(state.pinnedWorktrees[id]) ? state.pinnedWorktrees[id].length : 0,
    });
  }

  const combinedDbRows: ConversationSummaryRow[] = [...dbRows];
  const seenDbIds = new Set(dbRows.map((r) => r.conversation_id));
  for (const [id, row] of extraRows.entries()) {
    if (!seenDbIds.has(id) && !row.parent_conversation_id) {
      combinedDbRows.push(row);
    }
  }

  for (const row of combinedDbRows) {
    const id = row.conversation_id;
    if (!id || !CONV_ID_RE.test(id)) continue;
    const ann = getAnnotation(id);
    const pinnedCount = Array.isArray(state.pinnedWorktrees[id])
      ? state.pinnedWorktrees[id].length
      : 0;
    if (ann.archived && pinnedCount === 0) continue;

    const projectId = row.project_id;
    const dbTitle = row.title.trim();
    const title = ann.title || dbTitle;
    const runState =
      row.status === 'CASCADE_RUN_STATUS_RUNNING' ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE';
    const updatedMs = parseTimestampMs(row.last_modified_time);
    const updatedAt = updatedMs ? new Date(updatedMs).toISOString() : '';

    const existing = byId.get(id);
    if (existing) {
      if (!existing.projectId && projectId) {
        existing.projectId = projectId;
        existing.projectName = resolveProjectName(projectId);
      }
      if ((!existing.title || existing.title === id) && title) {
        existing.title = title;
      }
      if (!existing.runState) existing.runState = runState;
      if (updatedMs > existing.updatedMs) {
        existing.updatedMs = updatedMs;
        existing.updatedAt = updatedAt;
      }
    } else {
      const transcriptPath = join(brainDir, id, '.system_generated', 'logs', 'transcript.jsonl');
      byId.set(id, {
        id,
        title: title || extractTitleFromTranscript(transcriptPath) || `Session ${id.slice(0, 8)}`,
        projectId,
        projectName: resolveProjectName(projectId),
        runState,
        updatedAt,
        updatedMs,
        lastViewedMs: ann.lastViewedMs || 0,
        lastViewedAt: ann.lastViewedMs ? new Date(ann.lastViewedMs).toISOString() : '',
        annotationMtimeNs: ann.annotationMtimeNs || '0',
        hasHookEvents: false,
        hasTranscript: existsSync(transcriptPath),
        pinnedCount,
      });
    }
  }

  for (const hf of hookFiles) {
    if (childIds.has(hf.id)) continue;
    const ann = getAnnotation(hf.id);
    const existing = byId.get(hf.id);
    if (existing) {
      existing.hasHookEvents = true;
      if (hf.mtimeMs > existing.updatedMs) {
        existing.updatedMs = hf.mtimeMs;
        existing.updatedAt = new Date(hf.mtimeMs).toISOString();
      }
    } else {
      const pinnedCount = Array.isArray(state.pinnedWorktrees[hf.id])
        ? state.pinnedWorktrees[hf.id].length
        : 0;
      if (ann.archived && pinnedCount === 0) continue;
      const transcriptPath = join(brainDir, hf.id, '.system_generated', 'logs', 'transcript.jsonl');
      const title =
        ann.title || extractTitleFromTranscript(transcriptPath) || `Session ${hf.id.slice(0, 8)}`;
      byId.set(hf.id, {
        id: hf.id,
        title,
        projectId: '',
        projectName: 'No Project',
        runState: '',
        updatedAt: new Date(hf.mtimeMs).toISOString(),
        updatedMs: hf.mtimeMs,
        lastViewedMs: ann.lastViewedMs || 0,
        lastViewedAt: ann.lastViewedMs ? new Date(ann.lastViewedMs).toISOString() : '',
        annotationMtimeNs: ann.annotationMtimeNs || '0',
        hasHookEvents: true,
        hasTranscript: existsSync(transcriptPath),
        pinnedCount,
      });
    }
  }

  if (existsSync(brainDir)) {
    try {
      for (const entry of readdirSync(brainDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const id = entry.name;
        if (!CONV_ID_RE.test(id) || childIds.has(id)) continue;
        const transcriptPath = join(brainDir, id, '.system_generated', 'logs', 'transcript.jsonl');
        if (!existsSync(transcriptPath)) continue;
        let st;
        try {
          st = statSync(transcriptPath);
        } catch {
          continue;
        }
        const ann = getAnnotation(id);
        const existing = byId.get(id);
        if (existing) {
          existing.hasTranscript = true;
          if (!existing.title || existing.title === id) {
            existing.title =
              ann.title || extractTitleFromTranscript(transcriptPath) || existing.title;
          }
          if (st.mtimeMs > existing.updatedMs) {
            existing.updatedMs = st.mtimeMs;
            existing.updatedAt = new Date(st.mtimeMs).toISOString();
          }
        } else {
          const pinnedCount = Array.isArray(state.pinnedWorktrees[id])
            ? state.pinnedWorktrees[id].length
            : 0;
          if (ann.archived && pinnedCount === 0) continue;
          const title =
            ann.title || extractTitleFromTranscript(transcriptPath) || `Session ${id.slice(0, 8)}`;
          byId.set(id, {
            id,
            title,
            projectId: '',
            projectName: 'No Project',
            runState: '',
            updatedAt: new Date(st.mtimeMs).toISOString(),
            updatedMs: st.mtimeMs,
            lastViewedMs: ann.lastViewedMs || 0,
            lastViewedAt: ann.lastViewedMs ? new Date(ann.lastViewedMs).toISOString() : '',
            annotationMtimeNs: ann.annotationMtimeNs || '0',
            hasHookEvents: false,
            hasTranscript: true,
            pinnedCount,
          });
        }
      }
    } catch {
      // ignore readdir failures
    }
  }

  // Also surface sessions that only have pinned worktrees
  for (const [id, paths] of Object.entries(state.pinnedWorktrees)) {
    if (!CONV_ID_RE.test(id) || !Array.isArray(paths) || paths.length === 0) continue;
    if (!byId.has(id)) {
      const ann = getAnnotation(id);
      byId.set(id, {
        id,
        title: ann.title || `Session ${id.slice(0, 8)}`,
        projectId: '',
        projectName: 'No Project',
        runState: '',
        updatedAt: '',
        updatedMs: 0,
        lastViewedMs: ann.lastViewedMs || 0,
        lastViewedAt: ann.lastViewedMs ? new Date(ann.lastViewedMs).toISOString() : '',
        annotationMtimeNs: ann.annotationMtimeNs || '0',
        hasHookEvents: false,
        hasTranscript: false,
        pinnedCount: paths.length,
      });
    }
  }

  // Exclude /btw side-questions unless explicitly pinned
  const sessions = Array.from(byId.values()).filter(
    (s) => !sideQuestionIds.has(s.id) || s.pinnedCount > 0,
  );
  sessions.sort((a, b) => {
    const aRunning = a.runState === 'RUN_STATE_RUNNING' ? 1 : 0;
    const bRunning = b.runState === 'RUN_STATE_RUNNING' ? 1 : 0;
    if (aRunning !== bRunning) return bRunning - aRunning;
    return b.updatedMs - a.updatedMs;
  });

  const sliced = sessions.slice(0, limit);
  // Guarantee the most recently viewed session is always included in the slice
  let mostViewed: InternalSessionItem | null = null;
  for (const s of sessions) {
    if (isMoreRecentlyViewed(s, mostViewed)) {
      mostViewed = s;
    }
  }
  if (mostViewed && !sliced.some((s) => s.id === mostViewed.id)) {
    sliced.pop();
    sliced.unshift(mostViewed);
  }

  return sliced.map(({ updatedMs: _updatedMs, ...rest }) => rest);
}

function uriToFsPath(rawUri: unknown): string {
  if (typeof rawUri !== 'string' || !rawUri.trim()) return '';
  const trimmed = rawUri.trim();
  if (trimmed.startsWith('file://')) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      return '';
    }
  }
  return trimmed.startsWith('/') ? trimmed : '';
}

async function readSessionWorkspaceUris(
  appDataDir: string,
  conversationId: string,
): Promise<string[]> {
  if (!conversationId || !CONV_ID_RE.test(conversationId)) return [];
  const dbPath = join(appDataDir, 'conversation_summaries.db');
  if (!existsSync(dbPath)) return [];
  let db: InstanceType<typeof import('node:sqlite').DatabaseSync> | undefined;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 500;');
    } catch {
      // ignore if unsupported in readOnly mode
    }
    const row = db
      .prepare('SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?')
      .get(conversationId);
    if (!isRecord(row) || typeof row.workspace_uris !== 'string' || !row.workspace_uris.trim()) {
      return [];
    }
    const parsed: unknown = JSON.parse(row.workspace_uris);
    if (!Array.isArray(parsed)) return [];
    return toStringArray(parsed).map(uriToFsPath).filter(Boolean);
  } catch {
    return [];
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

export async function discoverWorktreesForSession(
  dataDir: string,
  conversationId: string,
  forceRescan = false,
): Promise<DiscoveredWorktree[]> {
  if (!conversationId || !CONV_ID_RE.test(conversationId)) {
    return [];
  }

  const state = loadState(dataDir);
  const pinnedList = Array.isArray(state.pinnedWorktrees[conversationId])
    ? state.pinnedWorktrees[conversationId]
    : [];
  const ignoredSet = new Set(
    Array.isArray(state.ignoredWorktrees[conversationId])
      ? state.ignoredWorktrees[conversationId]
      : [],
  );

  // Collect candidate observations: { rawPath, source, isPinned, requireLinkedWorktree? }
  const observations: WorktreeObservation[] = [];
  for (const p of pinnedList) {
    observations.push({ rawPath: p, source: 'pinned', isPinned: true });
  }

  const appDataDir = resolveAppDataDir(dataDir);
  const nativeWorkspacePaths = await readSessionWorkspaceUris(appDataDir, conversationId);
  for (const p of nativeWorkspacePaths) {
    observations.push({
      rawPath: p,
      source: 'created',
      isPinned: false,
      requireLinkedWorktree: true,
    });
  }

  let customTranscriptPath = '';
  const hookEvents = readHookEvents(dataDir, conversationId);
  for (const ev of hookEvents) {
    if (!customTranscriptPath && typeof ev.transcriptPath === 'string' && ev.transcriptPath) {
      customTranscriptPath = ev.transcriptPath;
    }
    const kind = ev.kind;
    const isV2 = Number(ev.schemaVersion) >= 2;

    if (kind === 'edited' && Array.isArray(ev.paths)) {
      for (const p of ev.paths) {
        observations.push({ rawPath: p, source: 'edited', isPinned: false });
      }
    } else if (kind === 'created' && Array.isArray(ev.paths)) {
      for (const p of ev.paths) {
        observations.push({
          rawPath: p,
          source: 'created',
          isPinned: false,
          requireLinkedWorktree: true,
        });
      }
    } else if (kind === 'command' && isV2) {
      if (Array.isArray(ev.createdPaths)) {
        for (const p of ev.createdPaths) {
          observations.push({ rawPath: p, source: 'created', isPinned: false });
        }
      }
      if (Array.isArray(ev.paths)) {
        for (const p of ev.paths) {
          observations.push({ rawPath: p, source: 'command', isPinned: false });
        }
      }
    }

    if (ev.event === 'SessionStart' && Array.isArray(ev.workspacePaths)) {
      for (const p of ev.workspacePaths) {
        observations.push({
          rawPath: p,
          source: 'created',
          isPinned: false,
          requireLinkedWorktree: true,
        });
      }
    }
  }

  const defaultTranscriptPath = join(
    appDataDir,
    'brain',
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl',
  );
  const transcriptPath =
    customTranscriptPath && existsSync(customTranscriptPath)
      ? customTranscriptPath
      : defaultTranscriptPath;

  const transcriptRecords = parseTranscriptEntries(transcriptPath, forceRescan);
  for (const rec of transcriptRecords) {
    for (const p of rec.paths) {
      observations.push({ rawPath: p, source: rec.kind, isPinned: false });
    }
  }

  // Deduplicate existing directory resolution calls across observations
  const dirResolutionCache = new Map<string, WorktreeInfo | null>();
  const worktreesByRoot = new Map<string, AggregatedWorktreeEntry>();

  for (const obs of observations) {
    const cleaned = cleanCandidatePath(obs.rawPath);
    if (!cleaned) continue;
    if (!obs.isPinned && isIgnoredSystemPath(cleaned)) continue;

    const existingDir = findNearestExistingDir(cleaned);
    if (!existingDir) continue;

    let info: WorktreeInfo | null;
    if (dirResolutionCache.has(existingDir)) {
      info = dirResolutionCache.get(existingDir) ?? null;
    } else {
      info = await resolveWorktreeInfo(existingDir);
      dirResolutionCache.set(existingDir, info);
    }
    if (!info) continue;

    if (obs.requireLinkedWorktree && !info.isLinkedWorktree) {
      continue;
    }

    if (!obs.isPinned && ignoredSet.has(info.worktreePath)) {
      continue;
    }

    let entry = worktreesByRoot.get(info.worktreePath);
    if (!entry) {
      entry = {
        ...info,
        sources: new Set<WorktreeSource>(),
        touchedFiles: new Set<string>(),
      };
      worktreesByRoot.set(info.worktreePath, entry);
    }
    entry.sources.add(obs.source);

    if (obs.source === 'edited') {
      try {
        const target = existsSync(cleaned) ? realpathSync(cleaned) : cleaned;
        const rel = relative(info.worktreePath, target);
        if (rel && !rel.startsWith('..') && !rel.startsWith(sep)) {
          entry.touchedFiles.add(rel.split(sep).join('/'));
        }
      } catch {
        // ignore relative computation failures
      }
    }
  }

  const rawValues = Array.from(worktreesByRoot.values());
  const commonDirsWithLinkedWt = new Set<string>();
  for (const w of rawValues) {
    if (w.isLinkedWorktree && w.gitCommonDir) {
      commonDirsWithLinkedWt.add(w.gitCommonDir);
    }
  }

  const list: DiscoveredWorktree[] = rawValues
    .filter((w) => {
      if (
        !w.isLinkedWorktree &&
        w.gitCommonDir &&
        commonDirsWithLinkedWt.has(w.gitCommonDir) &&
        !w.sources.has('pinned') &&
        !w.sources.has('edited')
      ) {
        return false;
      }
      return true;
    })
    .map((w) => {
      const sources = Array.from(w.sources).sort(
        (a, b) => (SOURCE_PRIORITY[a] ?? 99) - (SOURCE_PRIORITY[b] ?? 99),
      );
      return {
        worktreePath: w.worktreePath,
        repoName: w.repoName,
        isLinkedWorktree: w.isLinkedWorktree,
        sources,
        primaryPriority: SOURCE_PRIORITY[sources[0]] ?? 99,
        touchedFiles: Array.from(w.touchedFiles),
      };
    });

  list.sort((a, b) => {
    if (a.primaryPriority !== b.primaryPriority) {
      return a.primaryPriority - b.primaryPriority;
    }
    if (a.isLinkedWorktree !== b.isLinkedWorktree) {
      return a.isLinkedWorktree ? -1 : 1;
    }
    return a.worktreePath.localeCompare(b.worktreePath);
  });

  return list;
}
