import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  getErrorMessage,
  isRecord,
  type PrChecksSummary,
  type PrLookupResult,
  type PrWorktreeQuery,
} from './types.js';

const execFileAsync = promisify(execFile);
const PR_CACHE_TTL_MS = 45_000;
const GH_TIMEOUT_MS = 10_000;
const GH_CONCURRENCY = 4;

interface PrCacheEntry {
  ts: number;
  value: PrLookupResult;
}

const prCache = new Map<string, PrCacheEntry>();

function summarizeChecks(rollup: unknown): PrChecksSummary {
  if (!Array.isArray(rollup) || rollup.length === 0) {
    return { total: 0, passed: 0, failed: 0, pending: 0, summary: 'none' };
  }

  let passed = 0;
  let failed = 0;
  let pending = 0;

  for (const item of rollup) {
    const rec = isRecord(item) ? item : {};
    const conclusion = typeof rec.conclusion === 'string' ? rec.conclusion.toUpperCase() : '';
    const status = typeof rec.status === 'string' ? rec.status.toUpperCase() : '';
    const state = typeof rec.state === 'string' ? rec.state.toUpperCase() : '';

    if (
      conclusion === 'SUCCESS' ||
      conclusion === 'NEUTRAL' ||
      conclusion === 'SKIPPED' ||
      state === 'SUCCESS'
    ) {
      passed++;
    } else if (
      conclusion === 'FAILURE' ||
      conclusion === 'TIMED_OUT' ||
      conclusion === 'CANCELLED' ||
      conclusion === 'ACTION_REQUIRED' ||
      conclusion === 'STARTUP_FAILURE' ||
      state === 'FAILURE' ||
      state === 'ERROR'
    ) {
      failed++;
    } else if (status === 'COMPLETED' && !conclusion) {
      passed++;
    } else {
      pending++;
    }
  }

  let summary: PrChecksSummary['summary'] = 'pending';
  if (failed > 0) summary = 'fail';
  else if (pending > 0) summary = 'pending';
  else if (passed > 0) summary = 'pass';

  return {
    total: rollup.length,
    passed,
    failed,
    pending,
    summary,
  };
}

function classifyGhError(err: unknown): PrLookupResult {
  if (isRecord(err) && err.code === 'ENOENT') {
    return { status: 'no_gh', message: 'gh CLI not installed' };
  }
  const msg =
    isRecord(err) && typeof err.stderr === 'string' && err.stderr
      ? err.stderr
      : getErrorMessage(err);
  const lower = msg.toLowerCase();
  if (lower.includes('no pull requests found')) {
    return { status: 'no_pr' };
  }
  if (
    lower.includes('gh auth login') ||
    lower.includes('not logged into') ||
    lower.includes('authentication')
  ) {
    return { status: 'unauthenticated', message: 'Run gh auth login' };
  }
  if (
    lower.includes('not a git repository') ||
    lower.includes('known github host') ||
    lower.includes('could not resolve to a repository') ||
    lower.includes('no git remotes')
  ) {
    return { status: 'not_github' };
  }
  const firstLine = msg.split('\n').find((l) => l.trim()) || 'gh pr view failed';
  return { status: 'error', message: firstLine.slice(0, 160) };
}

async function fetchSinglePr(
  worktreePath: string,
  branch: string,
  forceRefresh = false,
): Promise<PrLookupResult> {
  if (!branch || branch === '(detached)' || branch === 'HEAD' || branch === '(unknown)') {
    return { status: 'no_pr' };
  }

  const cacheKey = `${worktreePath}::${branch}`;
  const now = Date.now();
  if (!forceRefresh) {
    const cached = prCache.get(cacheKey);
    if (cached && now - cached.ts < PR_CACHE_TTL_MS) {
      return cached.value;
    }
  }

  let result: PrLookupResult;
  try {
    const fields = [
      'number',
      'title',
      'state',
      'url',
      'isDraft',
      'reviewDecision',
      'statusCheckRollup',
      'mergeable',
      'headRefName',
      'baseRefName',
      'updatedAt',
      'additions',
      'deletions',
    ].join(',');
    const { stdout } = await execFileAsync('gh', ['pr', 'view', '--json', fields], {
      cwd: worktreePath,
      timeout: GH_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
    });
    const parsed: unknown = JSON.parse(stdout);
    if (!isRecord(parsed)) {
      throw new Error('Unexpected response from gh pr view');
    }
    result = {
      status: 'ok',
      pr: {
        number: typeof parsed.number === 'number' ? parsed.number : 0,
        title: typeof parsed.title === 'string' ? parsed.title : '',
        state: typeof parsed.state === 'string' && parsed.state ? parsed.state : 'OPEN',
        url: typeof parsed.url === 'string' ? parsed.url : '',
        isDraft: Boolean(parsed.isDraft),
        reviewDecision: typeof parsed.reviewDecision === 'string' ? parsed.reviewDecision : '',
        mergeable: typeof parsed.mergeable === 'string' ? parsed.mergeable : '',
        headRefName:
          typeof parsed.headRefName === 'string' && parsed.headRefName ? parsed.headRefName : branch,
        baseRefName: typeof parsed.baseRefName === 'string' ? parsed.baseRefName : '',
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
        additions: typeof parsed.additions === 'number' ? parsed.additions : 0,
        deletions: typeof parsed.deletions === 'number' ? parsed.deletions : 0,
        checks: summarizeChecks(parsed.statusCheckRollup),
      },
    };
  } catch (err: unknown) {
    result = classifyGhError(err);
  }

  prCache.set(cacheKey, { ts: now, value: result });
  return result;
}

export async function getPrStatusForWorktrees(
  items: readonly PrWorktreeQuery[],
  forceRefresh = false,
): Promise<Record<string, PrLookupResult>> {
  const results: Record<string, PrLookupResult> = {};
  const queue: PrWorktreeQuery[] = Array.isArray(items) ? [...items] : [];

  async function worker(): Promise<void> {
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item?.worktreePath) continue;
      results[item.worktreePath] = await fetchSinglePr(
        item.worktreePath,
        item.branch || '',
        forceRefresh,
      );
    }
  }

  const workers = Array.from({ length: Math.min(GH_CONCURRENCY, Math.max(1, queue.length)) }, () =>
    worker(),
  );
  await Promise.all(workers);
  return results;
}
