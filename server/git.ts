import { execFile } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import {
  type BaseBranchInfo,
  type DiffMode,
  type FileDiffParams,
  type FileDiffPayload,
  type FileEntry,
  type FileStatusChar,
  getErrorMessage,
  type GitActionParams,
  type GitActionResult,
  type GitCommandResult,
  isRecord,
  type LastCommitInfo,
  type WorktreeInfo,
  type WorktreeStatus,
  type WorktreeStatusMeta,
} from './types.js';

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 10 * 1024 * 1024;
const GIT_TIMEOUT_MS = 15000;
const MAX_DIFF_BYTES = 200 * 1024;
const MAX_UNTRACKED_COUNT_BYTES = 512 * 1024;

interface SafeRepoFile {
  rootReal: string;
  candidate: string;
  relPath: string;
}

interface PorcelainBranchInfo {
  head: string;
  oid: string;
  upstream: string;
  ahead: number;
  behind: number;
}

interface PorcelainEntry {
  kind: '1' | '2' | 'u' | '?';
  xy: string;
  path: string;
  origPath: string | null;
}

interface NumstatEntry {
  added: number;
  deleted: number;
  isBinary: boolean;
}

interface NameStatusEntry {
  status: string;
  path: string;
  origPath: string | null;
}

interface UntrackedCount {
  added: number;
  isBinary: boolean;
}

interface UntrackedPatchResult {
  patch: string;
  isBinary: boolean;
  truncated: boolean;
  lineCount: number;
}

export async function runGit(args: readonly string[], cwd: string): Promise<GitCommandResult> {
  try {
    const { stdout, stderr } = await execFileAsync('git', [...args], {
      cwd,
      maxBuffer: MAX_BUFFER,
      timeout: GIT_TIMEOUT_MS,
      encoding: 'utf8',
    });
    return { ok: true, stdout, stderr };
  } catch (err: unknown) {
    const stdout = isRecord(err) && typeof err.stdout === 'string' ? err.stdout : '';
    const stderr =
      isRecord(err) && typeof err.stderr === 'string' ? err.stderr : getErrorMessage(err);
    const rawCode = isRecord(err) ? err.code : undefined;
    const code =
      typeof rawCode === 'string' || typeof rawCode === 'number' || rawCode === null
        ? rawCode
        : undefined;
    return { ok: false, stdout, stderr, code };
  }
}

export async function resolveWorktreeInfo(dirPath: string): Promise<WorktreeInfo | null> {
  if (!dirPath || !existsSync(dirPath)) return null;
  let realTarget: string;
  try {
    const st = statSync(dirPath);
    realTarget = st.isDirectory() ? realpathSync(dirPath) : realpathSync(dirname(dirPath));
  } catch {
    return null;
  }

  const res = await runGit(['rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir'], realTarget);
  if (!res.ok) return null;

  const lines = res.stdout.trim().split('\n');
  if (lines.length < 3) return null;

  try {
    const worktreePath = realpathSync(lines[0].trim());
    const gitDir = realpathSync(resolve(realTarget, lines[1].trim()));
    const gitCommonDir = realpathSync(resolve(realTarget, lines[2].trim()));
    const isLinkedWorktree = gitDir !== gitCommonDir;

    let repoName = basename(worktreePath);
    if (basename(gitCommonDir) === '.git') {
      repoName = basename(dirname(gitCommonDir));
    } else if (gitCommonDir) {
      repoName = basename(gitCommonDir).replace(/\.git$/i, '') || repoName;
    }

    return {
      worktreePath,
      gitDir,
      gitCommonDir,
      isLinkedWorktree,
      repoName,
    };
  } catch {
    return null;
  }
}

function assertSafeRepoFile(worktreePath: string, filePath: string | undefined): SafeRepoFile {
  if (!filePath || typeof filePath !== 'string' || filePath.includes('\0')) {
    throw new Error('Invalid file path');
  }
  if (isAbsolute(filePath)) {
    throw new Error('File path must be relative to worktree');
  }
  const rootReal = realpathSync(worktreePath);
  const candidate = resolve(rootReal, filePath);
  const rel = relative(rootReal, candidate);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('Path escapes worktree root');
  }
  return { rootReal, candidate, relPath: rel.split(sep).join('/') };
}

async function hasHeadCommit(worktreePath: string): Promise<boolean> {
  const res = await runGit(['rev-parse', '--verify', '--quiet', 'HEAD'], worktreePath);
  return res.ok;
}

