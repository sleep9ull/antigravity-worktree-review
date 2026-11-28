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

export async function checkForUpdate(pluginRoot: string): Promise<PluginUpdateInfo> {
  const target = await resolvePluginGitTarget(pluginRoot);
  if (!target) {
    return {
      status: 'unsupported',
      hasUpdate: false,
      behindCount: 0,
      localSha: '',
      remoteSha: '',
      branch: '',
      remoteRef: '',
      message: 'Plugin directory is not a Git repository.',
    };
  }

  const fetchRes = await runCommand(
    'git',
    ['fetch', '--quiet', target.remote, target.remoteBranch],
    target.root,
    CHECK_TIMEOUT_MS,
  );
  if (!fetchRes.ok) {
    return {
      status: 'error',
      hasUpdate: false,
      behindCount: 0,
      localSha: target.localSha,
      remoteSha: '',
      branch: target.branch,
      remoteRef: target.remoteRef,
      message: fetchRes.stderr.trim() || 'Failed to check remote for updates.',
    };
  }

  const refCheck = await runCommand(
    'git',
    ['rev-parse', '--verify', target.remoteRef],
    target.root,
    CHECK_TIMEOUT_MS,
  );
  const compareRef = refCheck.ok ? target.remoteRef : 'FETCH_HEAD';

  const [remoteShaRes, countRes, statusRes] = await Promise.all([
    runCommand('git', ['rev-parse', '--short', compareRef], target.root, CHECK_TIMEOUT_MS),
    runCommand(
      'git',
      ['rev-list', '--left-right', '--count', `HEAD...${compareRef}`],
      target.root,
      CHECK_TIMEOUT_MS,
    ),
    runCommand('git', ['status', '--porcelain'], target.root, CHECK_TIMEOUT_MS),
  ]);

  const remoteSha = remoteShaRes.ok ? remoteShaRes.stdout.trim() : '';
  let behindCount = 0;
  if (countRes.ok) {
    const parts = countRes.stdout.trim().split(/\s+/);
    const parsed = Number.parseInt(parts[1] ?? '0', 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      behindCount = parsed;
    }
  }
  const dirty = statusRes.ok && statusRes.stdout.trim().length > 0;

  if (behindCount > 0) {
    const logRes = await runCommand(
      'git',
      ['log', '-1', '--format=%s', compareRef],
      target.root,
      CHECK_TIMEOUT_MS,
    );
    const latestCommitSubject = logRes.ok ? logRes.stdout.trim() : undefined;
    return {
      status: 'update_available',
      hasUpdate: true,
      behindCount,
      localSha: target.localSha,
      remoteSha,
      branch: target.branch,
      remoteRef: target.remoteRef,
      ...(latestCommitSubject ? { latestCommitSubject } : {}),
      dirty,
      message: `${behindCount} update(s) available (${target.localSha} → ${remoteSha}).`,
    };
  }

  return {
    status: 'up_to_date',
    hasUpdate: false,
    behindCount: 0,
    localSha: target.localSha,
    remoteSha: remoteSha || target.localSha,
    branch: target.branch,
    remoteRef: target.remoteRef,
    dirty,
    message: `Already up to date (${target.localSha}).`,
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
      serverChanged: false,
      message: 'Plugin directory is not a Git repository.',
    };
  }

  const statusRes = await runCommand('git', ['status', '--porcelain'], target.root, CHECK_TIMEOUT_MS);
  if (!statusRes.ok || statusRes.stdout.trim().length > 0) {
    return {
      ok: false,
      updated: false,
      previousSha: target.localSha,
      currentSha: target.localSha,
      serverChanged: false,
      message: 'Cannot auto-update: local uncommitted changes exist in the plugin directory.',
    };
  }

  const pullRes = await runCommand(
    'git',
    ['pull', '--ff-only', target.remote, target.remoteBranch],
    target.root,
    PULL_TIMEOUT_MS,
  );
  if (!pullRes.ok) {
    const detail = pullRes.stderr.trim() || pullRes.stdout.trim() || 'Unknown error';
    return {
      ok: false,
      updated: false,
      previousSha: target.localSha,
      currentSha: target.localSha,
      serverChanged: false,
      message: `git pull --ff-only failed: ${detail}`,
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
    return {
      ok: true,
      updated: false,
      previousSha: target.localSha,
      currentSha,
      serverChanged: false,
      message: `Already up to date (${currentSha}).`,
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

  const serverChanged = changedFiles.some(
    (f) =>
      f.startsWith('server/') ||
      f.startsWith('scripts/') ||
      f === 'package.json' ||
      f === 'package-lock.json' ||
      f === 'mcp_config.json',
  );
  const rootDepsChanged = changedFiles.some(
    (f) => f === 'package.json' || f === 'package-lock.json',
  );
  const webDepsChanged = changedFiles.some(
    (f) => f === 'web/package.json' || f === 'web/package-lock.json',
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
        serverChanged,
        message: `npm run build failed: ${buildRes.stderr.trim() || buildRes.stdout.trim()}`,
      };
    }
  }

  return {
    ok: true,
    updated: true,
    previousSha: target.localSha,
    currentSha,
    serverChanged,
    message: serverChanged
      ? `Updated ${target.localSha} → ${currentSha}. Restart Worktree Review MCP server and reopen the panel to apply backend changes.`
      : `Updated ${target.localSha} → ${currentSha}. Close and reopen Worktree Review to load the latest UI.`,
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
