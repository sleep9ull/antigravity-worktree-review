import { execFile } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  getErrorMessage,
  isRecord,
  type PluginUpdateApplyResult,
  type PluginUpdateInfo,
} from './types.js';

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 10 * 1024 * 1024;
const CHECK_TIMEOUT_MS = 15_000;
const PULL_TIMEOUT_MS = 30_000;
const BUILD_TIMEOUT_MS = 180_000;
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;
const STRICT_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)$/;

interface CommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

interface PluginGitTarget {
  root: string;
  branch: string;
  localFullSha: string;
  localSha: string;
  remote: string;
  remoteBranch: string;
  remoteRef: string;
}

interface RemoteSemverTag {
  tag: string;
  version: string;
  fullSha: string;
  shortSha: string;
}

let activeUpdatePromise: Promise<PluginUpdateApplyResult> | null = null;

async function runCommand(
  cmd: string,
  args: readonly string[],
  cwd: string,
  timeoutMs: number,
): Promise<CommandResult> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, [...args], {
      cwd,
      maxBuffer: MAX_BUFFER,
      timeout: timeoutMs,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
      },
    });
    return { ok: true, stdout, stderr };
  } catch (err: unknown) {
    const stdout = isRecord(err) && typeof err.stdout === 'string' ? err.stdout : '';
    const stderr =
      isRecord(err) && typeof err.stderr === 'string' && err.stderr.trim()
        ? err.stderr
        : getErrorMessage(err);
    return { ok: false, stdout, stderr };
  }
}

export function readPluginVersion(root: string): string {
  const pkgPath = join(root, 'package.json');
  if (!existsSync(pkgPath)) return '0.1.0';
  try {
    const raw: unknown = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (!isRecord(raw) || typeof raw.version !== 'string') return '0.1.0';
    const cleaned = raw.version.trim().replace(/^v/i, '');
    return cleaned || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

function parseSemver(input: string): [number, number, number] | null {
  const m = SEMVER_RE.exec(input.trim());
  if (!m) return null;
  return [
    Number.parseInt(m[1], 10),
    Number.parseInt(m[2], 10),
    Number.parseInt(m[3], 10),
  ];
}

function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    if (a === b) return 0;
    return a > b ? 1 : -1;
  }
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) {
      return pa[i] > pb[i] ? 1 : -1;
    }
  }
  return 0;
}

async function resolvePluginGitTarget(pluginRoot: string): Promise<PluginGitTarget | null> {
  if (!pluginRoot || !existsSync(pluginRoot)) {
    return null;
  }
  let root: string;
  try {
    root = realpathSync(pluginRoot);
  } catch {
    return null;
  }

  const insideRes = await runCommand(
    'git',
    ['rev-parse', '--is-inside-work-tree'],
    root,
    CHECK_TIMEOUT_MS,
  );
  if (!insideRes.ok || insideRes.stdout.trim() !== 'true') {
    return null;
  }

  const [branchRes, fullShaRes, shortShaRes, upstreamRes] = await Promise.all([
    runCommand('git', ['rev-parse', '--abbrev-ref', 'HEAD'], root, CHECK_TIMEOUT_MS),
    runCommand('git', ['rev-parse', 'HEAD'], root, CHECK_TIMEOUT_MS),
    runCommand('git', ['rev-parse', '--short', 'HEAD'], root, CHECK_TIMEOUT_MS),
    runCommand(
      'git',
      ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
      root,
      CHECK_TIMEOUT_MS,
    ),
  ]);

  if (!fullShaRes.ok || !fullShaRes.stdout.trim()) {
    return null;
  }

  const branch = branchRes.ok ? branchRes.stdout.trim() : '';
  const localFullSha = fullShaRes.stdout.trim();
  const localSha =
    shortShaRes.ok && shortShaRes.stdout.trim()
      ? shortShaRes.stdout.trim()
      : localFullSha.slice(0, 7);

  let remote = 'origin';
  let remoteBranch = branch && branch !== 'HEAD' ? branch : 'main';

  if (upstreamRes.ok) {
    const upstream = upstreamRes.stdout.trim();
    const slashIdx = upstream.indexOf('/');
    if (slashIdx > 0 && slashIdx < upstream.length - 1) {
      remote = upstream.slice(0, slashIdx);
      remoteBranch = upstream.slice(slashIdx + 1);
    }
  }

  return {
    root,
    branch,
    localFullSha,
    localSha,
    remote,
    remoteBranch,
    remoteRef: `${remote}/${remoteBranch}`,
  };
}