function isSafeBranchRef(ref: string): boolean {
  if (!ref || ref.length > 256) return false;
  if (ref.startsWith('-')) return false;
  if (/[\s\0\\^~:?*[]|\.\.|@\{/.test(ref)) return false;
  return true;
}

export async function verifyBaseBranchRef(worktreePath: string, ref: string): Promise<boolean> {
  if (!isSafeBranchRef(ref)) return false;
  const check = await runGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], worktreePath);
  return check.ok && Boolean(check.stdout.trim());
}

async function detectBaseBranchName(
  worktreePath: string,
  preferredBaseBranch?: string,
): Promise<string | null> {
  if (preferredBaseBranch && (await verifyBaseBranchRef(worktreePath, preferredBaseBranch))) {
    return preferredBaseBranch;
  }
  const originHead = await runGit(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], worktreePath);
  if (originHead.ok && originHead.stdout.trim()) {
    return originHead.stdout.trim().replace(/^refs\/remotes\//, '');
  }
  const candidates = ['origin/main', 'origin/master', 'main', 'master', 'origin/develop', 'develop'];
  for (const ref of candidates) {
    const check = await runGit(['rev-parse', '--verify', '--quiet', ref], worktreePath);
    if (check.ok) {
      return ref;
    }
  }
  return null;
}

export async function resolveBaseBranch(
  worktreePath: string,
  preferredBaseBranch?: string,
): Promise<BaseBranchInfo> {
  const hasHead = await hasHeadCommit(worktreePath);
  if (!hasHead) return { baseBranch: null, mergeBase: null };

  const baseBranch = await detectBaseBranchName(worktreePath, preferredBaseBranch);
  if (!baseBranch) return { baseBranch: null, mergeBase: null };

  const mb = await runGit(['merge-base', 'HEAD', baseBranch], worktreePath);
  if (!mb.ok || !mb.stdout.trim()) {
    return { baseBranch, mergeBase: null };
  }
  return { baseBranch, mergeBase: mb.stdout.trim() };
}

export async function listWorktreeBranches(
  worktreePath: string,
): Promise<{ defaultBase: string | null; branches: string[] }> {
  const [defaultBase, remoteRes, localRes] = await Promise.all([
    detectBaseBranchName(worktreePath),
    runGit(
      ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/remotes'],
      worktreePath,
    ),
    runGit(
      ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads'],
      worktreePath,
    ),
  ]);

  const seen = new Set<string>();
  const branches: string[] = [];
  const pushRef = (ref: string) => {
    const trimmed = ref.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    branches.push(trimmed);
  };

  if (defaultBase) {
    pushRef(defaultBase);
  }

  if (remoteRes.ok) {
    for (const line of remoteRes.stdout.split('\n')) {
      const ref = line.trim();
      if (!ref || !ref.includes('/') || ref.endsWith('/HEAD')) continue;
      pushRef(ref);
    }
  }

  if (localRes.ok) {
    for (const line of localRes.stdout.split('\n')) {
      const ref = line.trim();
      if (!ref) continue;
      pushRef(ref);
    }
  }

  return {
    defaultBase,
    branches: branches.slice(0, 200),
  };
}

function parsePorcelainV2Z(raw: string): {
  branchInfo: PorcelainBranchInfo;
  entries: PorcelainEntry[];
} {
  const tokens = raw.split('\0');
  const branchInfo: PorcelainBranchInfo = {
    head: '',
    oid: '',
    upstream: '',
    ahead: 0,
    behind: 0,
  };
  const entries: PorcelainEntry[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;

    if (tok.startsWith('# ')) {
      if (tok.startsWith('# branch.oid ')) {
        branchInfo.oid = tok.slice('# branch.oid '.length).trim();
      } else if (tok.startsWith('# branch.head ')) {
        branchInfo.head = tok.slice('# branch.head '.length).trim();
      } else if (tok.startsWith('# branch.upstream ')) {
        branchInfo.upstream = tok.slice('# branch.upstream '.length).trim();
      } else if (tok.startsWith('# branch.ab ')) {
        const m = /\+(\d+)\s+-(\d+)/.exec(tok);
        if (m) {
          branchInfo.ahead = Number.parseInt(m[1], 10) || 0;
          branchInfo.behind = Number.parseInt(m[2], 10) || 0;
        }
      }
      continue;
    }

    const kind = tok[0];
    if (kind === '1') {
      const parts = tok.split(' ');
      const xy = parts[1] || '..';
      const path = parts.slice(8).join(' ');
      entries.push({ kind: '1', xy, path, origPath: null });
    } else if (kind === '2') {
      const parts = tok.split(' ');
      const xy = parts[1] || '..';
      const path = parts.slice(9).join(' ');
      const origPath = tokens[++i] || '';
      entries.push({ kind: '2', xy, path, origPath });
    } else if (kind === 'u') {
      const parts = tok.split(' ');
      const xy = parts[1] || 'UU';
      const path = parts.slice(10).join(' ');
      entries.push({ kind: 'u', xy, path, origPath: null });
    } else if (kind === '?') {
      const path = tok.slice(2);
      entries.push({ kind: '?', xy: '??', path, origPath: null });
    }
  }

  return { branchInfo, entries };
}

