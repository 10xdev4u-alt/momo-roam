import { describe, expect, it } from 'vitest';
import { buildLineDiff, diffFromTool, parseUnifiedDiff } from './diff';

describe('parseUnifiedDiff', () => {
  it('parses hunks, line numbers and counts', () => {
    const patch = [
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,3 +1,4 @@',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 3;',
      '+const c = 4;',
      ' export { a, b };',
    ].join('\n');
    const diff = parseUnifiedDiff(patch);
    expect(diff).not.toBeNull();
    expect(diff!.added).toBe(2);
    expect(diff!.removed).toBe(1);
    expect(diff!.hunks[0].lines.map((line) => line.type)).toEqual(['ctx', 'del', 'add', 'add', 'ctx']);
    expect(diff!.hunks[0].lines[1]).toMatchObject({ oldNo: 2, text: 'const b = 2;' });
    expect(diff!.hunks[0].lines[2]).toMatchObject({ newNo: 2, text: 'const b = 3;' });
  });

  it('returns null for text that is not a diff', () => {
    expect(parseUnifiedDiff('all tests passed')).toBeNull();
    expect(parseUnifiedDiff('')).toBeNull();
  });
});

describe('buildLineDiff', () => {
  it('finds the single changed line inside a block', () => {
    const before = 'one\ntwo\nthree';
    const after = 'one\n2\nthree';
    const diff = buildLineDiff(before, after);
    expect(diff.added).toBe(1);
    expect(diff.removed).toBe(1);
    const changed = diff.hunks[0].lines.filter((line) => line.type !== 'ctx');
    expect(changed.map((line) => `${line.type}:${line.text}`)).toEqual(['del:two', 'add:2']);
  });

  it('returns no hunks for identical text', () => {
    expect(buildLineDiff('same', 'same').hunks).toEqual([]);
  });
});

describe('diffFromTool', () => {
  it('builds a diff from edit arguments', () => {
    const diff = diffFromTool(
      { path: 'src/main.ts', old_string: 'const port = 3000;', new_string: 'const port = 32123;' },
      undefined,
    );
    expect(diff).not.toBeNull();
    expect(diff!.added).toBe(1);
    expect(diff!.removed).toBe(1);
  });

  it('parses a unified diff out of a tool result', () => {
    const diff = diffFromTool({ path: 'a.txt' }, '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n');
    expect(diff?.added).toBe(1);
  });

  it('returns null for non-edit tools', () => {
    expect(diffFromTool({ command: 'ls' }, 'file1\nfile2')).toBeNull();
  });
});
