#!/usr/bin/env node
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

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

function resolveDataDir() {
  if (process.env.PLUGIN_DATA && process.env.PLUGIN_DATA.trim()) {
    return process.env.PLUGIN_DATA.trim();
  }
  return join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'multi-git');
}

function cleanPathToken(raw) {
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
  return s;
}

function isIgnoredGeminiPath(p) {
  return IGNORED_GEMINI_SUBDIRS.some((sub) => p.includes(`${sub}/`) || p.endsWith(sub));
}

function addCandidate(set, raw) {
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

function resolveMaybeRelative(rawToken, baseDir) {
  let tok = String(rawToken || '').trim().replace(/^['"`]+|['"`]+$/g, '');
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

function extractCommandPaths(cmd, out, baseCwd = '') {
  if (typeof cmd !== 'string' || !cmd.trim()) return;

  let effectiveBase = cleanPathToken(baseCwd);

  // 1. Explicit cd <dir>, git -C <dir>, git worktree add [flags] <path>
  const cdRegex = /(?:^|[;&|(\s])cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|)]+))/g;
  for (const m of cmd.matchAll(cdRegex)) {
    const resolved = resolveMaybeRelative(m[1] || m[2] || m[3], effectiveBase);
    if (resolved) {
      effectiveBase = resolved;
      addCandidate(out, resolved);
    }
  }

  const gitCRegex = /\bgit\s+-C\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|)]+))/g;
  for (const m of cmd.matchAll(gitCRegex)) {
    const resolved = resolveMaybeRelative(m[1] || m[2] || m[3], effectiveBase);
    if (resolved) {
      effectiveBase = resolved;
      addCandidate(out, resolved);
    }
  }

  const wtAddRegex = /\bgit(?:\s+-C\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|)]+)))?\s+worktree\s+add\b([^;&|\n]+)/g;
  for (const m of cmd.matchAll(wtAddRegex)) {
    const repoBase = resolveMaybeRelative(m[1] || m[2] || m[3], effectiveBase) || effectiveBase;
    const tokens = m[4].match(/(?:"[^"]+"|'[^']+'|\S+)/g) || [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok === '-b' || tok === '-B' || tok === '--orphan') {
        i++;
        continue;
      }
      if (tok.startsWith('-')) continue;
      const resolved = resolveMaybeRelative(tok, repoBase);
      if (resolved) addCandidate(out, resolved);
      break;
    }
  }

  // 2. General quoted/unquoted Unix paths or ~/ paths
  const absRegex = /(?:["'])(\/(?:[^"'\n\r]+)|~\/(?:[^"'\n\r]+))(?:["'])|(?:^|[\s=:(,])(\/(?:Users|home|opt|Volumes|workspace|workspaces|repos|src|projects|code|mnt|private\/tmp|tmp)\/[^\s"'`;|&)>]+|~\/[^\s"'`;|&)>]+)/g;
  for (const m of cmd.matchAll(absRegex)) {
    addCandidate(out, m[1] || m[2]);
  }
}

function classifyTool(toolName) {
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
  if (n === 'read_file' || n === 'view_file' || n.includes('read') || n.includes('view')) {
    return 'read';
  }
  return 'other';
}

function extractPathsFromHook(payload) {
  const paths = new Set();
  const toolCall = payload?.toolCall;
  const toolName = toolCall?.name || '';
  const args = toolCall?.args && typeof toolCall.args === 'object' ? toolCall.args : {};

  const directKeys = ['Path', 'path', 'TargetFile', 'targetFile', 'AbsolutePath', 'absolutePath', 'DirectoryPath', 'directoryPath', 'SearchPath', 'searchPath', 'Cwd', 'cwd'];
  for (const k of directKeys) {
    if (typeof args[k] === 'string') {
      addCandidate(paths, args[k]);
    }
  }

  const cmd = args.CommandLine ?? args.commandLine ?? args.command ?? '';
  if (typeof cmd === 'string' && cmd) {
    extractCommandPaths(cmd, paths, typeof payload?.cwd === 'string' ? payload.cwd : '');
  }

  if (typeof payload?.cwd === 'string') {
    addCandidate(paths, payload.cwd);
  }
  if (Array.isArray(payload?.workspacePaths)) {
    for (const wp of payload.workspacePaths) {
      addCandidate(paths, wp);
    }
  }

  return {
    kind: classifyTool(toolName),
    toolName,
    paths: Array.from(paths),
  };
}

function main() {
  let raw = '';
  try {
    raw = readFileSync(0, 'utf8');
  } catch {
    process.stdout.write('{}');
    return;
  }

  let payload = null;
  try {
    payload = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    process.stdout.write('{}');
    return;
  }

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

    const convId = typeof payload?.conversationId === 'string' ? payload.conversationId.trim() : '';
    if (CONV_ID_RE.test(convId)) {
      const { kind, toolName, paths } = extractPathsFromHook(payload);
      const entry = {
        ts: new Date().toISOString(),
        event: String(payload?.hookEventName || ''),
        convId,
        tool: toolName,
        kind,
        paths,
        cwd: typeof payload?.cwd === 'string' ? payload.cwd : '',
        transcriptPath: typeof payload?.transcriptPath === 'string' ? payload.transcriptPath : '',
        workspacePaths: Array.isArray(payload?.workspacePaths) ? payload.workspacePaths : [],
      };
      appendFileSync(join(hooksDir, `${convId}.jsonl`), JSON.stringify(entry) + '\n', 'utf8');
    }
  } catch {
    // Hooks must never block or fail the agent loop.
  }

  process.stdout.write('{}');
}

main();