function parseNumstatZ(raw: string): Map<string, NumstatEntry> {
  const map = new Map<string, NumstatEntry>();
  if (!raw) return map;
  const tokens = raw.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    const firstTab = tok.indexOf('\t');
    if (firstTab === -1) continue;
    const secondTab = tok.indexOf('\t', firstTab + 1);
    if (secondTab === -1) continue;

    const addStr = tok.slice(0, firstTab);
    const delStr = tok.slice(firstTab + 1, secondTab);
    let path = tok.slice(secondTab + 1);

    const isBinary = addStr === '-' || delStr === '-';
    const added = isBinary ? 0 : Number.parseInt(addStr, 10) || 0;
    const deleted = isBinary ? 0 : Number.parseInt(delStr, 10) || 0;

    // In `git diff --numstat -z`, renames emit `<add>\t<del>\t\0<origPath>\0<newPath>\0`
    if (path === '' && i + 2 < tokens.length) {
      i++; // origPath
      path = tokens[++i] || '';
    }
    if (path) {
      map.set(path, { added, deleted, isBinary });
    }
  }
  return map;
}

function parseNameStatusZ(raw: string): NameStatusEntry[] {
  const entries: NameStatusEntry[] = [];
  if (!raw) return entries;
  const tokens = raw.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const status = tokens[i];
    if (!status) continue;
    const code = status[0];
    if (code === 'R' || code === 'C') {
      const origPath = tokens[++i] || '';
      const path = tokens[++i] || '';
      if (path) {
        entries.push({ status: code, path, origPath });
      }
    } else {
      const path = tokens[++i] || '';
      if (path) {
        entries.push({ status: code, path, origPath: null });
      }
    }
  }
  return entries;
}

function countUntrackedLines(worktreePath: string, relPath: string): UntrackedCount {
  try {
    const fullPath = join(worktreePath, relPath);
    const st = statSync(fullPath);
    if (!st.isFile()) return { added: 0, isBinary: false };
    if (st.size === 0) return { added: 0, isBinary: false };
    if (st.size > MAX_UNTRACKED_COUNT_BYTES) return { added: 0, isBinary: false };
    const buf = readFileSync(fullPath);
    if (buf.includes(0)) return { added: 0, isBinary: true };
    let lines = 1;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === 10 && i < buf.length - 1) lines++;
    }
    return { added: lines, isBinary: false };
  } catch {
    return { added: 0, isBinary: false };
  }
}

function mapStatusChar(ch: string): FileStatusChar {
  if (ch === 'M' || ch === 'A' || ch === 'D' || ch === 'R' || ch === 'C' || ch === 'U') {
    return ch;
  }
  return 'M';
}

