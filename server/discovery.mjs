import { existsSync, openSync, readFileSync, readSync, closeSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { resolveWorktreeInfo } from './git.mjs';
import {
  CONV_ID_RE,
  listHookSessionFiles,
  loadState,
  readHookEvents,
  readLsEnv,
  resolveAppDataDir,
} from './storage.mjs';

const SOURCE_PRIORITY = {
  pinned: 0,
  edited: 1,
  command: 2,
  read: 3,
  mentioned: 4,
};

const transcriptCache = new Map();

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

function isIgnoredGeminiPath(p) {
  return IGNORED_GEMINI_SUBDIRS.some((sub) => p.includes(`${sub}/`) || p.endsWith(sub));
}

function isIgnoredSystemPath(p) {
  return (
    p.startsWith('/dev/') ||
    p.startsWith('/System/') ||
    p.startsWith('/usr/') ||
    p.startsWith('/bin/') ||
    p.startsWith('/sbin/') ||
    p.startsWith('/etc/') ||
    p.startsWith('/var/run/') ||
    p.startsWith('/Applications/') ||
    p.startsWith('/Library/') ||
    isIgnoredGeminiPath(p)
  );
}

export function cleanCandidatePath(raw) {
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

export function unwrapArgString(val) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // fall back to original string
    }
  }
  return val;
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

