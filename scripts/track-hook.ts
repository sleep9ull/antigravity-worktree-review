import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';

type HookToolKind = 'edited' | 'command' | 'other';

interface CommandTargets {
  created: string[];
  command: string[];
}

interface ExtractedHookPaths {
  kind: HookToolKind;
  toolName: string;
  paths: string[];
  createdPaths: string[];
}

interface HookLogEntry {
  schemaVersion: number;
  ts: string;
  event: string;
  convId: string;
  tool: string;
  kind: HookToolKind;
  paths: string[];
  createdPaths?: string[];
  cwd: string;
  transcriptPath: string;
  workspacePaths: string[];
}

const CONV_ID_RE = /^[a-zA-Z0-9_-]{4,128}$/;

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') out.push(item);
  }
  return out;
}

function resolveDataDir(): string {
  if (process.env.PLUGIN_DATA && process.env.PLUGIN_DATA.trim()) {
    return process.env.PLUGIN_DATA.trim();
  }
  return join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'worktree-review');
}

function cleanPathToken(raw: unknown): string {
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

function isIgnoredGeminiPath(p: string): boolean {
  return IGNORED_GEMINI_SUBDIRS.some((sub) => p.includes(`${sub}/`) || p.endsWith(sub));
}

function addCandidate(set: Set<string>, raw: unknown): void {
  const cleaned = cleanPathToken(raw);
  if (!cleaned) return;
  if (
    cleaned.startsWith('/dev/') ||
    cleaned.startsWith('/System/') ||
    cleaned.startsWith('/usr/') ||
    cleaned.startsWith('/bin/') ||
    cleaned.startsWith('/sbin/') ||
    cleaned.startsWith('/etc/') ||
    cleaned.startsWith('/var/run/') ||
    cleaned.startsWith('/Applications/') ||
    cleaned.startsWith('/Library/') ||
    isIgnoredGeminiPath(cleaned)
  ) {
    return;
  }
  set.add(cleaned);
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

function extractActionableCommandTargets(cmd: string, baseCwd = ''): CommandTargets {
  const created = new Set<string>();
  const command = new Set<string>();
  if (typeof cmd !== 'string' || !cmd.trim()) {
    return { created: [], command: [] };
  }

  let effectiveBase = cleanPathToken(baseCwd);
  for (const rawSeg of splitShellSegments(cmd)) {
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
            if (wtTarget) addCandidate(created, wtTarget);
            break;
          }
        }
        continue;
      }

      if (!MUTATING_GIT_SUBCMDS.has(subcmd)) continue;

      const rest = tokens.slice(i + 1).filter((t) => !t.startsWith('-'));
      if (subcmd === 'stash' && (rest[0] === 'list' || rest[0] === 'show')) continue;
      if (subcmd === 'tag' && tokens.slice(i + 1).some((t) => t === '-l' || t === '--list')) continue;
      if (subcmd === 'submodule' && rest[0] === 'status') continue;

      if (subcmd === 'clone') {
        const destArg = rest[1];
        if (destArg) {
          addCandidate(command, resolveMaybeRelative(destArg, effectiveBase));
        } else if (rest[0] && effectiveBase) {
          const slug = rest[0].split('/').pop()?.replace(/\.git$/, '') || '';
          if (slug) addCandidate(command, resolve(effectiveBase, slug));
        }
        continue;
      }

      if (subcmd === 'init' && rest[0]) {
        const resolved = resolveMaybeRelative(rest[0], repoBase || effectiveBase);
        if (resolved) {
          addCandidate(command, resolved);
          continue;
        }
      }

      if (repoBase) addCandidate(command, repoBase);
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
        addCandidate(command, pkgTarget);
      }
      continue;
    }

    if (head === 'npx' && tokens.slice(1).some((t) => t.startsWith('create-'))) {
      if (effectiveBase) addCandidate(command, effectiveBase);
      continue;
    }

    if ((head === 'pip' || head === 'pip3') && tokens.slice(1).includes('install')) {
      if (effectiveBase) addCandidate(command, effectiveBase);
      continue;
    }

    if (head === 'cargo' && ['add', 'init', 'new'].includes(tokens[1] || '')) {
      const targetArg = tokens.slice(2).find((t) => !t.startsWith('-'));
      const resolved =
        targetArg && (tokens[1] === 'init' || tokens[1] === 'new')
          ? resolveMaybeRelative(targetArg, effectiveBase)
          : effectiveBase;
      if (resolved) addCandidate(command, resolved);
      continue;
    }

    if (
      head === 'swift' &&
      tokens[1] === 'package' &&
      ['init', 'update', 'resolve'].includes(tokens[2] || '')
    ) {
      if (effectiveBase) addCandidate(command, effectiveBase);
      continue;
    }

    if (head === 'pod' && ['install', 'update'].includes(tokens[1] || '')) {
      if (effectiveBase) addCandidate(command, effectiveBase);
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
        addCandidate(command, effectiveBase);
      } else {
        const pos = tokens.slice(1).filter((t) => !t.startsWith('-'));
        const explicitTargets =
          head === 'cp' || head === 'mv' || head === 'sed' ? pos.slice(-1) : pos;
        for (const p of explicitTargets) {
          addCandidate(command, resolveMaybeRelative(p, ''));
        }
      }
    }
  }

  return {
    created: Array.from(created),
    command: Array.from(command),
  };
}