export async function getWorktreeStatus(
  worktreePath: string,
  diffMode: DiffMode = 'uncommitted',
  meta: WorktreeStatusMeta = {},
): Promise<WorktreeStatus> {
  const info = await resolveWorktreeInfo(worktreePath);
  if (!info) {
    return {
      worktreePath,
      repoName: basename(worktreePath) || worktreePath,
      isLinkedWorktree: false,
      exists: false,
      error: 'Directory is no longer a valid Git worktree',
      branch: '',
      headOid: '',
      upstream: '',
      ahead: 0,
      behind: 0,
      behindBase: 0,
      lastCommit: null,
      baseBranch: null,
      mergeBase: null,
      branchFallback: false,
      totalAdded: 0,
      totalDeleted: 0,
      stagedCount: 0,
      unstagedCount: 0,
      untrackedCount: 0,
      files: [],
      sources: meta.sources || [],
      touchedFiles: meta.touchedFiles || [],
    };
  }

  const [statusRes, unstagedStatRes, stagedStatRes, logRes, detectedBase] = await Promise.all([
    runGit(['status', '--porcelain=v2', '--branch', '-uall', '-z'], info.worktreePath),
    runGit(['diff', '--numstat', '-z'], info.worktreePath),
    runGit(['diff', '--cached', '--numstat', '-z'], info.worktreePath),
    runGit(['log', '-1', '--format=%h%x1f%s%x1f%cr'], info.worktreePath),
    detectBaseBranchName(info.worktreePath, meta.preferredBaseBranch),
  ]);

  const { branchInfo, entries } = statusRes.ok
    ? parsePorcelainV2Z(statusRes.stdout)
    : { branchInfo: { head: '', oid: '', upstream: '', ahead: 0, behind: 0 }, entries: [] };

  const unstagedStat = unstagedStatRes.ok
    ? parseNumstatZ(unstagedStatRes.stdout)
    : new Map<string, NumstatEntry>();
  const stagedStat = stagedStatRes.ok
    ? parseNumstatZ(stagedStatRes.stdout)
    : new Map<string, NumstatEntry>();

  let lastCommit: LastCommitInfo | null = null;
  if (logRes.ok && logRes.stdout.trim()) {
    const [hash, subject, relativeTime] = logRes.stdout.trim().split('\x1f');
    if (hash) {
      lastCommit = { hash, subject: subject || '', relativeTime: relativeTime || '' };
    }
  }

  const touchedSet = new Set(meta.touchedFiles || []);
  const baseBranch = branchInfo.oid ? detectedBase : null;
  let mergeBase: string | null = null;
  let behindBase = 0;
  let branchFallback = false;
  const files: FileEntry[] = [];

  const baseTasks: Promise<void>[] = [];
  if (diffMode === 'branch' && branchInfo.oid && baseBranch) {
    baseTasks.push(
      runGit(['merge-base', 'HEAD', baseBranch], info.worktreePath).then((r) => {
        if (r.ok && r.stdout.trim()) mergeBase = r.stdout.trim();
      }),
    );
  }
  if (branchInfo.oid && baseBranch && branchInfo.head !== baseBranch) {
    baseTasks.push(
      runGit(['rev-list', '--count', `HEAD..${baseBranch}`], info.worktreePath).then((r) => {
        if (r.ok) {
          const n = Number(r.stdout.trim());
          if (Number.isFinite(n) && n > 0) behindBase = n;
        }
      }),
    );
  }
  if (baseTasks.length > 0) {
    await Promise.all(baseTasks);
  }

  if (diffMode === 'branch') {
    if (mergeBase) {
      const [nsRes, numRes] = await Promise.all([
        runGit(['diff', '--name-status', '-z', mergeBase], info.worktreePath),
        runGit(['diff', '--numstat', '-z', mergeBase], info.worktreePath),
      ]);
      const branchEntries = nsRes.ok ? parseNameStatusZ(nsRes.stdout) : [];
      const branchStats = numRes.ok ? parseNumstatZ(numRes.stdout) : new Map<string, NumstatEntry>();

      const seen = new Set<string>();
      for (const be of branchEntries) {
        seen.add(be.path);
        const st = branchStats.get(be.path) || { added: 0, deleted: 0, isBinary: false };
        files.push({
          path: be.path,
          origPath: be.origPath,
          status: mapStatusChar(be.status),
          staged: false,
          unstaged: true,
          untracked: false,
          conflicted: false,
          added: st.added,
          deleted: st.deleted,
          isBinary: st.isBinary,
          touchedInSession: touchedSet.has(be.path),
        });
      }

      for (const e of entries) {
        if (e.kind === '?' && !seen.has(e.path)) {
          const cnt = countUntrackedLines(info.worktreePath, e.path);
          files.push({
            path: e.path,
            origPath: null,
            status: 'U',
            staged: false,
            unstaged: false,
            untracked: true,
            conflicted: false,
            added: cnt.added,
            deleted: 0,
            isBinary: cnt.isBinary,
            touchedInSession: touchedSet.has(e.path),
          });
        }
      }
    } else {
      branchFallback = true;
    }
  }

  if (diffMode !== 'branch' || branchFallback) {
    for (const e of entries) {
      if (e.kind === '?') {
        const cnt = countUntrackedLines(info.worktreePath, e.path);
        files.push({
          path: e.path,
          origPath: null,
          status: 'U',
          staged: false,
          unstaged: false,
          untracked: true,
          conflicted: false,
          added: cnt.added,
          deleted: 0,
          isBinary: cnt.isBinary,
          touchedInSession: touchedSet.has(e.path),
        });
        continue;
      }

      const x = e.xy[0] || '.';
      const y = e.xy[1] || '.';
      const isConflicted = e.kind === 'u';
      const isStaged = !isConflicted && x !== '.' && x !== ' ';
      const isUnstaged = !isConflicted && y !== '.' && y !== ' ';

      const stStat = isStaged ? stagedStat.get(e.path) : undefined;
      const unStat = isUnstaged ? unstagedStat.get(e.path) : undefined;
      const added = (stStat?.added || 0) + (unStat?.added || 0);
      const deleted = (stStat?.deleted || 0) + (unStat?.deleted || 0);
      const isBinary = Boolean(stStat?.isBinary || unStat?.isBinary);

      let status: FileStatusChar = 'M';
      if (isConflicted) status = 'C';
      else if (isStaged && x !== '.') status = mapStatusChar(x);
      else if (isUnstaged && y !== '.') status = mapStatusChar(y);

      files.push({
        path: e.path,
        origPath: e.origPath,
        status,
        staged: isStaged,
        unstaged: isUnstaged,
        untracked: false,
        conflicted: isConflicted,
        added,
        deleted,
        isBinary,
        stagedAdded: stStat?.added || 0,
        stagedDeleted: stStat?.deleted || 0,
        unstagedAdded: unStat?.added || 0,
        unstagedDeleted: unStat?.deleted || 0,
        touchedInSession: touchedSet.has(e.path),
      });
    }
  }

  files.sort((a, b) => {
    if (a.touchedInSession !== b.touchedInSession) return a.touchedInSession ? -1 : 1;
    return a.path.localeCompare(b.path);
  });

  let totalAdded = 0;
  let totalDeleted = 0;
  let stagedCount = 0;
  let unstagedCount = 0;
  let untrackedCount = 0;

  for (const f of files) {
    totalAdded += f.added || 0;
    totalDeleted += f.deleted || 0;
    if (f.staged) stagedCount++;
    if (f.unstaged) unstagedCount++;
    if (f.untracked) untrackedCount++;
  }

  return {
    worktreePath: info.worktreePath,
    repoName: info.repoName,
    isLinkedWorktree: info.isLinkedWorktree,
    exists: true,
    error: null,
    branch: branchInfo.head || '(unknown)',
    headOid: branchInfo.oid || '',
    upstream: branchInfo.upstream || '',
    ahead: branchInfo.ahead,
    behind: branchInfo.behind,
    behindBase,
    lastCommit,
    baseBranch,
    mergeBase,
    branchFallback,
    totalAdded,
    totalDeleted,
    stagedCount,
    unstagedCount,
    untrackedCount,
    files,
    sources: meta.sources || [],
    touchedFiles: meta.touchedFiles || [],
  };
}