async function findLatestRemoteSemverTag(
  root: string,
  remote: string,
): Promise<{ ok: true; tagInfo: RemoteSemverTag | null } | { ok: false; message: string }> {
  const lsRes = await runCommand(
    'git',
    ['ls-remote', '--tags', remote, 'refs/tags/v*'],
    root,
    CHECK_TIMEOUT_MS,
  );
  if (!lsRes.ok) {
    return {
      ok: false,
      message: lsRes.stderr.trim() || 'Failed to query remote releases.',
    };
  }

  const tagMap = new Map<string, { fullSha: string; peeled: boolean }>();
  for (const rawLine of lsRes.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const fullSha = parts[0];
    const refPart = parts[1];
    const peeled = refPart.endsWith('^{}');
    const refName = peeled ? refPart.slice(0, -3) : refPart;
    if (!refName.startsWith('refs/tags/')) continue;
    const tag = refName.slice('refs/tags/'.length);
    if (!STRICT_TAG_RE.test(tag)) continue;

    const existing = tagMap.get(tag);
    if (!existing || peeled) {
      tagMap.set(tag, { fullSha, peeled });
    }
  }

  let best: RemoteSemverTag | null = null;
  for (const [tag, entry] of tagMap.entries()) {
    const version = tag.slice(1);
    if (!best || compareSemver(version, best.version) > 0) {
      best = {
        tag,
        version,
        fullSha: entry.fullSha,
        shortSha: entry.fullSha.slice(0, 7),
      };
    }
  }

  return { ok: true, tagInfo: best };
}

function hasBuildScript(root: string): boolean {
  const pkgPath = join(root, 'package.json');
  if (!existsSync(pkgPath)) return false;
  try {
    const raw: unknown = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (!isRecord(raw) || !isRecord(raw.scripts)) return false;
    return typeof raw.scripts.build === 'string' && raw.scripts.build.trim().length > 0;
  } catch {
    return false;
  }
}

function extractDepsSignature(jsonText: string): string | null {
  try {
    const parsed: unknown = JSON.parse(jsonText);
    if (!isRecord(parsed)) return null;
    return JSON.stringify({
      dependencies: parsed.dependencies ?? null,
      devDependencies: parsed.devDependencies ?? null,
    });
  } catch {
    return null;
  }
}

async function didDepsChange(
  root: string,
  prevFullSha: string,
  relPkgPath: string,
  relLockPath: string,
  changedFiles: readonly string[],
): Promise<boolean> {
  if (changedFiles.includes(relLockPath)) {
    return true;
  }
  if (!changedFiles.includes(relPkgPath)) {
    return false;
  }
  const prevRes = await runCommand(
    'git',
    ['show', `${prevFullSha}:${relPkgPath}`],
    root,
    CHECK_TIMEOUT_MS,
  );
  if (!prevRes.ok) {
    return true;
  }
  const currPath = join(root, relPkgPath);
  if (!existsSync(currPath)) {
    return true;
  }
  const prevSig = extractDepsSignature(prevRes.stdout);
  const currSig = extractDepsSignature(readFileSync(currPath, 'utf8'));
  if (prevSig === null || currSig === null) {
    return true;
  }
  return prevSig !== currSig;
}

