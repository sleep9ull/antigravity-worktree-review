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

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(__dirname, '..');
const HTML_PATH = join(PLUGIN_ROOT, 'web', 'dist', 'app.html');
const HOOK_SCRIPT = join(PLUGIN_ROOT, 'scripts', 'track-hook.mjs');
const SERVER_SCRIPT = join(PLUGIN_ROOT, 'server', 'index.mjs');

function git(cwd, args) {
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

async function run() {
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

  let client;
  try {
    // 1. Verify built HTML bundle
    assert.ok(existsSync(HTML_PATH), `Built HTML missing at ${HTML_PATH}`);
    const htmlContent = readFileSync(HTML_PATH, 'utf8');
    const htmlBytes = Buffer.byteLength(htmlContent, 'utf8');
    assert.ok(htmlBytes > 1000 && htmlBytes < 10 * 1024 * 1024, `Unexpected HTML size: ${htmlBytes}`);
    assert.ok(!/<script[^>]+src=["']https?:/i.test(htmlContent), 'HTML must not contain external script src');
    assert.ok(!/<link[^>]+href=["']https?:/i.test(htmlContent), 'HTML must not contain external link href');
    console.log(`[ok] web/dist/app.html verified (${(htmlBytes / 1024).toFixed(1)} KB, zero external CDN refs)`);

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
    writeFileSync(join(repoBCustomWt, 'index.js'), 'console.log("b modified in custom wt");\nconsole.log("extra");\n');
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

    // 3. Test track-hook.mjs stdin/stdout contract & speed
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
    console.log(`[ok] track-hook.mjs verified (2 invocations in ${hookElapsed}ms)`);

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

    // Seed project metadata, conversation_summaries.db, and annotations (*.pbtxt) to verify:
    // 1) real session name + project grouping
    // 2) most recently viewed session wins over another running session
    // 3) /btw side-question IDs are excluded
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
    insertRow.run(convId, 'Polish Onboarding Flow', convUris, demoProjId, 'CASCADE_RUN_STATUS_IDLE', '2026-11-28 00:00:00+00:00');
    insertRow.run(convOtherRunning, 'Background Running Session', '[]', demoProjId, 'CASCADE_RUN_STATUS_RUNNING', '2026-11-28 02:00:00+00:00');
    insertRow.run(sideQuestionId, 'Side Question Tab', '[]', demoProjId, 'CASCADE_RUN_STATUS_IDLE', '2026-11-28 01:00:00+00:00');
    db.close();

    const annDir = join(appDataDir, 'annotations');
    mkdirSync(annDir, { recursive: true });
    const convAnnPath = join(annDir, `${convId}.pbtxt`);
    const otherAnnPath = join(annDir, `${convOtherRunning}.pbtxt`);
    // Both share the exact same last_user_view_time (as Antigravity writes when switching tabs);
    // the newly focused tab's annotation file has the newer mtime.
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

    // 5. Connect real MCP Client over stdio to server/index.mjs
    const transport = new StdioClientTransport({
      command: 'node',
      args: [SERVER_SCRIPT, `--data-dir=${dataDir}`, `--html=${HTML_PATH}`],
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
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://worktree-review/app.html');
    assert.equal(openTool._meta?.['com.google.antigravity/ui']?.entrypoints?.[0]?.type, 'aux_pane');
    const appOverviewTool = toolsRes.tools.find((t) => t.name === 'app_get_session_overview');
    assert.deepEqual(appOverviewTool?._meta?.ui?.visibility, ['app']);
    console.log(`[ok] MCP tools/list metadata verified (${toolsRes.tools.length} tools)`);

    const resRead = await client.readResource({ uri: 'ui://worktree-review/app.html' });
    assert.equal(resRead.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(resRead.contents[0].text.includes('<!doctype html>') || resRead.contents[0].text.includes('<html'));
    console.log('[ok] MCP resources/read ui://worktree-review/app.html verified');

    // Manual launch with empty {} must select most recently viewed session (convId), not convOtherRunning
    const emptyLaunch = await client.callTool({ name: 'open_worktree_review', arguments: {} });
    assert.ok(!emptyLaunch.isError, 'open_worktree_review({}) must succeed');
    assert.equal(
      emptyLaunch.structuredContent?.overview?.conversationId,
      convId,
      'open_worktree_review({}) must auto-select the most recently viewed session',
    );
    assert.ok(emptyLaunch.structuredContent?.overview?.worktrees?.length >= 2, 'Expected >=2 worktrees on auto-selected session');

    // Session list returns authoritative title + projectName and excludes /btw side-questions
    const sessionsRes = await client.callTool({ name: 'app_list_sessions', arguments: { limit: 20 } });
    const testSession = sessionsRes.structuredContent?.sessions?.find((s) => s.id === convId);
    const sideQuestionSession = sessionsRes.structuredContent?.sessions?.find((s) => s.id === sideQuestionId);
    assert.equal(testSession?.title, 'Polish Onboarding Flow');
    assert.equal(testSession?.projectName, 'DemoProject');
    assert.equal(sideQuestionSession, undefined, 'Side question IDs must be filtered from session list');
    console.log('[ok] Session name, project grouping, side-question filtering, and active-view selection verified');

    // Explicit session inspection (uncommitted)
    const ovRes = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId, diffMode: 'uncommitted', forceRescan: true },
    });
    const ov = ovRes.structuredContent.overview;
    assert.equal(ov.totals.repos, 5, `Expected 5 worktrees, got ${ov.totals.repos}`);
    const wtA = ov.worktrees.find((w) => w.worktreePath === repoA);
    const wtB = ov.worktrees.find((w) => w.worktreePath === repoBCustomWt);
    const wtC = ov.worktrees.find((w) => w.worktreePath === repoCAgyWt);
    const wtD = ov.worktrees.find((w) => w.worktreePath === repoDNativeWt);
    const wtCmd = ov.worktrees.find((w) => w.worktreePath === repoCmdWrite);
    const mainC = ov.worktrees.find((w) => w.worktreePath === repoCMain);
    const inspected = ov.worktrees.find((w) => w.worktreePath === repoInspected);
    const unrelated = ov.worktrees.find((w) => w.worktreePath === repoUnrelated);
    const noiseBrain = ov.worktrees.find((w) => w.worktreePath === noiseBrainDir);
    assert.ok(
      wtA && wtB && wtC && wtD && wtCmd,
      'edited, git-worktree-add created, native-wt created, and mutating-cmd repos must be discovered',
    );
    assert.ok(wtC.sources.includes('created'), 'git worktree add target must have created source');
    assert.ok(wtD.sources.includes('created'), 'Native workspace_uris linked worktree must have created source');
    assert.ok(wtCmd.sources.includes('command'), 'Mutating shell command repo must have command source');
    assert.equal(inspected, undefined, 'Read-only inspected/mentioned repo must not leak into session worktrees');
    assert.equal(mainC, undefined, 'Unedited main checkout for repo-c must be suppressed when linked worktree is present');
    assert.equal(unrelated, undefined, 'Untouched sibling/non-WT repo in workspacePaths or workspace_uris must not leak');
    assert.equal(noiseBrain, undefined, 'Repos under .gemini/antigravity/brain/ must remain ignored');
    assert.equal(wtA.isLinkedWorktree, false);
    assert.equal(wtB.isLinkedWorktree, true);
    assert.equal(wtC.isLinkedWorktree, true);
    assert.equal(wtB.repoName, 'repo-b');
    assert.equal(wtC.repoName, 'repo-c');
    assert.equal(wtA.baseBranch, 'main', 'baseBranch must be populated even in uncommitted diffMode');
    assert.ok(wtA.files.some((f) => f.path === '测试 文件.txt'), 'UTF-8 filename with space must parse cleanly');
    assert.ok(wtB.touchedFiles.includes('new-in-wt.ts'), 'Double-encoded transcript args must detect touchedFiles');
    console.log(`[ok] Worktree discovery & git status verified (+${ov.totals.added} -${ov.totals.deleted} across ${ov.totals.repos} repos)`);

    // Branch diff mode
    const branchOvRes = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId, diffMode: 'branch' },
    });
    const branchWtA = branchOvRes.structuredContent.overview.worktrees.find((w) => w.worktreePath === repoA);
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
    assert.ok(diffMod.structuredContent.diff.patch.includes('+console.log("extra");'));
    const diffUntracked = await client.callTool({
      name: 'app_get_file_diff',
      arguments: { worktreePath: repoBCustomWt, filePath: 'new-in-wt.ts', mode: 'uncommitted', staged: false },
    });
    assert.ok(diffUntracked.structuredContent.diff.patch.includes('+export const x = 42;'));
    console.log('[ok] File diff retrieval (modified + untracked) verified');

    // Git actions: stage_all + commit
    const stageRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'stage_all' },
    });
    assert.ok(!stageRes.isError);
    const commitRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'commit', message: 'test commit in custom worktree' },
    });
    assert.ok(!commitRes.isError);
    const postCommitOv = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId, diffMode: 'uncommitted' },
    });
    const postWtB = postCommitOv.structuredContent.overview.worktrees.find((w) => w.worktreePath === repoBCustomWt);
    assert.equal(postWtB.files.length, 0, 'Custom worktree should be clean after commit');
    assert.equal(postWtB.lastCommit?.subject, 'test commit in custom worktree');
    console.log('[ok] Git actions (stage_all + commit) verified');

    // Git actions: sync (no upstream), push, merge_base, pull_rebase, stash & stash_pop
    const noUpSync = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'sync' },
    });
    assert.ok(!noUpSync.isError, 'sync without upstream should succeed with fetch summary');
    assert.ok(
      noUpSync.content[0].text.includes('no upstream'),
      `Unexpected no-upstream sync message: ${noUpSync.content[0].text}`,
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
    assert.ok(!mergeBaseRes.isError, `merge_base failed: ${mergeBaseRes.content?.[0]?.text}`);
    assert.ok(existsSync(join(repoBCustomWt, 'from-main.txt')), 'merge_base must bring main changes into branch');

    // Push custom worktree branch (sets upstream) & test sync pull/push + pull_rebase
    const pushWtRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'push' },
    });
    assert.ok(!pushWtRes.isError, `push failed: ${pushWtRes.content?.[0]?.text}`);

    const repoBClone = join(tmpRoot, 'clone-b');
    git(tmpRoot, ['clone', '-b', 'wt-custom', repoBRemote, repoBClone]);
    git(repoBClone, ['config', 'user.name', 'Other Dev']);
    git(repoBClone, ['config', 'user.email', 'other@example.com']);
    writeFileSync(join(repoBClone, 'remote-ff.txt'), 'from remote ff\n');
    git(repoBClone, ['add', 'remote-ff.txt']);
    git(repoBClone, ['commit', '-m', 'remote ff commit']);
    git(repoBClone, ['push', 'origin', 'wt-custom']);

    // Local commit after fetching would diverge, so test sync while only behind first:
    const syncPullRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'sync' },
    });
    assert.ok(!syncPullRes.isError, `sync pull failed: ${syncPullRes.content?.[0]?.text}`);
    assert.ok(existsSync(join(repoBCustomWt, 'remote-ff.txt')), 'sync must ff-pull remote commit');

    // Test sync when ahead
    writeFileSync(join(repoBCustomWt, 'local-ahead.txt'), 'local ahead\n');
    git(repoBCustomWt, ['add', 'local-ahead.txt']);
    git(repoBCustomWt, ['commit', '-m', 'local ahead commit']);
    const syncPushRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'sync' },
    });
    assert.ok(!syncPushRes.isError, `sync push failed: ${syncPushRes.content?.[0]?.text}`);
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
    assert.ok(!rebaseRes.isError, `pull_rebase failed: ${rebaseRes.content?.[0]?.text}`);
    assert.ok(existsSync(join(repoBCustomWt, 'remote-rebase.txt')), 'pull_rebase must bring remote commit');
    assert.ok(existsSync(join(repoBCustomWt, 'local-rebase.txt')), 'pull_rebase must keep local commit');

    // Stash & stash_pop (including untracked file) on repoCAgyWt
    writeFileSync(join(repoCAgyWt, 'untracked-stash.txt'), 'temp untracked\n');
    const stashRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoCAgyWt, action: 'stash' },
    });
    assert.ok(!stashRes.isError, `stash failed: ${stashRes.content?.[0]?.text}`);
    assert.ok(!existsSync(join(repoCAgyWt, 'untracked-stash.txt')), 'stash must include untracked files');

    const popRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoCAgyWt, action: 'stash_pop' },
    });
    assert.ok(!popRes.isError, `stash_pop failed: ${popRes.content?.[0]?.text}`);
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
    const prePullWtB = prePullOv.structuredContent.overview.worktrees.find((w) => w.worktreePath === repoBCustomWt);
    assert.equal(prePullWtB.behindBase, 1, 'behindBase must reflect commits behind origin/main');

    const pullBaseRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'pull_base' },
    });
    assert.ok(!pullBaseRes.isError, `pull_base failed: ${pullBaseRes.content?.[0]?.text}`);
    assert.ok(existsSync(join(repoBCustomWt, 'from-main-pull.txt')), 'pull_base must merge origin/main into worktree');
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
    assert.ok(!seedPullRes.isError);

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
    assert.equal(conflictPullRes.isError, true, 'pull_base with conflicts must report an error');
    assert.ok(
      conflictPullRes.content[0].text.includes('Merge conflicts pulling origin/main'),
      `Unexpected conflict message: ${conflictPullRes.content[0].text}`,
    );

    const conflictOv = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId, diffMode: 'uncommitted' },
    });
    const conflictWtB = conflictOv.structuredContent.overview.worktrees.find((w) => w.worktreePath === repoBCustomWt);
    assert.ok(
      conflictWtB.files.some((f) => f.path === 'shared-conflict.txt' && f.conflicted === true),
      'Session overview must surface conflicted file after failed pull_base',
    );

    const abortMergeRes = await client.callTool({
      name: 'app_git_action',
      arguments: { worktreePath: repoBCustomWt, action: 'merge_abort' },
    });
    assert.ok(!abortMergeRes.isError, `merge_abort failed: ${abortMergeRes.content?.[0]?.text}`);
    const afterAbortOv = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId, diffMode: 'uncommitted' },
    });
    const afterAbortWtB = afterAbortOv.structuredContent.overview.worktrees.find((w) => w.worktreePath === repoBCustomWt);
    assert.equal(afterAbortWtB.files.length, 0, 'Worktree must be clean after merge_abort');
    assert.equal(readFileSync(join(repoBCustomWt, 'shared-conflict.txt'), 'utf8'), 'worktree side edit\n');
    console.log('[ok] Git actions (pull_base one-way + conflict surfacing + merge_abort) verified');

    // Ignore / pin / prefs management
    await client.callTool({
      name: 'app_manage_worktree',
      arguments: { conversationId: convId, action: 'ignore', path: repoBCustomWt },
    });
    const afterIgnore = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId },
    });
    assert.equal(afterIgnore.structuredContent.overview.totals.repos, 4);

    await client.callTool({
      name: 'app_manage_worktree',
      arguments: { conversationId: convId, action: 'add', path: repoBCustomWt },
    });
    const afterPin = await client.callTool({
      name: 'app_get_session_overview',
      arguments: { conversationId: convId },
    });
    assert.equal(afterPin.structuredContent.overview.totals.repos, 5);

    const prefsRes = await client.callTool({
      name: 'app_save_prefs',
      arguments: { diffLayout: 'split', viewMode: 'minimal', followLatest: false },
    });
    assert.equal(prefsRes.structuredContent.prefs.diffLayout, 'split');
    assert.equal(prefsRes.structuredContent.prefs.viewMode, 'minimal');
    assert.equal(prefsRes.structuredContent.prefs.followLatest, false);
    console.log('[ok] Worktree pin/ignore & preference persistence verified');

    console.log('\nALL INTEGRATION TESTS PASSED');
  } finally {
    if (client) {
      await client.close().catch(() => {});
    }
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('INTEGRATION TEST FAILED:', err);
  process.exit(1);
});
