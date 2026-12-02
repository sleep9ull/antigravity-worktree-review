export type DiffMode = 'uncommitted' | 'branch';
export type DiffLayout = 'stacked' | 'split';
export type WorktreeSource = 'pinned' | 'created' | 'edited' | 'command';
export type WorktreeVisibilityAction = 'unpin' | 'ignore' | 'unignore';
export type WorktreeManageAction = 'add' | WorktreeVisibilityAction;
export type FileStatusChar = 'M' | 'A' | 'D' | 'R' | 'C' | 'U';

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
  diffMode: DiffMode;
  diffLayout: DiffLayout;
  followLatest: boolean;
}

export interface UiPrefsPatch {
  diffMode?: DiffMode;
  diffLayout?: DiffLayout;
  followLatest?: boolean;
}

export interface PluginState {
  pinnedWorktrees: Record<string, string[]>;
  ignoredWorktrees: Record<string, string[]>;
  baseBranches: Record<string, string>;
  uiPrefs: UiPrefs;
}

export interface LsEnv {
  address: string;
  csrfToken: string;
  appDataDir: string;
}

export interface HookEventRecord {
  schemaVersion?: number;
  ts?: string;
  event?: string;
  convId?: string;
  tool?: string;
  kind?: string;
  paths?: string[];
  createdPaths?: string[];
  cwd?: string;
  transcriptPath?: string;
  workspacePaths?: string[];
}

export interface HookSessionFile {
  id: string;
  mtimeMs: number;
}

export interface GitCommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code?: string | number | null;
}

export interface WorktreeInfo {
  worktreePath: string;
  gitDir: string;
  gitCommonDir: string;
  isLinkedWorktree: boolean;
  repoName: string;
}

export interface BaseBranchInfo {
  baseBranch: string | null;
  mergeBase: string | null;
}

export interface LastCommitInfo {
  hash: string;
  subject: string;
  relativeTime: string;
}

export interface FileEntry {
  path: string;
  origPath: string | null;
  status: FileStatusChar;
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
  touchedInSession: boolean;
}

export interface WorktreeStatusMeta {
  sources?: WorktreeSource[];
  touchedFiles?: string[];
  preferredBaseBranch?: string;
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
  behindBase: number;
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
  sources: WorktreeSource[];
  touchedFiles: string[];
  filesTruncated?: boolean;
}

export interface FileDiffParams {
  worktreePath: string;
  filePath: string;
  mode?: DiffMode;
  staged?: boolean;
  preferredBaseBranch?: string;
}

export interface FileDiffPayload {
  patch: string;
  isBinary: boolean;
  truncated: boolean;
  absolutePath: string;
  lineCount: number;
}

export interface GitActionParams {
  worktreePath: string;
  action: GitActionType;
  filePath?: string;
  message?: string;
  includeUnstaged?: boolean;
  amend?: boolean;
  preferredBaseBranch?: string;
}

export interface GitActionResult {
  ok: boolean;
  message: string;
}

export interface WorktreeBranchList {
  worktreePath: string;
  branches: string[];
  defaultBase: string | null;
  currentBase: string | null;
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
  state: string;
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

export type PrLookupStatus = 'ok' | 'no_pr' | 'unauthenticated' | 'not_github' | 'no_gh' | 'error';

export interface PrLookupResult {
  status: PrLookupStatus;
  pr?: PrInfo;
  message?: string;
}

export interface PrWorktreeQuery {
  worktreePath: string;
  branch: string;
}

export interface SessionItem {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  runState: string;
  updatedAt: string;
  lastViewedMs: number;
  lastViewedAt: string;
  annotationMtimeNs: string;
  hasHookEvents: boolean;
  hasTranscript: boolean;
  pinnedCount: number;
}

export interface DiscoveredWorktree {
  worktreePath: string;
  repoName: string;
  isLinkedWorktree: boolean;
  sources: WorktreeSource[];
  primaryPriority: number;
  touchedFiles: string[];
}

export interface SessionTotals {
  repos: number;
  linkedWorktrees: number;
  files: number;
  added: number;
  deleted: number;
}

export interface SessionOverview {
  conversationId: string;
  diffMode: DiffMode;
  worktrees: WorktreeStatus[];
  totals: SessionTotals;
  prefs: UiPrefs;
}

export interface ActiveViewedSession {
  conversationId: string;
  lastViewedMs: number;
  annotationMtimeNs: string;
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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  if (isRecord(err) && typeof err.message === 'string') return err.message;
  return String(err);
}

export function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      out.push(item);
    }
  }
  return out;
}