function classifyTool(toolName: string): HookToolKind {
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

function extractPathsFromHook(payload: Record<string, unknown>): ExtractedHookPaths {
  const toolCall = isRecord(payload.toolCall) ? payload.toolCall : null;
  const toolName = toolCall && typeof toolCall.name === 'string' ? toolCall.name : '';
  const kind = classifyTool(toolName);
  const args = toolCall && isRecord(toolCall.args) ? toolCall.args : {};

  if (kind === 'edited') {
    const paths = new Set<string>();
    const editKeys = ['Path', 'path', 'TargetFile', 'targetFile', 'AbsolutePath', 'absolutePath'];
    for (const k of editKeys) {
      if (typeof args[k] === 'string') {
        addCandidate(paths, args[k]);
      }
    }
    return {
      kind,
      toolName,
      paths: Array.from(paths),
      createdPaths: [],
    };
  }

  if (kind === 'command') {
    const cmd = args.CommandLine ?? args.commandLine ?? args.command ?? '';
    const baseCwd =
      typeof args.Cwd === 'string' && args.Cwd
        ? args.Cwd
        : typeof args.cwd === 'string' && args.cwd
          ? args.cwd
          : typeof payload.cwd === 'string'
            ? payload.cwd
            : '';
    if (typeof cmd === 'string' && cmd) {
      const { created, command } = extractActionableCommandTargets(cmd, baseCwd);
      return {
        kind,
        toolName,
        paths: command,
        createdPaths: created,
      };
    }
  }

  return {
    kind,
    toolName,
    paths: [],
    createdPaths: [],
  };
}

function main(): void {
  let raw = '';
  try {
    raw = readFileSync(0, 'utf8');
  } catch {
    process.stdout.write('{}');
    return;
  }

  let parsedPayload: unknown = null;
  try {
    parsedPayload = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    process.stdout.write('{}');
    return;
  }
  const payload = isRecord(parsedPayload) ? parsedPayload : {};

  try {
    const dataDir = resolveDataDir();
    const hooksDir = join(dataDir, 'hooks');
    mkdirSync(hooksDir, { recursive: true });

    const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS;
    const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN;
    if (lsAddress && csrfToken) {
      const envTmp = join(dataDir, `ls_env.${process.pid}.tmp`);
      const envTarget = join(dataDir, 'ls_env.json');
      writeFileSync(
        envTmp,
        JSON.stringify({
          address: lsAddress,
          csrfToken,
          appDataDir: process.env.ANTIGRAVITY_APP_DATA_DIR || '',
          updatedAt: new Date().toISOString(),
        }),
        { mode: 0o600 },
      );
      renameSync(envTmp, envTarget);
    }

    const convId = typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '';
    if (CONV_ID_RE.test(convId)) {
      const { kind, toolName, paths, createdPaths } = extractPathsFromHook(payload);
      const entry: HookLogEntry = {
        schemaVersion: 2,
        ts: new Date().toISOString(),
        event: typeof payload.hookEventName === 'string' ? payload.hookEventName : '',
        convId,
        tool: toolName,
        kind,
        paths,
        ...(createdPaths.length > 0 ? { createdPaths } : {}),
        cwd: typeof payload.cwd === 'string' ? payload.cwd : '',
        transcriptPath: typeof payload.transcriptPath === 'string' ? payload.transcriptPath : '',
        workspacePaths: toStringArray(payload.workspacePaths),
      };
      appendFileSync(join(hooksDir, `${convId}.jsonl`), JSON.stringify(entry) + '\n', 'utf8');

      if (entry.event.toLowerCase() === 'stop') {
        const stopPayload = JSON.stringify({
          convId,
          ts: entry.ts,
          epochMs: Date.now(),
        });
        const convStopTmp = join(hooksDir, `${convId}.stop.${process.pid}.tmp`);
        const convStopTarget = join(hooksDir, `${convId}.stop`);
        writeFileSync(convStopTmp, stopPayload, { encoding: 'utf8', mode: 0o600 });
        renameSync(convStopTmp, convStopTarget);

        const lastStopTmp = join(dataDir, `last_stop.${process.pid}.tmp`);
        const lastStopTarget = join(dataDir, 'last_stop.json');
        writeFileSync(lastStopTmp, stopPayload, { encoding: 'utf8', mode: 0o600 });
        renameSync(lastStopTmp, lastStopTarget);
      }
    }
  } catch {
    // Hooks must never block or fail the agent loop.
  }

  process.stdout.write('{}');
}

main();
