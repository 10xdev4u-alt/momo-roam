export type DiffLineType = 'add' | 'del' | 'ctx' | 'hunk' | 'meta';

export interface DiffLine {
  type: DiffLineType;
  text: string;
  oldNo?: number;
  newNo?: number;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface ParsedDiff {
  hunks: DiffHunk[];
  added: number;
  removed: number;
  /** True when this is a whole-file replacement built without a shared-line base. */
  coarse?: boolean;
}

/** Parse a unified diff (`@@ -a,b +c,d @@` hunks) out of a tool result or patch text. */
export function parseUnifiedDiff(text: string): ParsedDiff | null {
  if (typeof text !== 'string' || !text.includes('@@')) return null;
  const lines = text.split(/\r?\n/);
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  let added = 0;
  let removed = 0;

  for (const raw of lines) {
    const hunkMatch = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (hunkMatch) {
      current = { header: raw.trim(), lines: [] };
      hunks.push(current);
      oldNo = Number(hunkMatch[1]);
      newNo = Number(hunkMatch[2]);
      continue;
    }
    if (!current) continue;
    if (raw.startsWith('\\ No newline')) continue;
    if (raw.startsWith('+') && !raw.startsWith('+++')) {
      current.lines.push({ type: 'add', text: raw.slice(1), newNo: newNo++ });
      added += 1;
    } else if (raw.startsWith('-') && !raw.startsWith('---')) {
      current.lines.push({ type: 'del', text: raw.slice(1), oldNo: oldNo++ });
      removed += 1;
    } else if (raw.startsWith(' ')) {
      current.lines.push({ type: 'ctx', text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ });
    } else if (raw.startsWith('+++') || raw.startsWith('---')) {
      continue;
    }
  }
  const withLines = hunks.filter((hunk) => hunk.lines.length > 0);
  if (withLines.length === 0) return null;
  return { hunks: withLines, added, removed };
}

/** Line diff between two strings using an LCS table (bounded so huge files stay responsive). */
export function buildLineDiff(before: string, after: string): ParsedDiff {
  const a = before.length > 0 ? before.split(/\r?\n/) : [];
  const b = after.length > 0 ? after.split(/\r?\n/) : [];
  const lines: DiffLine[] = [];
  let added = 0;
  let removed = 0;

  if (a.length * b.length > 4_000_000) {
    for (let i = 0; i < a.length; i++) {
      lines.push({ type: 'del', text: a[i], oldNo: i + 1 });
      removed += 1;
    }
    for (let j = 0; j < b.length; j++) {
      lines.push({ type: 'add', text: b[j], newNo: j + 1 });
      added += 1;
    }
    return {
      hunks: [{ header: `@@ -1,${a.length} +1,${b.length} @@`, lines }],
      added,
      removed,
      coarse: true,
    };
  }

  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ type: 'ctx', text: a[i], oldNo: i + 1, newNo: j + 1 });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'del', text: a[i], oldNo: i + 1 });
      removed += 1;
      i += 1;
    } else {
      lines.push({ type: 'add', text: b[j], newNo: j + 1 });
      added += 1;
      j += 1;
    }
  }
  while (i < n) {
    lines.push({ type: 'del', text: a[i], oldNo: i + 1 });
    removed += 1;
    i += 1;
  }
  while (j < m) {
    lines.push({ type: 'add', text: b[j], newNo: j + 1 });
    added += 1;
    j += 1;
  }

  // Trim leading/trailing unchanged context to a 3-line window like a unified diff.
  const firstChange = lines.findIndex((line) => line.type !== 'ctx');
  let lastChange = -1;
  for (let k = lines.length - 1; k >= 0; k--) {
    if (lines[k].type !== 'ctx') {
      lastChange = k;
      break;
    }
  }
  const start = Math.max(0, firstChange - 3);
  const end = Math.min(lines.length - 1, lastChange + 3);
  const windowLines = firstChange === -1 ? [] : lines.slice(start, end + 1);
  if (windowLines.length === 0) {
    return { hunks: [], added: 0, removed: 0 };
  }
  return {
    hunks: [{ header: `@@ -${start + 1},${n} +${start + 1},${m} @@`, lines: windowLines }],
    added,
    removed,
  };
}

function stringArg(args: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

const BEFORE_KEYS = ['old_string', 'old_str', 'old_text', 'oldText', 'oldString', 'before', 'search', 'original'];
const AFTER_KEYS = ['new_string', 'new_str', 'new_text', 'newText', 'newString', 'after', 'replace', 'replacement'];

/**
 * Derive a diff from a tool call's arguments or result. Returns null when the call
 * is not a file edit — the UI then renders the generic tool card instead.
 */
export function diffFromTool(args: Record<string, unknown>, result: unknown): ParsedDiff | null {
  const before = stringArg(args, BEFORE_KEYS);
  const after = stringArg(args, AFTER_KEYS);
  if (before !== undefined && after !== undefined) {
    const diff = buildLineDiff(before, after);
    return diff.hunks.length > 0 ? diff : null;
  }
  if (typeof result === 'string') {
    const parsed = parseUnifiedDiff(result);
    if (parsed) return parsed;
  }
  return null;
}

/** Path/command header for a tool call without inventing a file name. */
export function toolPathOf(args: Record<string, unknown>): string | undefined {
  return stringArg(args, ['path', 'file', 'file_path', 'filePath', 'filename', 'target', 'url', 'command', 'cmd']);
}