export async function checkForUpdate(pluginRoot: string): Promise<PluginUpdateInfo> {
  const target = await resolvePluginGitTarget(pluginRoot);
  if (!target) {
    const fallbackVersion = pluginRoot && existsSync(pluginRoot) ? readPluginVersion(pluginRoot) : '0.1.0';
    return {
      status: 'unsupported',
      hasUpdate: false,
      behindCount: 0,
      currentVersion: fallbackVersion,
      localSha: '',
      remoteSha: '',
      branch: '',
      remoteRef: '',
      message: 'Plugin directory is not a Git repository.',
    };
  }

  const currentVersion = readPluginVersion(target.root);
  const [latestRes, statusRes] = await Promise.all([
    findLatestRemoteSemverTag(target.root, target.remote),
    runCommand('git', ['status', '--porcelain'], target.root, CHECK_TIMEOUT_MS),
  ]);

  if (!latestRes.ok) {
    return {
      status: 'error',
      hasUpdate: false,
      behindCount: 0,
      currentVersion,
      localSha: target.localSha,
      remoteSha: '',
      branch: target.branch,
      remoteRef: target.remoteRef,
      message: latestRes.message,
    };
  }

  const latest = latestRes.tagInfo;
  const dirty = statusRes.ok && statusRes.stdout.trim().length > 0;

  if (latest && compareSemver(latest.version, currentVersion) > 0) {
    return {
      status: 'update_available',
      hasUpdate: true,
      behindCount: 1,
      currentVersion,
      latestVersion: latest.version,
      latestTag: latest.tag,
      localSha: target.localSha,
      remoteSha: latest.shortSha,
      branch: target.branch,
      remoteRef: latest.tag,
      dirty,
      message: `Update available: v${currentVersion} → ${latest.tag}.`,
    };
  }

  return {
    status: 'up_to_date',
    hasUpdate: false,
    behindCount: 0,
    currentVersion,
    latestVersion: latest?.version ?? currentVersion,
    ...(latest ? { latestTag: latest.tag } : {}),
    localSha: target.localSha,
    remoteSha: latest?.shortSha || target.localSha,
    branch: target.branch,
    remoteRef: latest?.tag || target.remoteRef,
    dirty,
    message: `Already up to date (v${currentVersion}).`,
  };
}

