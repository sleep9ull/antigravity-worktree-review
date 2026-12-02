import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  type FileDiffPayload,
  isRecord,
  type PluginUpdateApplyResult,
  type PluginUpdateInfo,
  type SessionItem,
  type SessionOverview,
  type StopSignal,
  type UiPrefs,
  type WorktreeBranchList,
  type WorktreeStatus,
} from '../server/types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(__dirname, '..', '..');
const HTML_PATH = join(PLUGIN_ROOT, 'web', 'dist', 'app.html');
const HOOK_SCRIPT = join(PLUGIN_ROOT, 'dist', 'scripts', 'track-hook.js');
const SERVER_SCRIPT = join(PLUGIN_ROOT, 'dist', 'server', 'index.js');

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test User',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test User',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim();
}

function getNested(obj: unknown, ...keys: readonly string[]): unknown {
  let cur: unknown = obj;
  for (const key of keys) {
    if (!isRecord(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

function getStructuredField(res: unknown, key: string): Record<string, unknown> {
  assert.ok(isRecord(res), 'Expected MCP response to be an object');
  const sc = res.structuredContent;
  assert.ok(isRecord(sc), 'Expected structuredContent to be an object');
  const value = sc[key];
  assert.ok(isRecord(value), `Expected structuredContent.${key} to be an object`);
  return value;
}

function getOverview(res: unknown): SessionOverview {
  const ov = getStructuredField(res, 'overview');
  assert.ok(typeof ov.conversationId === 'string', 'overview.conversationId must be a string');
  assert.ok(Array.isArray(ov.worktrees), 'overview.worktrees must be an array');
  assert.ok(isRecord(ov.totals), 'overview.totals must be an object');
  assert.ok(isRecord(ov.prefs), 'overview.prefs must be an object');
  return ov as unknown as SessionOverview;
}

function getSessionsList(res: unknown): SessionItem[] {
  assert.ok(isRecord(res), 'Expected MCP response to be an object');
  const sc = res.structuredContent;
  assert.ok(isRecord(sc) && Array.isArray(sc.sessions), 'Expected structuredContent.sessions array');
  return sc.sessions as unknown as SessionItem[];
}

function getDiffPayload(res: unknown): FileDiffPayload {
  const diff = getStructuredField(res, 'diff');
  assert.ok(typeof diff.patch === 'string', 'diff.patch must be a string');
  return diff as unknown as FileDiffPayload;
}

function getSavedPrefs(res: unknown): UiPrefs {
  const prefs = getStructuredField(res, 'prefs');
  assert.ok(typeof prefs.diffLayout === 'string', 'prefs.diffLayout must be a string');
  return prefs as unknown as UiPrefs;
}

function getUpdateInfo(res: unknown): PluginUpdateInfo {
  const update = getStructuredField(res, 'update');
  assert.ok(typeof update.status === 'string', 'update.status must be a string');
  assert.ok(typeof update.hasUpdate === 'boolean', 'update.hasUpdate must be a boolean');
  return update as unknown as PluginUpdateInfo;
}

function getUpdateApplyResult(res: unknown): PluginUpdateApplyResult {
  const result = getStructuredField(res, 'result');
  assert.ok(typeof result.ok === 'boolean', 'result.ok must be a boolean');
  assert.ok(typeof result.updated === 'boolean', 'result.updated must be a boolean');
  return result as unknown as PluginUpdateApplyResult;
}

function getStopSignal(res: unknown): StopSignal {
  const signal = getStructuredField(res, 'signal');
  assert.ok(typeof signal.conversationId === 'string', 'signal.conversationId must be a string');
  assert.ok(typeof signal.conversationStopMs === 'number', 'signal.conversationStopMs must be a number');
  assert.ok(typeof signal.lastStopMs === 'number', 'signal.lastStopMs must be a number');
  assert.ok(typeof signal.activeViewedConvId === 'string', 'signal.activeViewedConvId must be a string');
  assert.ok(typeof signal.activeViewedMs === 'number', 'signal.activeViewedMs must be a number');
  return signal as unknown as StopSignal;
}

function getBranchList(res: unknown): WorktreeBranchList {
  const list = getStructuredField(res, 'branchList');
  assert.ok(typeof list.worktreePath === 'string', 'branchList.worktreePath must be a string');
  assert.ok(Array.isArray(list.branches), 'branchList.branches must be an array');
  return list as unknown as WorktreeBranchList;
}

function firstText(res: unknown): string {
  if (!isRecord(res) || !Array.isArray(res.content) || res.content.length === 0) return '';
  const first = res.content[0];
  return isRecord(first) && typeof first.text === 'string' ? first.text : '';
}

function isToolError(res: unknown): boolean {
  return isRecord(res) && Boolean(res.isError);
}

function findWt(worktrees: readonly WorktreeStatus[], worktreePath: string): WorktreeStatus | undefined {
  return worktrees.find((w) => w.worktreePath === worktreePath);
}

function requireWt(worktrees: readonly WorktreeStatus[], worktreePath: string): WorktreeStatus {
  const wt = findWt(worktrees, worktreePath);
  assert.ok(wt, `Expected worktree ${worktreePath} to be present`);
  return wt;
}

async function run(): Promise<void> {
  const tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-review-test-')));
  const dataDir = join(tmpRoot, 'plugin-data');
  const appDataDir = join(tmpRoot, 'app-data');
  const configDir = join(tmpRoot, 'config');
  const repoA = join(tmpRoot, 'repos', 'repo-a');
  const repoBMain = join(tmpRoot, 'repos', 'repo-b');
  const repoBCustomWt = join(tmpRoot, 'custom-wt-zone', 'wt-feature-b');
  const repoCMain = join(tmpRoot, 'repos', 'repo-c');
  const repoCAgyWt = join(tmpRoot, '.gemini', 'antigravity', 'worktrees', 'repo-c', 'feat-wt');
  const repoDMain = join(tmpRoot, 'repos', 'repo-d');
  const repoDNativeWt = join(tmpRoot, '.gemini', 'antigravity', 'worktrees', 'repo-d', 'native-wt');
  const repoInspected = join(tmpRoot, 'repos', 'repo-inspected');
  const repoCmdWrite = join(tmpRoot, 'repos', 'repo-cmd-write');
  const repoUnrelated = join(tmpRoot, 'repos', 'repo-unrelated');
  const noiseBrainDir = join(tmpRoot, '.gemini', 'antigravity', 'brain', 'noise-repo');
  const convId = '11111111-2222-3333-4444-555555555555';

  let client: Client | undefined;
  try {
    // 1. Verify built HTML bundle
    assert.ok(existsSync(HTML_PATH), `Built HTML missing at ${HTML_PATH}`);
    const htmlContent = readFileSync(HTML_PATH, 'utf8');
    const htmlBytes = Buffer.byteLength(htmlContent, 'utf8');
    assert.ok(
      htmlBytes > 1000 && htmlBytes < 10 * 1024 * 1024,
      `Unexpected HTML size: ${htmlBytes}`,
    );
    assert.ok(!/<script[^>]+src=["']https?:/i.test(htmlContent), 'HTML must not contain external script src');
    assert.ok(!/<link[^>]+href=["']https?:/i.test(htmlContent), 'HTML must not contain external link href');
    console.log(
      `[ok] web/dist/app.html verified (${(htmlBytes / 1024).toFixed(1)} KB, zero external CDN refs)`,
    );

    // 2. Setup real multi-repo + non-standard linked worktree fixture
    mkdirSync(repoA, { recursive: true });
    git(repoA, ['init', '-b', 'main']);
    writeFileSync(join(repoA, 'README.md'), '# Repo A\nline 2\n');
    writeFileSync(join(repoA, 'app.ts'), 'export const a = 1;\n');
    git(repoA, ['add', '-A']);
    git(repoA, ['commit', '-m', 'init repo-a']);
    git(repoA, ['checkout', '-b', 'feat/multi']);
    writeFileSync(join(repoA, 'committed-on-branch.ts'), 'export const branchOnly = true;\n');
    git(repoA, ['add', 'committed-on-branch.ts']);
    git(repoA, ['commit', '-m', 'branch commit']);
    // Staged + unstaged + untracked UTF-8/space filename
    writeFileSync(join(repoA, 'app.ts'), 'export const a = 2;\nexport const b = 3;\n');
    git(repoA, ['add', 'app.ts']);
    writeFileSync(join(repoA, 'app.ts'), 'export const a = 2;\nexport const b = 4;\n');
    writeFileSync(join(repoA, '测试 文件.txt'), 'hello\nworld\n');

    mkdirSync(repoBMain, { recursive: true });
    git(repoBMain, ['init', '-b', 'main']);
    writeFileSync(join(repoBMain, 'index.js'), 'console.log("b");\n');
    git(repoBMain, ['add', '-A']);
    git(repoBMain, ['commit', '-m', 'init repo-b']);
    mkdirSync(dirname(repoBCustomWt), { recursive: true });
    git(repoBMain, ['worktree', 'add', '-b', 'wt-custom', repoBCustomWt]);
    writeFileSync(
      join(repoBCustomWt, 'index.js'),
      'console.log("b modified in custom wt");\nconsole.log("extra");\n',
    );
    writeFileSync(join(repoBCustomWt, 'new-in-wt.ts'), 'export const x = 42;\n');

    mkdirSync(repoCMain, { recursive: true });
    git(repoCMain, ['init', '-b', 'main']);
    writeFileSync(join(repoCMain, 'c.txt'), 'c init\n');
    git(repoCMain, ['add', '-A']);
    git(repoCMain, ['commit', '-m', 'init repo-c']);
    mkdirSync(dirname(repoCAgyWt), { recursive: true });
    git(repoCMain, ['worktree', 'add', '-b', 'feat-wt', repoCAgyWt]);
    writeFileSync(join(repoCAgyWt, 'c.txt'), 'c modified in agy worktree\n');

    // Untouched sibling repo in project workspacePaths must not leak into session worktrees
    mkdirSync(repoUnrelated, { recursive: true });
    git(repoUnrelated, ['init', '-b', 'main']);
    writeFileSync(join(repoUnrelated, 'u.txt'), 'untouched\n');
    git(repoUnrelated, ['add', '-A']);
    git(repoUnrelated, ['commit', '-m', 'init repo-unrelated']);

    // Native Antigravity linked worktree (in conversation_summaries.workspace_uris, zero file edits)
    mkdirSync(repoDMain, { recursive: true });
    git(repoDMain, ['init', '-b', 'main']);
    writeFileSync(join(repoDMain, 'd.txt'), 'd init\n');
    git(repoDMain, ['add', '-A']);
    git(repoDMain, ['commit', '-m', 'init repo-d']);
    mkdirSync(dirname(repoDNativeWt), { recursive: true });
    git(repoDMain, ['worktree', 'add', '-b', 'native-wt', repoDNativeWt]);

    // Inspected-only repo (mentioned in USER_INPUT, read_file, and read-only git status shell loop) must NOT leak
    mkdirSync(repoInspected, { recursive: true });
    git(repoInspected, ['init', '-b', 'main']);
    writeFileSync(join(repoInspected, 'inspect.ts'), 'export const readonly = true;\n');
    git(repoInspected, ['add', '-A']);
    git(repoInspected, ['commit', '-m', 'init repo-inspected']);

    // Repo mutated only via shell write command (cd && git commit) MUST be discovered with source=command
    mkdirSync(repoCmdWrite, { recursive: true });
    git(repoCmdWrite, ['init', '-b', 'main']);
    writeFileSync(join(repoCmdWrite, 'cmd.ts'), 'export const cmd = 1;\n');
    git(repoCmdWrite, ['add', '-A']);
    git(repoCmdWrite, ['commit', '-m', 'init repo-cmd-write']);

    // Noise git repo under .gemini/antigravity/brain/ must remain ignored
    mkdirSync(noiseBrainDir, { recursive: true });
    git(noiseBrainDir, ['init', '-b', 'main']);
    writeFileSync(join(noiseBrainDir, 'noise.txt'), 'ignore me\n');

    // 3. Test dist/scripts/track-hook.js stdin/stdout contract & speed
    const hookPayload1 = {
      conversationId: convId,
      hookEventName: 'SessionStart',
      workspacePaths: [repoA, repoUnrelated],
      cwd: repoA,
    };
    const t0 = Date.now();
    const out1 = execFileSync('node', [HOOK_SCRIPT], {
      input: JSON.stringify(hookPayload1),
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: dataDir, ANTIGRAVITY_APP_DATA_DIR: appDataDir },
    });
    assert.equal(out1.trim(), '{}');

    const hookPayload2 = {
      conversationId: convId,
      hookEventName: 'PostToolUse',
      workspacePaths: [repoA, repoUnrelated],
      cwd: repoA,
      toolCall: {
        id: 'tc_1',
        name: 'edit_file',
        args: { Path: join(repoA, 'app.ts') },
      },
    };
    const out2 = execFileSync('node', [HOOK_SCRIPT], {
      input: JSON.stringify(hookPayload2),
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: dataDir, ANTIGRAVITY_APP_DATA_DIR: appDataDir },
    });
    assert.equal(out2.trim(), '{}');
    const hookElapsed = Date.now() - t0;
    assert.ok(existsSync(join(dataDir, 'hooks', `${convId}.jsonl`)), 'Hook JSONL was not created');
    console.log(`[ok] track-hook.js verified (2 invocations in ${hookElapsed}ms)`);

    // 4. Create transcript.jsonl with Antigravity's double-JSON-encoded args pointing to repoBCustomWt
    const logsDir = join(appDataDir, 'brain', convId, '.system_generated', 'logs');
    mkdirSync(logsDir, { recursive: true });
    const transcriptLines = [
      JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        content: `<USER_REQUEST>\nPlease check ${repoBCustomWt}, ${repoA}, and inspect ${repoInspected}\n</USER_REQUEST>`,
      }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        tool_calls: [
          {
            name: 'read_file',
            args: {
              Path: JSON.stringify(join(repoInspected, 'inspect.ts')),
            },
          },
          {
            name: 'write_file',
            args: {
              Path: JSON.stringify(join(repoBCustomWt, 'new-in-wt.ts')),
            },
          },
          {
            name: 'run_command',
            args: {
              CommandLine: JSON.stringify(
                `for d in "${repoInspected}" "${repoUnrelated}"; do git -C "$d" rev-parse --show-toplevel && git -C "$d" status; done`,
              ),
            },
          },
          {
            name: 'run_command',
            args: {
              CommandLine: JSON.stringify(`git -C "${repoBCustomWt}" status`),
            },
          },
          {
            name: 'run_command',
            args: {
              CommandLine: JSON.stringify(`cd "${repoCmdWrite}" && git commit --allow-empty -m "shell write"`),
            },
          },
          {
            name: 'run_command',
            args: {
              CommandLine: JSON.stringify(
                `git -C "${repoCMain}" worktree add -b feat-wt "../../.gemini/antigravity/worktrees/repo-c/feat-wt" && cat "${join(noiseBrainDir, 'noise.txt')}"`,
              ),
            },
          },
        ],
      }),
    ];
    writeFileSync(join(logsDir, 'transcript.jsonl'), transcriptLines.join('\n') + '\n', 'utf8');

    // Seed project metadata, conversation_summaries.db, and annotations (*.pbtxt)
    const demoProjId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const convOtherRunning = '99999999-8888-7777-6666-555555555555';
    const sideQuestionId = '77777777-6666-5555-4444-333333333333';
    mkdirSync(join(configDir, 'projects'), { recursive: true });
    writeFileSync(
      join(configDir, 'projects', `${demoProjId}.json`),
      JSON.stringify({ id: demoProjId, name: 'DemoProject' }),
    );
    const db = new DatabaseSync(join(appDataDir, 'conversation_summaries.db'));
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT "",
        workspace_uris TEXT NOT NULL DEFAULT "[]",
        project_id TEXT NOT NULL DEFAULT "",
        parent_conversation_id TEXT NOT NULL DEFAULT "",
        status TEXT NOT NULL DEFAULT "",
        last_modified_time DATETIME NOT NULL
      );
    `);
    const insertRow = db.prepare(
      `INSERT INTO conversation_summaries (conversation_id, title, workspace_uris, project_id, parent_conversation_id, status, last_modified_time)
       VALUES (?, ?, ?, ?, '', ?, ?)`,
    );
    const convUris = JSON.stringify([
      pathToFileURL(repoDNativeWt).href,
      pathToFileURL(repoUnrelated).href,
    ]);
    insertRow.run(
      convId,
      'Polish Onboarding Flow',
      convUris,
      demoProjId,
      'CASCADE_RUN_STATUS_IDLE',
      '2026-11-28 00:00:00+00:00',
    );
    insertRow.run(
      convOtherRunning,
      'Background Running Session',
      '[]',
      demoProjId,
      'CASCADE_RUN_STATUS_RUNNING',
      '2026-11-28 02:00:00+00:00',
    );
    insertRow.run(
      sideQuestionId,
      'Side Question Tab',
      '[]',
      demoProjId,
      'CASCADE_RUN_STATUS_IDLE',
      '2026-11-28 01:00:00+00:00',
    );
    db.close();

    const annDir = join(appDataDir, 'annotations');
    mkdirSync(annDir, { recursive: true });
    const convAnnPath = join(annDir, `${convId}.pbtxt`);
    const otherAnnPath = join(annDir, `${convOtherRunning}.pbtxt`);
    writeFileSync(
      convAnnPath,
      `title:"Polish Onboarding Flow"  last_user_view_time:{seconds:1795823000  nanos:500000000}  side_question_cascade_ids:"${sideQuestionId}"  plan_execute:true`,
    );
    writeFileSync(
      otherAnnPath,
      `title:"Background Running Session"  last_user_view_time:{seconds:1795823000  nanos:500000000}  plan_execute:true`,
    );
    const nowSec = Date.now() / 1000;
    utimesSync(otherAnnPath, nowSec - 5, nowSec - 5);
    utimesSync(convAnnPath, nowSec, nowSec);

    // Setup isolated bare remote + upstream + plugin clone to test app_check_update / app_apply_update
    const pluginRemote = join(tmpRoot, 'plugin-remote.git');
    const pluginUpstream = join(tmpRoot, 'plugin-upstream');
    const pluginClone = join(tmpRoot, 'plugin-clone');
    git(tmpRoot, ['init', '--bare', '-b', 'main', pluginRemote]);
    mkdirSync(pluginUpstream, { recursive: true });
    git(pluginUpstream, ['init', '-b', 'main']);
    writeFileSync(
      join(pluginUpstream, 'package.json'),
      JSON.stringify({
        name: 'plugin-test',
        version: '0.1.0',
        scripts: {
          build: `node -e "require('node:fs').writeFileSync('built.marker', 'ok')"`,
        },
      }),
    );
    git(pluginUpstream, ['add', '-A']);
    git(pluginUpstream, ['commit', '-m', 'init plugin']);
    git(pluginUpstream, ['tag', '-a', 'v0.1.0', '-m', 'Release v0.1.0']);
    git(pluginUpstream, ['remote', 'add', 'origin', pluginRemote]);
    git(pluginUpstream, ['push', '-u', 'origin', 'main']);
    git(pluginUpstream, ['push', 'origin', 'v0.1.0']);
    git(tmpRoot, ['clone', pluginRemote, pluginClone]);

    // 5. Connect real MCP Client over stdio to dist/server/index.js
    const transport = new StdioClientTransport({
      command: 'node',
      args: [
        SERVER_SCRIPT,
        `--data-dir=${dataDir}`,
        `--html=${HTML_PATH}`,
        `--plugin-root=${pluginClone}`,
      ],
      env: {
        ...process.env,
        PLUGIN_DATA: dataDir,
        ANTIGRAVITY_APP_DATA_DIR: appDataDir,
        ANTIGRAVITY_CONFIG_DIR: configDir,
        ANTIGRAVITY_LS_ADDRESS: '',
        ANTIGRAVITY_CSRF_TOKEN: '',
      },
    });
    client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });
    await client.connect(transport);

    const caps = client.getServerCapabilities();
    assert.ok(caps?.tools, 'Server must advertise tools capability');
    assert.ok(caps?.resources, 'Server must advertise resources capability');

    const toolsRes = await client.listTools();
    const openTool = toolsRes.tools.find((t) => t.name === 'open_worktree_review');
    assert.ok(openTool, 'open_worktree_review missing from tools/list');
    assert.equal(getNested(openTool._meta, 'ui', 'resourceUri'), 'ui://worktree-review/app.html');
    const entrypoints = getNested(openTool._meta, 'com.google.antigravity/ui', 'entrypoints');
    assert.ok(Array.isArray(entrypoints) && isRecord(entrypoints[0]));
    assert.equal(entrypoints[0].type, 'aux_pane');
    const appOverviewTool = toolsRes.tools.find((t) => t.name === 'app_get_session_overview');
    assert.deepEqual(getNested(appOverviewTool?._meta, 'ui', 'visibility'), ['app']);
    const stopSignalTool = toolsRes.tools.find((t) => t.name === 'app_get_stop_signal');
    assert.ok(stopSignalTool, 'app_get_stop_signal missing from tools/list');
    assert.deepEqual(getNested(stopSignalTool?._meta, 'ui', 'visibility'), ['app']);
    const listBranchesTool = toolsRes.tools.find((t) => t.name === 'app_list_branches');
    assert.ok(listBranchesTool, 'app_list_branches missing from tools/list');
    assert.deepEqual(getNested(listBranchesTool?._meta, 'ui', 'visibility'), ['app']);
    const setBaseTool = toolsRes.tools.find((t) => t.name === 'app_set_base_branch');
    assert.ok(setBaseTool, 'app_set_base_branch missing from tools/list');
    assert.deepEqual(getNested(setBaseTool?._meta, 'ui', 'visibility'), ['app']);
    console.log(`[ok] MCP tools/list metadata verified (${toolsRes.tools.length} tools)`);

    const resRead = await client.readResource({ uri: 'ui://worktree-review/app.html' });
    const firstResource = resRead.contents[0];
    assert.ok(firstResource, 'Expected resource content');
    assert.equal(firstResource.mimeType, 'text/html;profile=mcp-app');
    assert.ok('text' in firstResource && typeof firstResource.text === 'string');
    assert.ok(
      firstResource.text.includes('<!doctype html>') || firstResource.text.includes('<html'),
    );
    console.log('[ok] MCP resources/read ui://worktree-review/app.html verified');

    // Manual launch with empty {} must select most recently viewed session (convId)
    const emptyLaunch = await client.callTool({ name: 'open_worktree_review', arguments: {} });
    assert.ok(!isToolError(emptyLaunch), 'open_worktree_review({}) must succeed');
    const emptyOverview = getOverview(emptyLaunch);
    assert.equal(
      emptyOverview.conversationId,
      convId,
      'open_worktree_review({}) must auto-select the most recently viewed session',
    );
    assert.ok(emptyOverview.worktrees.length >= 2, 'Expected >=2 worktrees on auto-selected session');

    // Session list returns authoritative title + projectName and excludes /btw side-questions
    const sessionsRes = await client.callTool({ name: 'app_list_sessions', arguments: { limit: 20 } });
    const sessionsList = getSessionsList(sessionsRes);
    const testSession = sessionsList.find((s) => s.id === convId);
    const sideQuestionSession = sessionsList.find((s) => s.id === sideQuestionId);
    assert.equal(testSession?.title, 'Polish Onboarding Flow');
    assert.equal(testSession?.projectName, 'DemoProject');
    assert.equal(sideQuestionSession, undefined, 'Side question IDs must be filtered from session list');
    console.log('[ok] Session name, project grouping, side-question filtering, and active-view selection verified');

    // Explicit session inspection (uncommitted)
    const ovRes = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId, diffMode: 'uncommitted', forceRescan: true },
    });
    const ov = getOverview(ovRes);
    assert.equal(ov.totals.repos, 5, `Expected 5 worktrees, got ${ov.totals.repos}`);
    const wtA = requireWt(ov.worktrees, repoA);
    const wtB = requireWt(ov.worktrees, repoBCustomWt);
    const wtC = requireWt(ov.worktrees, repoCAgyWt);
    const wtD = requireWt(ov.worktrees, repoDNativeWt);
    const wtCmd = requireWt(ov.worktrees, repoCmdWrite);
    assert.equal(
      findWt(ov.worktrees, repoCMain),
      undefined,
      'Unedited main checkout for repo-c must be suppressed when linked worktree is present',
    );
    assert.equal(
      findWt(ov.worktrees, repoInspected),
      undefined,
      'Read-only inspected/mentioned repo must not leak into session worktrees',
    );
    assert.equal(
      findWt(ov.worktrees, repoUnrelated),
      undefined,
      'Untouched sibling/non-WT repo in workspacePaths or workspace_uris must not leak',
    );
    assert.equal(
      findWt(ov.worktrees, noiseBrainDir),
      undefined,
      'Repos under .gemini/antigravity/brain/ must remain ignored',
    );
    assert.ok(wtC.sources.includes('created'), 'git worktree add target must have created source');
    assert.ok(wtD.sources.includes('created'), 'Native workspace_uris linked worktree must have created source');
    assert.ok(wtCmd.sources.includes('command'), 'Mutating shell command repo must have command source');
    assert.equal(wtA.isLinkedWorktree, false);
    assert.equal(wtB.isLinkedWorktree, true);
    assert.equal(wtC.isLinkedWorktree, true);
    assert.equal(wtB.repoName, 'repo-b');
    assert.equal(wtC.repoName, 'repo-c');
    assert.equal(wtA.baseBranch, 'main', 'baseBranch must be populated even in uncommitted diffMode');
    assert.ok(wtA.files.some((f) => f.path === '测试 文件.txt'), 'UTF-8 filename with space must parse cleanly');
    assert.ok(wtB.touchedFiles.includes('new-in-wt.ts'), 'Double-encoded transcript args must detect touchedFiles');
    console.log(
      `[ok] Worktree discovery & git status verified (+${ov.totals.added} -${ov.totals.deleted} across ${ov.totals.repos} repos)`,
    );

    // Branch diff mode
    const branchOvRes = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId, diffMode: 'branch' },
    });
    const branchWtA = requireWt(getOverview(branchOvRes).worktrees, repoA);
    assert.ok(
      branchWtA.files.some((f) => f.path === 'committed-on-branch.ts'),
      'Branch diff mode must include committed-on-branch.ts vs main',
    );
    console.log('[ok] Branch diff mode verified');

    // Diff retrieval (modified + untracked)
    const diffMod = await client.callTool({
      name: 'app_get_file_diff',
      arguments: { worktreePath: repoBCustomWt, filePath: 'index.js', mode: 'uncommitted', staged: false },
    });
    assert.ok(getDiffPayload(diffMod).patch.includes('+console.log("extra");'));
    const diffUntracked = await client.callTool({
      name: 'app_get_file_diff',
      arguments: {
        worktreePath: repoBCustomWt,
        filePath: 'new-in-wt.ts',
        mode: 'uncommitted',
        staged: false,
      },
    });
    assert.ok(getDiffPayload(diffUntracked).patch.includes('+export const x = 42;'));
    console.log('[ok] File diff retrieval (modified + untracked) verified');

    // Git actions: stage_all + commit
    const stageRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'stage_all' },
    });
    assert.ok(!isToolError(stageRes));
    const commitRes = await client.callTool({
      name: 'app_git_action',
      arguments: {
        worktreePath: repoBCustomWt,
        action: 'commit',
        message: 'test commit in custom worktree',
      },
    });
    assert.ok(!isToolError(commitRes));
    const postCommitOv = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId, diffMode: 'uncommitted' },
    });
    const postWtB = requireWt(getOverview(postCommitOv).worktrees, repoBCustomWt);
    assert.equal(postWtB.files.length, 0, 'Custom worktree should be clean after commit');
    assert.equal(postWtB.lastCommit?.subject, 'test commit in custom worktree');
    console.log('[ok] Git actions (stage_all + commit) verified');

    // Git actions: sync (no upstream), push, merge_base, pull_rebase, stash & stash_pop
    const noUpSync = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'sync' },
    });
    assert.ok(!isToolError(noUpSync), 'sync without upstream should succeed with fetch summary');
    assert.ok(
      firstText(noUpSync).includes('no upstream'),
      `Unexpected no-upstream sync message: ${firstText(noUpSync)}`,
    );

    // Setup bare remote and test push + sync (pull ff + push) + pull_rebase + merge_base
    const repoBRemote = join(tmpRoot, 'remote-b.git');
    git(tmpRoot, ['init', '--bare', '-b', 'main', repoBRemote]);
    git(repoBMain, ['config', 'user.name', 'Test User']);
    git(repoBMain, ['config', 'user.email', 'test@example.com']);
    git(repoBMain, ['remote', 'add', 'origin', repoBRemote]);
    git(repoBMain, ['push', '-u', 'origin', 'main']);

    // Commit on main & push to origin/main, then merge_base into custom worktree
    writeFileSync(join(repoBMain, 'from-main.txt'), 'main update\n');
    git(repoBMain, ['add', 'from-main.txt']);
    git(repoBMain, ['commit', '-m', 'advance main']);
    git(repoBMain, ['push', 'origin', 'main']);

    const mergeBaseRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'merge_base' },
    });
    assert.ok(!isToolError(mergeBaseRes), `merge_base failed: ${firstText(mergeBaseRes)}`);
    assert.ok(existsSync(join(repoBCustomWt, 'from-main.txt')), 'merge_base must bring main changes into branch');

    // Push custom worktree branch (sets upstream) & test sync pull/push + pull_rebase
    const pushWtRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'push' },
    });
    assert.ok(!isToolError(pushWtRes), `push failed: ${firstText(pushWtRes)}`);

    const repoBClone = join(tmpRoot, 'clone-b');
    git(tmpRoot, ['clone', '-b', 'wt-custom', repoBRemote, repoBClone]);
    git(repoBClone, ['config', 'user.name', 'Other Dev']);
    git(repoBClone, ['config', 'user.email', 'other@example.com']);
    writeFileSync(join(repoBClone, 'remote-ff.txt'), 'from remote ff\n');
    git(repoBClone, ['add', 'remote-ff.txt']);
    git(repoBClone, ['commit', '-m', 'remote ff commit']);
    git(repoBClone, ['push', 'origin', 'wt-custom']);

    const syncPullRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'sync' },
    });
    assert.ok(!isToolError(syncPullRes), `sync pull failed: ${firstText(syncPullRes)}`);
    assert.ok(existsSync(join(repoBCustomWt, 'remote-ff.txt')), 'sync must ff-pull remote commit');

    // Test sync when ahead
    writeFileSync(join(repoBCustomWt, 'local-ahead.txt'), 'local ahead\n');
    git(repoBCustomWt, ['add', 'local-ahead.txt']);
    git(repoBCustomWt, ['commit', '-m', 'local ahead commit']);
    const syncPushRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'sync' },
    });
    assert.ok(!isToolError(syncPushRes), `sync push failed: ${firstText(syncPushRes)}`);
    git(repoBClone, ['pull', '--ff-only']);
    assert.ok(existsSync(join(repoBClone, 'local-ahead.txt')), 'sync must push local commit to remote');

    // Diverge both sides and test pull_rebase
    writeFileSync(join(repoBClone, 'remote-rebase.txt'), 'remote rebase\n');
    git(repoBClone, ['add', 'remote-rebase.txt']);
    git(repoBClone, ['commit', '-m', 'remote rebase commit']);
    git(repoBClone, ['push', 'origin', 'wt-custom']);

    writeFileSync(join(repoBCustomWt, 'local-rebase.txt'), 'local rebase\n');
    git(repoBCustomWt, ['add', 'local-rebase.txt']);
    git(repoBCustomWt, ['commit', '-m', 'local rebase commit']);

    const rebaseRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'pull_rebase' },
    });
    assert.ok(!isToolError(rebaseRes), `pull_rebase failed: ${firstText(rebaseRes)}`);
    assert.ok(existsSync(join(repoBCustomWt, 'remote-rebase.txt')), 'pull_rebase must bring remote commit');
    assert.ok(existsSync(join(repoBCustomWt, 'local-rebase.txt')), 'pull_rebase must keep local commit');

    // Stash & stash_pop (including untracked file) on repoCAgyWt
    writeFileSync(join(repoCAgyWt, 'untracked-stash.txt'), 'temp untracked\n');
    const stashRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoCAgyWt, action: 'stash' },
    });
    assert.ok(!isToolError(stashRes), `stash failed: ${firstText(stashRes)}`);
    assert.ok(!existsSync(join(repoCAgyWt, 'untracked-stash.txt')), 'stash must include untracked files');

    const popRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoCAgyWt, action: 'stash_pop' },
    });
    assert.ok(!isToolError(popRes), `stash_pop failed: ${firstText(popRes)}`);
    assert.ok(existsSync(join(repoCAgyWt, 'untracked-stash.txt')), 'stash_pop must restore untracked file');
    console.log('[ok] Git actions (sync, push, pull_rebase, merge_base, stash, stash_pop) verified');

    // One-way pull_base from origin/main (must pull without pushing local ahead commits) + conflict & merge_abort
    writeFileSync(join(repoBCustomWt, 'local-unpushed-only.txt'), 'stay local\n');
    git(repoBCustomWt, ['add', 'local-unpushed-only.txt']);
    git(repoBCustomWt, ['commit', '-m', 'local unpushed commit']);

    writeFileSync(join(repoBMain, 'from-main-pull.txt'), 'pull base line\n');
    git(repoBMain, ['add', 'from-main-pull.txt']);
    git(repoBMain, ['commit', '-m', 'advance main for pull_base']);
    git(repoBMain, ['push', 'origin', 'main']);

    const prePullOv = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId, diffMode: 'uncommitted' },
    });
    const prePullWtB = requireWt(getOverview(prePullOv).worktrees, repoBCustomWt);
    assert.equal(prePullWtB.behindBase, 1, 'behindBase must reflect commits behind origin/main');

    const pullBaseRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'pull_base' },
    });
    assert.ok(!isToolError(pullBaseRes), `pull_base failed: ${firstText(pullBaseRes)}`);
    assert.ok(
      existsSync(join(repoBCustomWt, 'from-main-pull.txt')),
      'pull_base must merge origin/main into worktree',
    );
    git(repoBClone, ['pull', '--ff-only']);
    assert.ok(
      !existsSync(join(repoBClone, 'local-unpushed-only.txt')),
      'pull_base must not push local commits to remote',
    );

    // Seed shared file cleanly, then create conflict on both origin/main and wt-custom
    writeFileSync(join(repoBMain, 'shared-conflict.txt'), 'base content\n');
    git(repoBMain, ['add', 'shared-conflict.txt']);
    git(repoBMain, ['commit', '-m', 'add shared-conflict base']);
    git(repoBMain, ['push', 'origin', 'main']);

    const seedPullRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'pull_base' },
    });
    assert.ok(!isToolError(seedPullRes));

    writeFileSync(join(repoBMain, 'shared-conflict.txt'), 'main side edit\n');
    git(repoBMain, ['add', 'shared-conflict.txt']);
    git(repoBMain, ['commit', '-m', 'conflicting main change']);
    git(repoBMain, ['push', 'origin', 'main']);

    writeFileSync(join(repoBCustomWt, 'shared-conflict.txt'), 'worktree side edit\n');
    git(repoBCustomWt, ['add', 'shared-conflict.txt']);
    git(repoBCustomWt, ['commit', '-m', 'conflicting wt change']);

    const conflictPullRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'pull_base' },
    });
    assert.equal(isToolError(conflictPullRes), true, 'pull_base with conflicts must report an error');
    assert.ok(
      firstText(conflictPullRes).includes('Merge conflicts pulling origin/main'),
      `Unexpected conflict message: ${firstText(conflictPullRes)}`,
    );

    const conflictOv = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId, diffMode: 'uncommitted' },
    });
    const conflictWtB = requireWt(getOverview(conflictOv).worktrees, repoBCustomWt);
    assert.ok(
      conflictWtB.files.some((f) => f.path === 'shared-conflict.txt' && f.conflicted === true),
      'Session overview must surface conflicted file after failed pull_base',
    );

    const abortMergeRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'merge_abort' },
    });
    assert.ok(!isToolError(abortMergeRes), `merge_abort failed: ${firstText(abortMergeRes)}`);
    const afterAbortOv = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId, diffMode: 'uncommitted' },
    });
    const afterAbortWtB = requireWt(getOverview(afterAbortOv).worktrees, repoBCustomWt);
    assert.equal(afterAbortWtB.files.length, 0, 'Worktree must be clean after merge_abort');
    assert.equal(
      readFileSync(join(repoBCustomWt, 'shared-conflict.txt'), 'utf8'),
      'worktree side edit\n',
    );
    console.log('[ok] Git actions (pull_base one-way + conflict surfacing + merge_abort) verified');

    // Per-worktree base branch listing, selection, and branch diff alignment
    git(repoBMain, ['checkout', '-b', 'feat/3.1.0']);
    writeFileSync(join(repoBMain, 'feat-310.txt'), 'feature 3.1.0\n');
    git(repoBMain, ['add', 'feat-310.txt']);
    git(repoBMain, ['commit', '-m', 'add feat 3.1.0 commit']);
    git(repoBMain, ['push', 'origin', 'feat/3.1.0']);
    git(repoBMain, ['checkout', 'main']);

    const fetchRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'fetch' },
    });
    assert.ok(!isToolError(fetchRes), `fetch before branch list failed: ${firstText(fetchRes)}`);

    const branchesRes = await client.callTool({
      name: 'app_list_branches',
      arguments: { worktreePath: repoBCustomWt },
    });
    const branchList = getBranchList(branchesRes);
    assert.equal(branchList.defaultBase, 'origin/main');
    assert.equal(branchList.currentBase, null);
    assert.ok(
      branchList.branches.includes('origin/feat/3.1.0'),
      'app_list_branches must list origin/feat/3.1.0',
    );

    const invalidBaseRes = await client.callTool({
      name: 'app_set_base_branch',
      arguments: { worktreePath: repoBCustomWt, baseBranch: 'origin/does-not-exist' },
    });
    assert.equal(isToolError(invalidBaseRes), true, 'Invalid base branch ref must fail');

    const setBaseRes = await client.callTool({
      name: 'app_set_base_branch',
      arguments: { worktreePath: repoBCustomWt, baseBranch: 'origin/feat/3.1.0' },
    });
    assert.ok(!isToolError(setBaseRes), `set base branch failed: ${firstText(setBaseRes)}`);

    const customBaseOv = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId, diffMode: 'branch' },
    });
    const customBaseWtB = requireWt(getOverview(customBaseOv).worktrees, repoBCustomWt);
    assert.equal(customBaseWtB.baseBranch, 'origin/feat/3.1.0');
    assert.equal(
      customBaseWtB.behindBase,
      2,
      'behindBase must reflect commits behind selected origin/feat/3.1.0',
    );
    assert.ok(
      !customBaseWtB.files.some((f) => f.path === 'feat-310.txt'),
      'Branch diff against origin/feat/3.1.0 must compare against merge-base',
    );

    const resetBaseRes = await client.callTool({
      name: 'app_set_base_branch',
      arguments: { worktreePath: repoBCustomWt, baseBranch: null },
    });
    assert.ok(!isToolError(resetBaseRes), `reset base branch failed: ${firstText(resetBaseRes)}`);

    const resetBaseOv = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId, diffMode: 'branch' },
    });
    const resetBaseWtB = requireWt(getOverview(resetBaseOv).worktrees, repoBCustomWt);
    assert.equal(resetBaseWtB.baseBranch, 'origin/main');
    console.log('[ok] Per-worktree base branch listing, selection, and branch diff alignment verified');

    // Ignore / pin / prefs management
    await client.callTool({
      name: 'app_manage_worktree',
      arguments: { conversationId: convId, action: 'ignore', path: repoBCustomWt },
    });
    const afterIgnore = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId },
    });
    assert.equal(getOverview(afterIgnore).totals.repos, 4);

    await client.callTool({
      name: 'app_manage_worktree',
      arguments: { conversationId: convId, action: 'add', path: repoBCustomWt },
    });
    const afterPin = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId },
    });
    assert.equal(getOverview(afterPin).totals.repos, 5);

    const prefsRes = await client.callTool({
      name: 'app_save_prefs',
      arguments: { diffLayout: 'split', followLatest: false },
    });
    const savedPrefs = getSavedPrefs(prefsRes);
    assert.equal(savedPrefs.diffLayout, 'split');
    assert.equal(savedPrefs.followLatest, false);
    console.log('[ok] Worktree pin/ignore & preference persistence verified');

    // Conversation Stop hook signal & MCP polling endpoint
    const beforeStopRes = await client.callTool({
      name: 'app_get_stop_signal',
      arguments: { conversationId: convId },
    });
    const beforeStop = getStopSignal(beforeStopRes);
    assert.equal(beforeStop.conversationStopMs, 0);

    const stopHookOut = execFileSync('node', [HOOK_SCRIPT], {
      input: JSON.stringify({
        conversationId: convId,
        hookEventName: 'Stop',
        cwd: repoA,
        workspacePaths: [repoA],
      }),
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: dataDir, ANTIGRAVITY_APP_DATA_DIR: appDataDir },
    });
    assert.equal(stopHookOut.trim(), '{}');
    assert.ok(existsSync(join(dataDir, 'hooks', `${convId}.stop`)), 'Per-session .stop marker must exist');
    assert.ok(existsSync(join(dataDir, 'last_stop.json')), 'Global last_stop.json marker must exist');

    const afterHookStopRes = await client.callTool({
      name: 'app_get_stop_signal',
      arguments: { conversationId: convId },
    });
    const afterHookStop = getStopSignal(afterHookStopRes);
    assert.ok(
      afterHookStop.conversationStopMs > beforeStop.conversationStopMs,
      'Stop hook must advance conversationStopMs',
    );
    assert.equal(afterHookStop.lastStopConvId, convId);
    assert.ok(afterHookStop.lastStopMs >= afterHookStop.conversationStopMs);
    assert.equal(afterHookStop.activeViewedConvId, convId);
    assert.ok(afterHookStop.activeViewedMs > 0);

    const ovWithStopRes = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId },
    });
    const ovStopSignal = getStructuredField(ovWithStopRes, 'stopSignal');
    assert.equal(ovStopSignal.conversationStopMs, afterHookStop.conversationStopMs);
    assert.equal(ovStopSignal.activeViewedConvId, convId);

    // Switching viewed conversation in Antigravity (annotation last_user_view_time updates without Stop)
    writeFileSync(
      otherAnnPath,
      'title:"Background Running Session"  last_user_view_time:{seconds:1795823005  nanos:500000000}  plan_execute:true',
    );
    const afterSwitchViewRes = await client.callTool({
      name: 'app_get_stop_signal',
      arguments: { conversationId: convId },
    });
    const afterSwitchView = getStopSignal(afterSwitchViewRes);
    assert.equal(afterSwitchView.activeViewedConvId, convOtherRunning);
    assert.ok(
      afterSwitchView.activeViewedMs > afterHookStop.activeViewedMs,
      'app_get_stop_signal must detect newly viewed conversation',
    );

    await client.callTool({
      name: 'register_worktrees',
      arguments: { conversation_id: convId, paths: [repoBCustomWt] },
    });
    const afterRegisterStopRes = await client.callTool({
      name: 'app_get_stop_signal',
      arguments: { conversationId: convId },
    });
    const afterRegisterStop = getStopSignal(afterRegisterStopRes);
    assert.ok(
      afterRegisterStop.conversationStopMs > afterHookStop.conversationStopMs,
      'register_worktrees must advance conversationStopMs monotonically',
    );
    console.log('[ok] Stop hook signal & auto-refresh polling endpoint verified');

    // Plugin update checker & self-update (using isolated local bare remote)
    const initialCheckRes = await client.callTool({
      name: 'app_check_update',
      arguments: {},
    });
    const initialUpdate = getUpdateInfo(initialCheckRes);
    assert.equal(initialUpdate.status, 'up_to_date');
    assert.equal(initialUpdate.hasUpdate, false);
    assert.equal(initialUpdate.currentVersion, '0.1.0');

    // Push an untagged commit to main: release-based checker must stay up_to_date
    writeFileSync(join(pluginUpstream, 'README-note.md'), '# Unreleased note\n');
    git(pluginUpstream, ['add', '-A']);
    git(pluginUpstream, ['commit', '-m', 'docs: unreleased change']);
    git(pluginUpstream, ['push', 'origin', 'main']);

    const untaggedCheckRes = await client.callTool({
      name: 'app_check_update',
      arguments: {},
    });
    const untaggedUpdate = getUpdateInfo(untaggedCheckRes);
    assert.equal(untaggedUpdate.status, 'up_to_date');
    assert.equal(untaggedUpdate.hasUpdate, false);
    assert.equal(untaggedUpdate.currentVersion, '0.1.0');

    // Publish v0.2.0 release commit & annotated tag on plugin-remote.git
    writeFileSync(
      join(pluginUpstream, 'package.json'),
      JSON.stringify({
        name: 'plugin-test',
        version: '0.2.0',
        scripts: {
          build: `node -e "require('node:fs').writeFileSync('built.marker', 'ok')"`,
        },
      }),
    );
    mkdirSync(join(pluginUpstream, 'web', 'src'), { recursive: true });
    writeFileSync(join(pluginUpstream, 'web', 'src', 'fake.ts'), 'export const v = 2;\n');
    git(pluginUpstream, ['add', '-A']);
    git(pluginUpstream, ['commit', '-m', 'release: v0.2.0']);
    git(pluginUpstream, ['tag', '-a', 'v0.2.0', '-m', 'Release v0.2.0']);
    git(pluginUpstream, ['push', 'origin', 'main']);
    git(pluginUpstream, ['push', 'origin', 'v0.2.0']);

    const availCheckRes = await client.callTool({
      name: 'app_check_update',
      arguments: {},
    });
    const availUpdate = getUpdateInfo(availCheckRes);
    assert.equal(availUpdate.status, 'update_available');
    assert.equal(availUpdate.hasUpdate, true);
    assert.equal(availUpdate.currentVersion, '0.1.0');
    assert.equal(availUpdate.latestVersion, '0.2.0');
    assert.equal(availUpdate.latestTag, 'v0.2.0');

    const dirtyMarker = join(pluginClone, 'dirty.txt');
    writeFileSync(dirtyMarker, 'uncommitted local edit\n');
    const dirtyApplyRes = await client.callTool({
      name: 'app_apply_update',
      arguments: {},
    });
    const dirtyApply = getUpdateApplyResult(dirtyApplyRes);
    assert.equal(dirtyApply.ok, false);
    assert.equal(dirtyApply.updated, false);
    rmSync(dirtyMarker, { force: true });

    const applyRes = await client.callTool({
      name: 'app_apply_update',
      arguments: {},
    });
    const applyResult = getUpdateApplyResult(applyRes);
    assert.equal(applyResult.ok, true);
    assert.equal(applyResult.updated, true);
    assert.equal(applyResult.previousVersion, '0.1.0');
    assert.equal(applyResult.currentVersion, '0.2.0');
    assert.equal(applyResult.targetTag, 'v0.2.0');
    assert.equal(applyResult.serverChanged, false);
    assert.ok(existsSync(join(pluginClone, 'built.marker')), 'Update must run npm run build');

    const finalCheckRes = await client.callTool({
      name: 'app_check_update',
      arguments: {},
    });
    const finalUpdate = getUpdateInfo(finalCheckRes);
    assert.equal(finalUpdate.status, 'up_to_date');
    assert.equal(finalUpdate.hasUpdate, false);
    assert.equal(finalUpdate.currentVersion, '0.2.0');
    console.log('[ok] Plugin update checker & self-update verified');

    console.log('\nALL INTEGRATION TESTS PASSED');
  } finally {
    if (client) {
      await client.close().catch(() => {});
    }
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err: unknown) => {
  console.error('INTEGRATION TEST FAILED:', err);
  process.exit(1);
});
