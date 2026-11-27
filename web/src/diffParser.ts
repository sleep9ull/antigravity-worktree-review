export interface DiffLine {
  type: 'context' | 'add' | 'del';
  oldNum: number | null;
  newNum: number | null;
  text: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

export function parseUnifiedDiff(patch: string): DiffHunk[] {
  if (!patch) return [];
  const rawLines = patch.split('\n');
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldNum = 0;
  let newNum = 0;

  for (const raw of rawLines) {
    const hunkMatch = HUNK_RE.exec(raw);
    if (hunkMatch) {
      oldNum = Number.parseInt(hunkMatch[1], 10);
      newNum = Number.parseInt(hunkMatch[2], 10);
      current = {
        header: raw,
        oldStart: oldNum,
        newStart: newNum,
        lines: [],
      };
      hunks.push(current);
      continue;
    }

    if (!current) {
      continue;
    }

    if (raw.startsWith('\\ No newline')) {
      continue;
    }

    if (raw.startsWith('+')) {
      current.lines.push({
        type: 'add',
        oldNum: null,
        newNum: newNum++,
        text: raw.slice(1),
      });
    } else if (raw.startsWith('-')) {
      current.lines.push({
        type: 'del',
        oldNum: oldNum++,
        newNum: null,
        text: raw.slice(1),
      });
    } else if (raw.startsWith(' ') || raw === '') {
      current.lines.push({
        type: 'context',
        oldNum: oldNum++,
        newNum: newNum++,
        text: raw.startsWith(' ') ? raw.slice(1) : raw,
      });
    }
  }

  return hunks;
}

export function buildSplitRows(hunk: DiffHunk): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  const lines = hunk.lines;

  while (i < lines.length) {
    const line = lines[i];
    if (line.type === 'context') {
      rows.push({ left: line, right: line });
      i++;
      continue;
    }

    const dels: DiffLine[] = [];
    while (i < lines.length && lines[i].type === 'del') {
      dels.push(lines[i]);
      i++;
    }
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].type === 'add') {
      adds.push(lines[i]);
      i++;
    }

    const maxLen = Math.max(dels.length, adds.length);
    for (let k = 0; k < maxLen; k++) {
      rows.push({
        left: dels[k] ?? null,
        right: adds[k] ?? null,
      });
    }
  }

  return rows;
}