async function performPluginUpdate(pluginRoot: string): Promise<PluginUpdateApplyResult> {
  const target = await resolvePluginGitTarget(pluginRoot);
  if (!target) {
    return {
      ok: false,
      updated: false,
      previousSha: '',
      currentSha: '',
      previousVersion: '0.1.0',
      currentVersion: '0.1.0',
      serverChanged: false,
      message: 'Plugin directory is not a Git repository.',
    };
  }

  const currentVersion = readPluginVersion(target.root);
  const statusRes = await runCommand('git', ['status', '--porcelain'], target.root, CHECK_TIMEOUT_MS);
  if (!statusRes.ok || statusRes.stdout.trim().length > 0) {
    return {
      ok: false,
      updated: false,
      previousSha: target.localSha,
      currentSha: target.localSha,
      previousVersion: currentVersion,
      currentVersion,
      serverChanged: false,
      message: 'Cannot auto-update: local uncommitted changes exist in the plugin directory.',
    };
  }

  const latestRes = await findLatestRemoteSemverTag(target.root, target.remote);
  if (!latestRes.ok) {
    return {
      ok: false,
      updated: false,
      previousSha: target.localSha,
      currentSha: target.localSha,
      previousVersion: currentVersion,
      currentVersion,
      serverChanged: false,
      message: latestRes.message,
    };
  }

  const latest = latestRes.tagInfo;
  if (!latest || compareSemver(latest.version, currentVersion) <= 0) {
    return {
      ok: true,
      updated: false,
      previousSha: target.localSha,
      currentSha: target.localSha,
      previousVersion: currentVersion,
      currentVersion,
      serverChanged: false,
      message: `Already up to date (v${currentVersion}).`,
    };
  }

  const fetchTagRes = await runCommand(
    'git',
    ['fetch', '--quiet', '--force', target.remote, `refs/tags/${latest.tag}:refs/tags/${latest.tag}`],
    target.root,
    PULL_TIMEOUT_MS,
  );
  if (!fetchTagRes.ok) {
    const detail = fetchTagRes.stderr.trim() || fetchTagRes.stdout.trim() || 'Unknown error';
    return {
      ok: false,
      updated: false,
      previousSha: target.localSha,
      currentSha: target.localSha,
      previousVersion: currentVersion,
      currentVersion,
      serverChanged: false,
      message: `Failed to fetch ${latest.tag}: ${detail}`,
    };
  }

  const advanceRes =
    target.branch === 'HEAD'
      ? await runCommand('git', ['checkout', '--quiet', latest.tag], target.root, PULL_TIMEOUT_MS)
      : await runCommand('git', ['merge', '--ff-only', latest.tag], target.root, PULL_TIMEOUT_MS);

  if (!advanceRes.ok) {
    const detail = advanceRes.stderr.trim() || advanceRes.stdout.trim() || 'Unknown error';
    return {
      ok: false,
      updated: false,
      previousSha: target.localSha,
      currentSha: target.localSha,
      previousVersion: currentVersion,
      currentVersion,
      serverChanged: false,
      message: `Cannot fast-forward ${target.branch} to ${latest.tag}: ${detail}`,
    };
  }

  const [currFullRes, currShortRes] = await Promise.all([
    runCommand('git', ['rev-parse', 'HEAD'], target.root, CHECK_TIMEOUT_MS),
    runCommand('git', ['rev-parse', '--short', 'HEAD'], target.root, CHECK_TIMEOUT_MS),
  ]);
  const currentFullSha = currFullRes.ok ? currFullRes.stdout.trim() : target.localFullSha;
  const currentSha =
    currShortRes.ok && currShortRes.stdout.trim()
      ? currShortRes.stdout.trim()
      : currentFullSha.slice(0, 7);

  if (currentFullSha === target.localFullSha) {
    const refreshedVersion = readPluginVersion(target.root);
    return {
      ok: true,
      updated: false,
      previousSha: target.localSha,
      currentSha,
      previousVersion: currentVersion,
      currentVersion: refreshedVersion,
      targetTag: latest.tag,
      serverChanged: false,
      message: `Already up to date (v${refreshedVersion}).`,
    };
  }

  const diffRes = await runCommand(
    'git',
    ['diff', '--name-only', `${target.localFullSha}..${currentFullSha}`],
    target.root,
    CHECK_TIMEOUT_MS,
  );
  const changedFiles = diffRes.ok
    ? diffRes.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
    : [];

  const [rootDepsChanged, webDepsChanged] = await Promise.all([
    didDepsChange(target.root, target.localFullSha, 'package.json', 'package-lock.json', changedFiles),
    didDepsChange(
      target.root,
      target.localFullSha,
      'web/package.json',
      'web/package-lock.json',
      changedFiles,
    ),
  ]);

  const serverChanged =
    rootDepsChanged ||
    changedFiles.some(
      (f) => f.startsWith('server/') || f.startsWith('scripts/') || f === 'mcp_config.json',
    );

  if (hasBuildScript(target.root)) {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

    if (rootDepsChanged) {
      const installRes = await runCommand(npmCmd, ['install'], target.root, BUILD_TIMEOUT_MS);
      if (!installRes.ok) {
        return {
          ok: false,
          updated: false,
          previousSha: target.localSha,
          currentSha,
          previousVersion: currentVersion,
          currentVersion: readPluginVersion(target.root),
          targetTag: latest.tag,
          serverChanged,
          message: `npm install failed: ${installRes.stderr.trim() || installRes.stdout.trim()}`,
        };
      }
    }

    if (webDepsChanged && existsSync(join(target.root, 'web', 'package.json'))) {
      const webInstallRes = await runCommand(
        npmCmd,
        ['--prefix', 'web', 'install'],
        target.root,
        BUILD_TIMEOUT_MS,
      );
      if (!webInstallRes.ok) {
        return {
          ok: false,
          updated: false,
          previousSha: target.localSha,
          currentSha,
          previousVersion: currentVersion,
          currentVersion: readPluginVersion(target.root),
          targetTag: latest.tag,
          serverChanged,
          message: `npm --prefix web install failed: ${webInstallRes.stderr.trim() || webInstallRes.stdout.trim()}`,
        };
      }
    }

    const buildRes = await runCommand(npmCmd, ['run', 'build'], target.root, BUILD_TIMEOUT_MS);
    if (!buildRes.ok) {
      return {
        ok: false,
        updated: false,
        previousSha: target.localSha,
        currentSha,
        previousVersion: currentVersion,
        currentVersion: readPluginVersion(target.root),
        targetTag: latest.tag,
        serverChanged,
        message: `npm run build failed: ${buildRes.stderr.trim() || buildRes.stdout.trim()}`,
      };
    }
  }

  const newVersion = readPluginVersion(target.root) || latest.version;
  return {
    ok: true,
    updated: true,
    previousSha: target.localSha,
    currentSha,
    previousVersion: currentVersion,
    currentVersion: newVersion,
    targetTag: latest.tag,
    serverChanged,
    message: serverChanged
      ? `Updated v${currentVersion} → ${latest.tag}. Restart Worktree Review MCP server and reopen the panel to apply backend changes.`
      : `Updated v${currentVersion} → ${latest.tag}. Close and reopen Worktree Review to load the latest UI.`,
  };
}

export function applyPluginUpdate(pluginRoot: string): Promise<PluginUpdateApplyResult> {
  if (!activeUpdatePromise) {
    activeUpdatePromise = performPluginUpdate(pluginRoot).finally(() => {
      activeUpdatePromise = null;
    });
  }
  return activeUpdatePromise;
}