export function extractCommandPaths(cmd, addFn, baseCwd = '') {
  if (typeof cmd !== 'string' || !cmd.trim()) return;

  let effectiveBase = cleanCandidatePath(baseCwd);

  const cdRegex = /(?:^|[;&|(\s])cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|)]+))/g;
  for (const m of cmd.matchAll(cdRegex)) {
    const resolved = resolveMaybeRelative(m[1] || m[2] || m[3], effectiveBase);
    if (resolved) {
      effectiveBase = resolved;
      addFn(resolved);
    }
  }

  const gitCRegex = /\bgit\s+-C\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|)]+))/g;
  for (const m of cmd.matchAll(gitCRegex)) {
    const resolved = resolveMaybeRelative(m[1] || m[2] || m[3], effectiveBase);
    if (resolved) {
      effectiveBase = resolved;
      addFn(resolved);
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
      if (resolved) addFn(resolved);
      break;
    }
  }

  const absRegex =
    /(?:["'])(\/(?:[^"'\n\r]+)|~\/(?:[^"'\n\r]+))(?:["'])|(?:^|[\s=:(,])(\/(?:Users|home|opt|Volumes|workspace|workspaces|repos|src|projects|code|mnt|private\/tmp|tmp)\/[^\s"'`;|&)>]+|~\/[^\s"'`;|&)>]+)/g;
  for (const m of cmd.matchAll(absRegex)) {
    addFn(m[1] || m[2]);
  }
}

export function extractFreeTextPaths(text, addFn) {
  if (typeof text !== 'string' || !text.trim()) return;
  const regex =
    /(?:["'`])(\/(?:[^"'`\n\r]+)|~\/(?:[^"'`\n\r]+))(?:["'`])|(?:^|[\s(,:=])(\/(?:Users|home|opt|Volumes|workspace|workspaces|repos|src|projects|code|mnt|private\/tmp|tmp)\/[^\s"'`;,)>]+|~\/[^\s"'`;,)>]+)/g;
  for (const m of text.matchAll(regex)) {
    addFn(m[1] || m[2]);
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
  if (
    n === 'read_file' ||
    n === 'view_file' ||
    n === 'list_dir' ||
    n === 'find_by_name' ||
    n === 'grep_search' ||
    n.includes('read') ||
    n.includes('view')
  ) {
    return 'read';
  }
  return 'other';
}

function findNearestExistingDir(candidatePath) {
  let curr = candidatePath;
  for (let i = 0; i < 4; i++) {
    if (existsSync(curr)) {
      try {
        const st = statSync(curr);
        return st.isDirectory() ? curr : dirname(curr);
      } catch {
        return null;
      }
    }
    const parent = dirname(curr);
    if (!parent || parent === curr) break;
    if (basename(parent) === 'worktrees') return null;
    curr = parent;
  }
  return null;
}

function extractTitleFromTranscript(transcriptPath) {
  if (!existsSync(transcriptPath)) return '';
  let fd;
  try {
    fd = openSync(transcriptPath, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const bytes = readSync(fd, buf, 0, buf.length, 0);
    const chunk = buf.subarray(0, bytes).toString('utf8');
    for (const line of chunk.split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (row?.type === 'USER_INPUT' && typeof row?.content === 'string') {
          let text = row.content
            .replace(/<\/?USER_REQUEST>/g, ' ')
            .replace(/<\/?ADDITIONAL_METADATA>[\s\S]*/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          if (text.length > 72) text = `${text.slice(0, 69)}...`;
          if (text) return text;
        }
      } catch {
        // ignore partial final line
      }
    }
  } catch {
    // ignore read error
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
  return '';
}

function parseTranscriptEntries(transcriptPath, forceRescan = false) {
  if (!existsSync(transcriptPath)) return [];
  let st;
  try {
    st = statSync(transcriptPath);
  } catch {
    return [];
  }
  const cacheKey = `${transcriptPath}`;
  const sig = `${st.size}:${st.mtimeMs}`;
  if (!forceRescan) {
    const cached = transcriptCache.get(cacheKey);
    if (cached && cached.sig === sig) {
      return cached.records;
    }
  }

  const records = [];
  const directKeys = [
    'Path',
    'path',
    'TargetFile',
    'targetFile',
    'AbsolutePath',
    'absolutePath',
    'DirectoryPath',
    'directoryPath',
    'SearchPath',
    'searchPath',
    'Cwd',
    'cwd',
  ];

  try {
    const raw = readFileSync(transcriptPath, 'utf8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let step;
      try {
        step = JSON.parse(trimmed);
      } catch {
        continue;
      }

      if (step?.type === 'USER_INPUT' && typeof step?.content === 'string') {
        const paths = new Set();
        extractFreeTextPaths(step.content, (p) => {
          const cleaned = cleanCandidatePath(p);
          if (cleaned && !isIgnoredSystemPath(cleaned)) paths.add(cleaned);
        });
        if (paths.size > 0) {
          records.push({ kind: 'mentioned', paths: Array.from(paths) });
        }
      } else if (step?.type === 'PLANNER_RESPONSE' && Array.isArray(step?.tool_calls)) {
        for (const tc of step.tool_calls) {
          const kind = classifyTool(tc?.name);
          if (kind === 'other') continue;
          const args = tc?.args && typeof tc.args === 'object' ? tc.args : {};
          const paths = new Set();
          const addSafe = (rawPath) => {
            const unwrapped = unwrapArgString(rawPath);
            const cleaned = cleanCandidatePath(unwrapped);
            if (cleaned && !isIgnoredSystemPath(cleaned)) {
              paths.add(cleaned);
            }
          };

          for (const k of directKeys) {
            if (typeof args[k] === 'string') {
              addSafe(args[k]);
            }
          }

          const rawCmd = args.CommandLine ?? args.commandLine ?? args.command ?? '';
          if (typeof rawCmd === 'string' && rawCmd) {
            const cmd = unwrapArgString(rawCmd);
            extractCommandPaths(cmd, addSafe);
          }

          if (paths.size > 0) {
            records.push({ kind, paths: Array.from(paths) });
          }
        }
      }
    }
  } catch (err) {
    console.error('[multi-git] Failed to parse transcript:', err?.message || err);
  }

  if (transcriptCache.size > 50) {
    const firstKey = transcriptCache.keys().next().value;
    if (firstKey) transcriptCache.delete(firstKey);
  }
  transcriptCache.set(cacheKey, { sig, records });
  return records;
}

function resolveConfigDir() {
  if (process.env.ANTIGRAVITY_CONFIG_DIR && process.env.ANTIGRAVITY_CONFIG_DIR.trim()) {
    return process.env.ANTIGRAVITY_CONFIG_DIR.trim();
  }
  return join(homedir(), '.gemini', 'config');
}

function loadProjectNames() {
  const map = new Map();
  const projectsDir = join(resolveConfigDir(), 'projects');
  if (!existsSync(projectsDir)) return map;
  try {
    for (const name of readdirSync(projectsDir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const raw = JSON.parse(readFileSync(join(projectsDir, name), 'utf8'));
        if (typeof raw?.id === 'string' && raw.id && typeof raw?.name === 'string' && raw.name) {
          map.set(raw.id, raw.name);
        }
      } catch {
        // skip malformed project json
      }
    }
  } catch {
    // ignore readdir failure
  }
  return map;
}

function readAnnotationMeta(appDataDir, conversationId) {
  const result = { title: '', archived: false, lastViewedMs: 0, sideQuestionIds: [] };
  if (!CONV_ID_RE.test(conversationId)) return result;
  const pbtxtPath = join(appDataDir, 'annotations', `${conversationId}.pbtxt`);
  if (!existsSync(pbtxtPath)) return result;
  try {
    const raw = readFileSync(pbtxtPath, 'utf8');
    const titleMatch = /(?:^|\s)title:\s*"((?:[^"\\]|\\.)*)"/.exec(raw);
    if (titleMatch) {
      try {
        result.title = JSON.parse(`"${titleMatch[1]}"`);
      } catch {
        result.title = titleMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
    }
    if (/(?:^|\s)archived:\s*true\b/.test(raw)) {
      result.archived = true;
    }
    const viewMatch = /last_user_view_time:\s*\{[^}]*?seconds:\s*(\d+)(?:[^}]*?nanos:\s*(\d+))?/.exec(
      raw,
    );
    if (viewMatch) {
      const sec = Number(viewMatch[1]) || 0;
      const ns = Number(viewMatch[2]) || 0;
      result.lastViewedMs = sec * 1000 + Math.floor(ns / 1e6);
    }
    for (const m of raw.matchAll(/side_question_cascade_ids:\s*"([^"]+)"/g)) {
      if (m[1]) result.sideQuestionIds.push(m[1]);
    }
  } catch {
    // ignore unreadable annotation file
  }
  return result;
}

