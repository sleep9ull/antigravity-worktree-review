export interface SessionItem {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  runState: string;
  updatedAt: string;
  lastViewedMs?: number;
  lastViewedAt?: string;
  annotationMtimeNs?: string;
  hasHookEvents: boolean;
  hasTranscript: boolean;
  pinnedCount: number;
}

export interface FileEntry {
  path: string;
  origPath: string | null;
  status: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  added: number;
  deleted: number;
  isBinary: boolean;
  stagedAdded?: number;
  stagedDeleted?: number;
  unstagedAdded?: number;
  unstagedDeleted?: number;
  touchedInSession?: boolean;
}

export interface LastCommitInfo {
  hash: string;
  subject: string;
  relativeTime: string;
}

export interface WorktreeStatus {
  worktreePath: string;
  repoName: string;
  isLinkedWorktree: boolean;
  exists: boolean;
  error: string | null;
  branch: string;
  headOid: string;
  upstream: string;
  ahead: number;
  behind: number;
  behindBase?: number;
  lastCommit: LastCommitInfo | null;
  baseBranch: string | null;
  mergeBase: string | null;
  branchFallback: boolean;
  totalAdded: number;
  totalDeleted: number;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  files: FileEntry[];
  sources: string[];
  touchedFiles: string[];
}

export interface PrChecksSummary {
  total: number;
  passed: number;
  failed: number;
  pending: number;
  summary: 'pass' | 'fail' | 'pending' | 'none';
}

export interface PrInfo {
  number: number;
  title: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED' | string;
  url: string;
  isDraft: boolean;
  reviewDecision: string;
  mergeable: string;
  headRefName: string;
  baseRefName: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  checks: PrChecksSummary;
}

export interface PrLookupResult {
  status: 'ok' | 'no_pr' | 'unauthenticated' | 'not_github' | 'no_gh' | 'error';
  pr?: PrInfo;
  message?: string;
}

export type GitActionType =
  | 'stage_file'
  | 'unstage_file'
  | 'stage_all'
  | 'unstage_all'
  | 'discard_file'
  | 'commit'
  | 'push'
  | 'fetch'
  | 'sync'
  | 'pull_rebase'
  | 'merge_base'
  | 'pull_base'
  | 'merge_abort'
  | 'stash'
  | 'stash_pop';

export interface UiPrefs {
  diffMode: 'uncommitted' | 'branch';
  diffLayout: 'stacked' | 'split';
  followLatest: boolean;
}

export interface SessionOverview {
  conversationId: string;
  diffMode: 'uncommitted' | 'branch';
  worktrees: WorktreeStatus[];
  totals: {
    repos: number;
    linkedWorktrees: number;
    files: number;
    added: number;
    deleted: number;
  };
  prefs: UiPrefs;
}

export interface FileDiffPayload {
  patch: string;
  isBinary: boolean;
  truncated: boolean;
  absolutePath: string;
  lineCount: number;
}

export interface ReviewComment {
  id: string;
  worktreePath: string;
  repoName: string;
  filePath: string;
  side: 'old' | 'new';
  lineNumber: number;
  lineContent: string;
  comment: string;
}

export interface StopSignal {
  conversationId: string;
  conversationStopMs: number;
  conversationStopTs: string;
  lastStopConvId: string;
  lastStopMs: number;
  lastStopTs: string;
  activeViewedConvId: string;
  activeViewedMs: number;
  activeViewedMtimeNs: string;
}

export type PluginUpdateStatus = 'up_to_date' | 'update_available' | 'unsupported' | 'error';

export interface PluginUpdateInfo {
  status: PluginUpdateStatus;
  hasUpdate: boolean;
  behindCount: number;
  currentVersion: string;
  latestVersion?: string;
  latestTag?: string;
  localSha: string;
  remoteSha: string;
  branch: string;
  remoteRef: string;
  latestCommitSubject?: string;
  dirty?: boolean;
  message?: string;
}

export interface PluginUpdateApplyResult {
  ok: boolean;
  updated: boolean;
  previousSha: string;
  currentSha: string;
  previousVersion: string;
  currentVersion: string;
  targetTag?: string;
  serverChanged: boolean;
  message: string;
}

export interface WorktreeBranchList {
  worktreePath: string;
  branches: string[];
  defaultBase: string | null;
  currentBase: string | null;
}