function buildUntrackedPatch(fullPath: string, relPath: string): UntrackedPatchResult {
  const st = statSync(fullPath);
  if (!st.isFile()) {
    return { patch: '', isBinary: false, truncated: false, lineCount: 0 };
  }
  const readSize = Math.min(st.size, MAX_DIFF_BYTES);
  const buf = readFileSync(fullPath);
  const slice = buf.subarray(0, readSize);
  if (slice.includes(0)) {
    return {
      patch: `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\nBinary file (${st.size} bytes)\n`,
      isBinary: true,
      truncated: false,
      lineCount: 0,
    };
  }
  const text = slice.toString('utf8');
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  const header = [
    `diff --git a/${relPath} b/${relPath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${lines.length} @@`,
  ];
  const body = lines.map((l) => `+${l}`);
  return {
    patch: [...header, ...body].join('\n'),
    isBinary: false,
    truncated: st.size > MAX_DIFF_BYTES,
    lineCount: lines.length,
  };
}

export async function getFileDiff({
  worktreePath,
  filePath,
  mode = 'uncommitted',
  staged = false,
  preferredBaseBranch,
}: FileDiffParams): Promise<FileDiffPayload> {
  const { rootReal, candidate, relPath } = assertSafeRepoFile(worktreePath, filePath);

  // Check if file is untracked
  const lsRes = await runGit(['ls-files', '--error-unmatch', '--', relPath], rootReal);
  const isUntracked = !lsRes.ok;

  if (isUntracked && existsSync(candidate)) {
    const out = buildUntrackedPatch(candidate, relPath);
    return {
      ...out,
      absolutePath: candidate,
    };
  }

  let args: string[];
  if (mode === 'branch') {
    const { mergeBase } = await resolveBaseBranch(rootReal, preferredBaseBranch);
    if (mergeBase) {
      args = ['diff', '-U3', '--no-ext-diff', mergeBase, '--', relPath];
    } else {
      args = ['diff', '-U3', '--no-ext-diff', '--', relPath];
    }
  } else if (staged) {
    args = ['diff', '--cached', '-U3', '--no-ext-diff', '--', relPath];
  } else {
    args = ['diff', '-U3', '--no-ext-diff', '--', relPath];
  }

  const diffRes = await runGit(args, rootReal);
  let patch = diffRes.ok ? diffRes.stdout : '';

  // If uncommitted mode requested unstaged diff but file only has staged changes, fallback cleanly
  if (mode === 'uncommitted' && !staged && !patch.trim()) {
    const cachedRes = await runGit(['diff', '--cached', '-U3', '--no-ext-diff', '--', relPath], rootReal);
    if (cachedRes.ok && cachedRes.stdout.trim()) {
      patch = cachedRes.stdout;
    }
  }

  let truncated = false;
  if (Buffer.byteLength(patch, 'utf8') > MAX_DIFF_BYTES) {
    patch = patch.slice(0, MAX_DIFF_BYTES) + '\n... (diff truncated at 200 KB) ...\n';
    truncated = true;
  }

  const isBinary = /Binary files .* differ|GIT binary patch/.test(patch);
  return {
    patch,
    isBinary,
    truncated,
    absolutePath: candidate,
    lineCount: patch ? patch.split('\n').length : 0,
  };
}