function scanRecentAnnotations(appDataDir, maxFiles = 80) {
  const annotationCache = new Map();
  const sideQuestionIds = new Set();
  const viewedCandidates = [];
  const annDir = join(appDataDir, 'annotations');
  if (!existsSync(annDir)) {
    return { annotationCache, sideQuestionIds, viewedCandidates };
  }

  try {
    const files = [];
    for (const name of readdirSync(annDir)) {
      if (!name.endsWith('.pbtxt')) continue;
      const id = name.slice(0, -'.pbtxt'.length);
      if (!CONV_ID_RE.test(id)) continue;
      try {
        const st = statSync(join(annDir, name));
        files.push({ id, mtimeMs: st.mtimeMs });
      } catch {
        // ignore stat errors
      }
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const f of files.slice(0, maxFiles)) {
      const meta = readAnnotationMeta(appDataDir, f.id);
      annotationCache.set(f.id, meta);
      for (const sqId of meta.sideQuestionIds) {
        sideQuestionIds.add(sqId);
      }
      if (!meta.archived && meta.lastViewedMs > 0) {
        viewedCandidates.push({ id: f.id, lastViewedMs: meta.lastViewedMs, meta });
      }
    }
    viewedCandidates.sort((a, b) => b.lastViewedMs - a.lastViewedMs);
  } catch {
    // ignore readdir failure
  }

  return { annotationCache, sideQuestionIds, viewedCandidates };
}

async function readConversationSummariesDb(appDataDir, limit = 60, extraIds = []) {
  const dbPath = join(appDataDir, 'conversation_summaries.db');
  if (!existsSync(dbPath)) return { rows: [], childIds: new Set(), extraRows: new Map() };
  let db;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 500;');
    } catch {
      // ignore if unsupported in readOnly mode
    }
    const rows = db
      .prepare(
        `SELECT conversation_id, title, project_id, status, last_modified_time
         FROM conversation_summaries
         WHERE parent_conversation_id = ''
         ORDER BY last_modified_time DESC
         LIMIT ?`,
      )
      .all(Math.max(limit * 3, 120));

    const childRows = db
      .prepare(
        `SELECT conversation_id
         FROM conversation_summaries
         WHERE parent_conversation_id != ''`,
      )
      .all();

    const extraRows = new Map();
    const stmtById = db.prepare(
      `SELECT conversation_id, title, project_id, parent_conversation_id, status, last_modified_time
       FROM conversation_summaries
       WHERE conversation_id = ?`,
    );
    for (const id of extraIds) {
      if (!id || !CONV_ID_RE.test(id)) continue;
      const row = stmtById.get(id);
      if (row) extraRows.set(id, row);
    }

    const childIds = new Set(childRows.map((r) => String(r.conversation_id || '')));
    return { rows, childIds, extraRows };
  } catch (err) {
    console.error('[multi-git] Failed to read conversation_summaries.db:', err?.message || err);
    return { rows: [], childIds: new Set(), extraRows: new Map() };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

function parseTimestampMs(raw) {
  if (!raw || typeof raw !== 'string') return 0;
  const iso = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

async function fetchLsConversations(dataDir, limit = 60) {
  const lsEnv = readLsEnv(dataDir);
  if (!lsEnv) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(
      `http://${lsEnv.address}/product.v1.ConversationService/ListConversations`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': lsEnv.csrfToken,
        },
        body: JSON.stringify({ pageSize: limit, includeArchived: false }),
        signal: controller.signal,
      },
    );
    if (!res.ok) return [];
    const json = await res.json();
    return Array.isArray(json?.conversations) ? json.conversations : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function listSessions(dataDir, limit = 60) {
  const state = loadState(dataDir);
  const appDataDir = resolveAppDataDir(dataDir);
  const brainDir = join(appDataDir, 'brain');
  const projectNames = loadProjectNames();

  const resolveProjectName = (projectId) => {
    if (!projectId || projectId === 'outside-of-project') return 'No Project';
    return projectNames.get(projectId) || 'No Project';
  };

  const { annotationCache, sideQuestionIds, viewedCandidates } = scanRecentAnnotations(appDataDir);
  const topViewedIds = viewedCandidates.slice(0, 10).map((v) => v.id);

  const [lsConversations, dbResult, hookFiles] = await Promise.all([
    fetchLsConversations(dataDir, limit),
    readConversationSummariesDb(appDataDir, limit, topViewedIds),
    Promise.resolve(listHookSessionFiles(dataDir)),
  ]);

  const { rows: dbRows, childIds, extraRows } = dbResult;
  const getAnnotation = (id) => {
    if (!annotationCache.has(id)) {
      const meta = readAnnotationMeta(appDataDir, id);
      annotationCache.set(id, meta);
      for (const sqId of meta.sideQuestionIds) {
        sideQuestionIds.add(sqId);
      }
    }
    return annotationCache.get(id);
  };

  const byId = new Map();

  for (const c of lsConversations) {
    const id = c?.id;
    if (!id || !CONV_ID_RE.test(id)) continue;
    const ann = getAnnotation(id);
    const title = ann.title || c?.annotations?.title || c?.state?.summary || id;
    const projectId = typeof c?.metadata?.projectId === 'string' ? c.metadata.projectId : '';
    const updatedAt = c?.state?.updateTime || c?.metadata?.createTime || '';
    const updatedMs = updatedAt ? Date.parse(updatedAt) || 0 : 0;
    byId.set(id, {
      id,
      title,
      projectId,
      projectName: resolveProjectName(projectId),
      runState: c?.state?.runState || '',
      updatedAt: updatedAt || (updatedMs ? new Date(updatedMs).toISOString() : ''),
      updatedMs,
      lastViewedMs: ann.lastViewedMs || 0,
      lastViewedAt: ann.lastViewedMs ? new Date(ann.lastViewedMs).toISOString() : '',
      hasHookEvents: false,
      hasTranscript: false,
      pinnedCount: Array.isArray(state.pinnedWorktrees[id]) ? state.pinnedWorktrees[id].length : 0,
    });
  }

  const combinedDbRows = [...dbRows];
  const seenDbIds = new Set(dbRows.map((r) => r.conversation_id));
  for (const [id, row] of extraRows.entries()) {
    if (!seenDbIds.has(id) && !row.parent_conversation_id) {
      combinedDbRows.push(row);
    }
  }

  for (const row of combinedDbRows) {
    const id = row?.conversation_id;
    if (!id || !CONV_ID_RE.test(id)) continue;
    const ann = getAnnotation(id);
    const pinnedCount = Array.isArray(state.pinnedWorktrees[id])
      ? state.pinnedWorktrees[id].length
      : 0;
    if (ann.archived && pinnedCount === 0) continue;

    const projectId = typeof row.project_id === 'string' ? row.project_id : '';
    const dbTitle = typeof row.title === 'string' ? row.title.trim() : '';
    const title = ann.title || dbTitle;
    const runState =
      row.status === 'CASCADE_RUN_STATUS_RUNNING' ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE';
    const updatedMs = parseTimestampMs(row.last_modified_time);
    const updatedAt = updatedMs ? new Date(updatedMs).toISOString() : '';

    const existing = byId.get(id);
    if (existing) {
      if (!existing.projectId && projectId) {
        existing.projectId = projectId;
        existing.projectName = resolveProjectName(projectId);
      }
      if ((!existing.title || existing.title === id) && title) {
        existing.title = title;
      }
      if (!existing.runState) existing.runState = runState;
      if (updatedMs > existing.updatedMs) {
        existing.updatedMs = updatedMs;
        existing.updatedAt = updatedAt;
      }
    } else {
      const transcriptPath = join(brainDir, id, '.system_generated', 'logs', 'transcript.jsonl');
      byId.set(id, {
        id,
        title: title || extractTitleFromTranscript(transcriptPath) || `Session ${id.slice(0, 8)}`,
        projectId,
        projectName: resolveProjectName(projectId),
        runState,
        updatedAt,
        updatedMs,
        lastViewedMs: ann.lastViewedMs || 0,
        lastViewedAt: ann.lastViewedMs ? new Date(ann.lastViewedMs).toISOString() : '',
        hasHookEvents: false,
        hasTranscript: existsSync(transcriptPath),
        pinnedCount,
      });
    }
  }

  for (const hf of hookFiles) {
    if (childIds.has(hf.id)) continue;
    const ann = getAnnotation(hf.id);
    const existing = byId.get(hf.id);
    if (existing) {
      existing.hasHookEvents = true;
      if (hf.mtimeMs > existing.updatedMs) {
        existing.updatedMs = hf.mtimeMs;
        existing.updatedAt = new Date(hf.mtimeMs).toISOString();
      }
    } else {
      const pinnedCount = Array.isArray(state.pinnedWorktrees[hf.id])
        ? state.pinnedWorktrees[hf.id].length
        : 0;
      if (ann.archived && pinnedCount === 0) continue;
      const transcriptPath = join(brainDir, hf.id, '.system_generated', 'logs', 'transcript.jsonl');
      const title =
        ann.title || extractTitleFromTranscript(transcriptPath) || `Session ${hf.id.slice(0, 8)}`;
      byId.set(hf.id, {
        id: hf.id,
        title,
        projectId: '',
        projectName: 'No Project',
        runState: '',
        updatedAt: new Date(hf.mtimeMs).toISOString(),
        updatedMs: hf.mtimeMs,
        lastViewedMs: ann.lastViewedMs || 0,
        lastViewedAt: ann.lastViewedMs ? new Date(ann.lastViewedMs).toISOString() : '',
        hasHookEvents: true,
        hasTranscript: existsSync(transcriptPath),
        pinnedCount,
      });
    }
  }

  if (existsSync(brainDir)) {
    try {
      for (const entry of readdirSync(brainDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const id = entry.name;
        if (!CONV_ID_RE.test(id) || childIds.has(id)) continue;
        const transcriptPath = join(brainDir, id, '.system_generated', 'logs', 'transcript.jsonl');
        if (!existsSync(transcriptPath)) continue;
        let st;
        try {
          st = statSync(transcriptPath);
        } catch {
          continue;
        }
        const ann = getAnnotation(id);
        const existing = byId.get(id);
        if (existing) {
          existing.hasTranscript = true;
          if (!existing.title || existing.title === id) {
            existing.title =
              ann.title || extractTitleFromTranscript(transcriptPath) || existing.title;
          }
          if (st.mtimeMs > existing.updatedMs) {
            existing.updatedMs = st.mtimeMs;
            existing.updatedAt = new Date(st.mtimeMs).toISOString();
          }
        } else {
          const pinnedCount = Array.isArray(state.pinnedWorktrees[id])
            ? state.pinnedWorktrees[id].length
            : 0;
          if (ann.archived && pinnedCount === 0) continue;
          const title =
            ann.title || extractTitleFromTranscript(transcriptPath) || `Session ${id.slice(0, 8)}`;
          byId.set(id, {
            id,
            title,
            projectId: '',
            projectName: 'No Project',
            runState: '',
            updatedAt: new Date(st.mtimeMs).toISOString(),
            updatedMs: st.mtimeMs,
            lastViewedMs: ann.lastViewedMs || 0,
            lastViewedAt: ann.lastViewedMs ? new Date(ann.lastViewedMs).toISOString() : '',
            hasHookEvents: false,
            hasTranscript: true,
            pinnedCount,
          });
        }
      }
    } catch {
      // ignore readdir failures
    }
  }

  // Also surface sessions that only have pinned worktrees
  for (const [id, paths] of Object.entries(state.pinnedWorktrees)) {
    if (!CONV_ID_RE.test(id) || !Array.isArray(paths) || paths.length === 0) continue;
    if (!byId.has(id)) {
      const ann = getAnnotation(id);
      byId.set(id, {
        id,
        title: ann.title || `Session ${id.slice(0, 8)}`,
        projectId: '',
        projectName: 'No Project',
        runState: '',
        updatedAt: '',
        updatedMs: 0,
        lastViewedMs: ann.lastViewedMs || 0,
        lastViewedAt: ann.lastViewedMs ? new Date(ann.lastViewedMs).toISOString() : '',
        hasHookEvents: false,
        hasTranscript: false,
        pinnedCount: paths.length,
      });
    }
  }

  // Exclude /btw side-questions unless explicitly pinned
  const sessions = Array.from(byId.values()).filter(
    (s) => !sideQuestionIds.has(s.id) || s.pinnedCount > 0,
  );
  sessions.sort((a, b) => {
    const aRunning = a.runState === 'RUN_STATE_RUNNING' ? 1 : 0;
    const bRunning = b.runState === 'RUN_STATE_RUNNING' ? 1 : 0;
    if (aRunning !== bRunning) return bRunning - aRunning;
    return b.updatedMs - a.updatedMs;
  });

  const sliced = sessions.slice(0, limit);
  // Guarantee the most recently viewed session is always included in the slice
  let mostViewed = null;
  for (const s of sessions) {
    if ((s.lastViewedMs || 0) > 0 && (!mostViewed || s.lastViewedMs > mostViewed.lastViewedMs)) {
      mostViewed = s;
    }
  }
  if (mostViewed && !sliced.some((s) => s.id === mostViewed.id)) {
    sliced.pop();
    sliced.unshift(mostViewed);
  }

  return sliced.map(({ updatedMs, ...rest }) => rest);
}

export async function discoverWorktreesForSession(dataDir, conversationId, forceRescan = false) {
  if (!conversationId || !CONV_ID_RE.test(conversationId)) {
    return [];
  }

  const state = loadState(dataDir);
  const pinnedList = Array.isArray(state.pinnedWorktrees[conversationId])
    ? state.pinnedWorktrees[conversationId]
    : [];
  const ignoredSet = new Set(
    Array.isArray(state.ignoredWorktrees[conversationId]) ? state.ignoredWorktrees[conversationId] : [],
  );

  // Collect candidate observations: { rawPath, source, isPinned }
  const observations = [];
  for (const p of pinnedList) {
    observations.push({ rawPath: p, source: 'pinned', isPinned: true });
  }

  let customTranscriptPath = '';
  const hookEvents = readHookEvents(dataDir, conversationId);
  for (const ev of hookEvents) {
    if (!customTranscriptPath && typeof ev?.transcriptPath === 'string' && ev.transcriptPath) {
      customTranscriptPath = ev.transcriptPath;
    }
    const kind = ev?.kind && SOURCE_PRIORITY[ev.kind] !== undefined ? ev.kind : 'command';
    const hasExplicitPaths = Array.isArray(ev?.paths) && ev.paths.length > 0;
    if (hasExplicitPaths) {
      for (const p of ev.paths) {
        observations.push({ rawPath: p, source: kind, isPinned: false });
      }
    }
    if (ev?.cwd && ev?.event === 'PostToolUse' && kind === 'command' && !hasExplicitPaths) {
      observations.push({ rawPath: ev.cwd, source: kind, isPinned: false });
    }
  }

  const appDataDir = resolveAppDataDir(dataDir);
  const defaultTranscriptPath = join(
    appDataDir,
    'brain',
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl',
  );
  const transcriptPath =
    customTranscriptPath && existsSync(customTranscriptPath)
      ? customTranscriptPath
      : defaultTranscriptPath;

  const transcriptRecords = parseTranscriptEntries(transcriptPath, forceRescan);
  for (const rec of transcriptRecords) {
    for (const p of rec.paths) {
      observations.push({ rawPath: p, source: rec.kind, isPinned: false });
    }
  }

  // Deduplicate existing directory resolution calls across observations
  const dirResolutionCache = new Map();
  const worktreesByRoot = new Map();

  for (const obs of observations) {
    const cleaned = cleanCandidatePath(obs.rawPath);
    if (!cleaned) continue;
    if (!obs.isPinned && isIgnoredSystemPath(cleaned)) continue;

    const existingDir = findNearestExistingDir(cleaned);
    if (!existingDir) continue;

    let info;
    if (dirResolutionCache.has(existingDir)) {
      info = dirResolutionCache.get(existingDir);
    } else {
      info = await resolveWorktreeInfo(existingDir);
      dirResolutionCache.set(existingDir, info);
    }
    if (!info) continue;

    if (!obs.isPinned && ignoredSet.has(info.worktreePath)) {
      continue;
    }

    let entry = worktreesByRoot.get(info.worktreePath);
    if (!entry) {
      entry = {
        ...info,
        sources: new Set(),
        touchedFiles: new Set(),
      };
      worktreesByRoot.set(info.worktreePath, entry);
    }
    entry.sources.add(obs.source);

    if (obs.source === 'edited') {
      try {
        const target = existsSync(cleaned) ? realpathSync(cleaned) : cleaned;
        const rel = relative(info.worktreePath, target);
        if (rel && !rel.startsWith('..') && !rel.startsWith(sep)) {
          entry.touchedFiles.add(rel.split(sep).join('/'));
        }
      } catch {
        // ignore relative computation failures
      }
    }
  }

  const rawValues = Array.from(worktreesByRoot.values());
  const commonDirsWithLinkedWt = new Set();
  for (const w of rawValues) {
    if (w.isLinkedWorktree && w.gitCommonDir) {
      commonDirsWithLinkedWt.add(w.gitCommonDir);
    }
  }

  const list = rawValues
    .filter((w) => {
      if (
        !w.isLinkedWorktree &&
        w.gitCommonDir &&
        commonDirsWithLinkedWt.has(w.gitCommonDir) &&
        !w.sources.has('pinned') &&
        !w.sources.has('edited')
      ) {
        return false;
      }
      return true;
    })
    .map((w) => {
      const sources = Array.from(w.sources).sort(
        (a, b) => (SOURCE_PRIORITY[a] ?? 99) - (SOURCE_PRIORITY[b] ?? 99),
      );
      return {
        worktreePath: w.worktreePath,
        repoName: w.repoName,
        isLinkedWorktree: w.isLinkedWorktree,
        sources,
        primaryPriority: SOURCE_PRIORITY[sources[0]] ?? 99,
        touchedFiles: Array.from(w.touchedFiles),
      };
    });

  list.sort((a, b) => {
    if (a.primaryPriority !== b.primaryPriority) {
      return a.primaryPriority - b.primaryPriority;
    }
    if (a.isLinkedWorktree !== b.isLinkedWorktree) {
      return a.isLinkedWorktree ? -1 : 1;
    }
    return a.worktreePath.localeCompare(b.worktreePath);
  });

  return list;
}