async function resolveRemoteForBranchRef(
  branchRef: string | undefined,
  cwd: string,
): Promise<string | null> {
  if (!branchRef || !branchRef.includes('/')) return null;
  const candidateRemote = branchRef.split('/')[0];
  if (!candidateRemote || !isSafeBranchRef(candidateRemote)) return null;
  const res = await runGit(['remote', 'get-url', candidateRemote], cwd);
  return res.ok && res.stdout.trim() ? candidateRemote : null;
}

export async function runGitAction({
  worktreePath,
  action,
  filePath,
  message,
  includeUnstaged = false,
  amend = false,
  preferredBaseBranch,
}: GitActionParams): Promise<GitActionResult> {
  const info = await resolveWorktreeInfo(worktreePath);
  if (!info) {
    throw new Error(`Not a valid git worktree: ${worktreePath}`);
  }
  const root = info.worktreePath;

  switch (action) {
    case 'stage_file': {
      const { relPath } = assertSafeRepoFile(root, filePath);
      const res = await runGit(['add', '--', relPath], root);
      if (!res.ok) throw new Error(res.stderr || 'git add failed');
      return { ok: true, message: `Staged ${relPath}` };
    }
    case 'unstage_file': {
      const { relPath } = assertSafeRepoFile(root, filePath);
      const hasHead = await hasHeadCommit(root);
      const res = hasHead
        ? await runGit(['reset', 'HEAD', '--', relPath], root)
        : await runGit(['rm', '--cached', '--', relPath], root);
      if (!res.ok) throw new Error(res.stderr || 'git unstage failed');
      return { ok: true, message: `Unstaged ${relPath}` };
    }
    case 'stage_all': {
      const res = await runGit(['add', '-A'], root);
      if (!res.ok) throw new Error(res.stderr || 'git add -A failed');
      return { ok: true, message: 'Staged all changes' };
    }
    case 'unstage_all': {
      const hasHead = await hasHeadCommit(root);
      const res = hasHead
        ? await runGit(['reset', 'HEAD'], root)
        : await runGit(['rm', '-r', '--cached', '.'], root);
      if (!res.ok) throw new Error(res.stderr || 'git unstage all failed');
      return { ok: true, message: 'Unstaged all changes' };
    }
    case 'discard_file': {
      const { candidate, relPath } = assertSafeRepoFile(root, filePath);
      const tracked = await runGit(['ls-files', '--error-unmatch', '--', relPath], root);
      if (!tracked.ok) {
        if (existsSync(candidate)) {
          unlinkSync(candidate);
          return { ok: true, message: `Deleted untracked file ${relPath}` };
        }
        throw new Error(`File not found: ${relPath}`);
      }
      const res = await runGit(['checkout', '--', relPath], root);
      if (!res.ok) throw new Error(res.stderr || 'git checkout failed');
      return { ok: true, message: `Discarded unstaged changes in ${relPath}` };
    }
    case 'commit': {
      if (includeUnstaged) {
        const addRes = await runGit(['add', '-A'], root);
        if (!addRes.ok) throw new Error(addRes.stderr || 'git add -A failed');
      }
      const msg = typeof message === 'string' ? message.trim() : '';
      let args: string[];
      if (amend) {
        args = msg ? ['commit', '--amend', '-m', msg] : ['commit', '--amend', '--no-edit'];
      } else {
        if (!msg) throw new Error('Commit message is required');
        args = ['commit', '-m', msg];
      }
      const res = await runGit(args, root);
      if (!res.ok) throw new Error(res.stderr || res.stdout || 'git commit failed');
      return { ok: true, message: res.stdout.trim() || 'Committed successfully' };
    }
    case 'push': {
      const up = await runGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], root);
      if (up.ok && up.stdout.trim()) {
        const res = await runGit(['push'], root);
        if (!res.ok) throw new Error(res.stderr || 'git push failed');
        return { ok: true, message: res.stderr.trim() || res.stdout.trim() || 'Pushed to upstream' };
      }
      const br = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], root);
      const branch = br.ok ? br.stdout.trim() : '';
      if (!branch || branch === 'HEAD') {
        throw new Error('Cannot push detached HEAD without upstream');
      }
      const res = await runGit(['push', '-u', 'origin', branch], root);
      if (!res.ok) throw new Error(res.stderr || 'git push -u origin failed');
      return { ok: true, message: res.stderr.trim() || res.stdout.trim() || `Pushed ${branch} to origin` };
    }
    case 'fetch': {
      const res = await runGit(['fetch', '--prune'], root);
      if (!res.ok) throw new Error(res.stderr || 'git fetch failed');
      return { ok: true, message: res.stderr.trim() || 'Fetched remote updates' };
    }
    case 'sync': {
      const fetchRes = await runGit(['fetch', '--prune'], root);
      if (!fetchRes.ok) throw new Error(fetchRes.stderr || 'git fetch --prune failed');

      const up = await runGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], root);
      if (!up.ok || !up.stdout.trim()) {
        return { ok: true, message: 'Fetched remotes (no upstream branch configured)' };
      }
      const upstream = up.stdout.trim();

      const countsRes = await runGit(['rev-list', '--left-right', '--count', 'HEAD...@{u}'], root);
      if (!countsRes.ok) {
        throw new Error(countsRes.stderr || 'Failed to compare HEAD with upstream');
      }
      const [aheadStr, behindStr] = countsRes.stdout.trim().split(/\s+/);
      const ahead = Number(aheadStr) || 0;
      const behind = Number(behindStr) || 0;

      if (behind > 0) {
        const pullRes = await runGit(['pull', '--ff-only'], root);
        if (!pullRes.ok) {
          throw new Error(
            pullRes.stderr || pullRes.stdout || 'Fast-forward pull failed; try Pull (Rebase) or Merge',
          );
        }
      }
      if (ahead > 0) {
        const pushRes = await runGit(['push'], root);
        if (!pushRes.ok) throw new Error(pushRes.stderr || pushRes.stdout || 'git push failed');
      }

      if (behind > 0 && ahead > 0) {
        return { ok: true, message: `Synced with ${upstream} (pulled ${behind}, pushed ${ahead})` };
      }
      if (behind > 0) {
        return {
          ok: true,
          message: `Pulled ${behind} commit${behind === 1 ? '' : 's'} from ${upstream}`,
        };
      }
      if (ahead > 0) {
        return {
          ok: true,
          message: `Pushed ${ahead} commit${ahead === 1 ? '' : 's'} to ${upstream}`,
        };
      }
      return { ok: true, message: `Already up to date with ${upstream}` };
    }
    case 'pull_rebase': {
      const up = await runGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], root);
      if (!up.ok || !up.stdout.trim()) {
        throw new Error('No upstream branch configured to pull from');
      }
      const res = await runGit(['pull', '--rebase'], root);
      if (!res.ok) throw new Error(res.stderr || res.stdout || 'git pull --rebase failed');
      return {
        ok: true,
        message: res.stdout.trim() || res.stderr.trim() || 'Pulled and rebased onto upstream',
      };
    }
    case 'merge_base': {
      const br = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], root);
      const currentBranch = br.ok ? br.stdout.trim() : '';
      if (!currentBranch || currentBranch === 'HEAD') {
        throw new Error('Cannot merge into detached HEAD');
      }
      const baseBranch = await detectBaseBranchName(root, preferredBaseBranch);
      if (!baseBranch) {
        throw new Error('No base branch found (main, master, or develop)');
      }
      if (baseBranch === currentBranch) {
        throw new Error(`Already on ${baseBranch}`);
      }
      const remoteName = await resolveRemoteForBranchRef(baseBranch, root);
      if (remoteName) {
        const fetchRes = await runGit(['fetch', '--prune', remoteName], root);
        if (!fetchRes.ok) throw new Error(fetchRes.stderr || `git fetch --prune ${remoteName} failed`);
      }
      const res = await runGit(['merge', '--no-edit', baseBranch], root);
      if (!res.ok) throw new Error(res.stderr || res.stdout || `git merge ${baseBranch} failed`);
      return {
        ok: true,
        message: res.stdout.trim() || `Merged ${baseBranch} into ${currentBranch}`,
      };
    }
    case 'stash': {
      const res = await runGit(['stash', 'push', '-u', '-m', 'worktree-review stash'], root);
      if (!res.ok) throw new Error(res.stderr || res.stdout || 'git stash push failed');
      return { ok: true, message: res.stdout.trim() || 'Stashed working tree changes' };
    }
    case 'stash_pop': {
      const res = await runGit(['stash', 'pop'], root);
      if (!res.ok) throw new Error(res.stderr || res.stdout || 'git stash pop failed');
      return { ok: true, message: res.stdout.trim() || 'Applied and dropped latest stash' };
    }
    case 'pull_base': {
      const fetchRemote = (await resolveRemoteForBranchRef(preferredBaseBranch, root)) ?? 'origin';
      const originUrl = await runGit(['remote', 'get-url', fetchRemote], root);
      if (originUrl.ok && originUrl.stdout.trim()) {
        const fetchRes = await runGit(['fetch', '--prune', fetchRemote], root);
        if (!fetchRes.ok) throw new Error(fetchRes.stderr || `git fetch --prune ${fetchRemote} failed`);
      }

      const baseBranch = await detectBaseBranchName(root, preferredBaseBranch);
      if (!baseBranch) {
        throw new Error('No base branch found (origin/main, main, master, or develop)');
      }

      const br = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], root);
      const currentBranch = br.ok ? br.stdout.trim() : '';
      if (!currentBranch || currentBranch === 'HEAD') {
        throw new Error('Cannot pull into detached HEAD');
      }
      if (baseBranch === currentBranch) {
        return { ok: true, message: `Already on ${baseBranch} (no remote origin configured)` };
      }

      let behindCount = 0;
      const behindRes = await runGit(['rev-list', '--count', `HEAD..${baseBranch}`], root);
      if (behindRes.ok) {
        behindCount = Number(behindRes.stdout.trim()) || 0;
        if (behindCount === 0) {
          return { ok: true, message: `Already up to date with ${baseBranch}` };
        }
      }

      const mergeRes = await runGit(['merge', '--no-edit', baseBranch], root);
      if (!mergeRes.ok) {
        const inMerge = await runGit(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], root);
        if (inMerge.ok) {
          const conflictsRes = await runGit(['diff', '--name-only', '--diff-filter=U'], root);
          const conflicted = conflictsRes.ok
            ? conflictsRes.stdout
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean)
            : [];
          const preview =
            conflicted.length > 0
              ? ` (${conflicted.slice(0, 3).join(', ')}${conflicted.length > 3 ? `, +${conflicted.length - 3} more` : ''})`
              : '';
          throw new Error(
            `Merge conflicts pulling ${baseBranch}${preview}. Resolve conflicts in this worktree, then stage & commit (or choose Abort Merge in Actions).`,
          );
        }
        throw new Error(mergeRes.stderr || mergeRes.stdout || `git merge ${baseBranch} failed`);
      }

      return {
        ok: true,
        message:
          behindCount > 0
            ? `Pulled ${behindCount} commit${behindCount === 1 ? '' : 's'} from ${baseBranch} into ${currentBranch}`
            : mergeRes.stdout.trim() || `Pulled ${baseBranch} into ${currentBranch}`,
      };
    }
    case 'merge_abort': {
      const res = await runGit(['merge', '--abort'], root);
      if (!res.ok) throw new Error(res.stderr || res.stdout || 'git merge --abort failed');
      return { ok: true, message: 'Aborted in-progress merge' };
    }
    default: {
      const exhaustive: never = action;
      throw new Error(`Unknown git action: ${String(exhaustive)}`);
    }
  }
}
