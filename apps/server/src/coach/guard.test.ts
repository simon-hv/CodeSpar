import { describe, expect, it } from 'vitest';
import { extractFixLines, guardReply } from './guard';

const SOLUTION_PATCH = `--- a/src/paginate.py
+++ b/src/paginate.py
@@ -10,7 +10,7 @@ def paginate(items, page, size):
     start = (page - 1) * size
-    end = start + size
+    end = start + size - 1
     return items[start:end]
@@ -40,6 +40,7 @@ def total_pages(total, size):
     return (total + size - 1) // size
+def clamp_end(end, length):
+    return min(end, length)
`;

describe('anti-spoiler guard', () => {
  it('allows a plain prose hint', () => {
    expect(
      guardReply(
        'Run the failing test and read the exact error before changing anything.',
        SOLUTION_PATCH,
      ),
    ).toEqual({ ok: true });
  });

  it('allows inline code that is not part of the fix', () => {
    expect(
      guardReply(
        'Look at `paginate()` in `src/paginate.py` and check the boundary.',
        SOLUTION_PATCH,
      ),
    ).toEqual({ ok: true });
  });

  it('rejects a fenced code block', () => {
    const verdict = guardReply(
      'Here is the loop:\n```python\nfor i in range(n):\n    print(i)\n```',
      SOLUTION_PATCH,
    );
    expect(verdict).toEqual({ ok: false, reason: 'code_block' });
  });

  it('rejects a tilde-fenced block', () => {
    expect(guardReply('~~~js\nconst x = 1;\n~~~', SOLUTION_PATCH)).toEqual({
      ok: false,
      reason: 'code_block',
    });
  });

  it('rejects patch/diff markers', () => {
    expect(
      guardReply('--- a/src/paginate.py\n+++ b/src/paginate.py\n@@ -10,7 +10,7 @@', SOLUTION_PATCH),
    ).toEqual({
      ok: false,
      reason: 'patch',
    });
  });

  it('rejects a reply line copied from the fix (added line)', () => {
    expect(
      guardReply('Change the end:\n    end = start + size - 1\nThat is the fix.', SOLUTION_PATCH),
    ).toEqual({
      ok: false,
      reason: 'solution_line',
    });
  });

  it('rejects a reply line copied from a removed line', () => {
    expect(guardReply('Replace this:\n-    end = start + size', SOLUTION_PATCH)).toEqual({
      ok: false,
      reason: 'solution_line',
    });
  });

  it('rejects a fix line embedded in a longer line', () => {
    expect(
      guardReply('You need `end = start + size - 1` before the return.', SOLUTION_PATCH),
    ).toEqual({
      ok: false,
      reason: 'solution_line',
    });
  });

  it('ignores patch context lines that are not part of the fix', () => {
    expect(guardReply('The function above already computes `start`.', SOLUTION_PATCH)).toEqual({
      ok: true,
    });
  });

  it('does not block when the problem has no solution patch', () => {
    expect(guardReply('Use a code block:\n```\nx = 1\n```', '')).toEqual({
      ok: false,
      reason: 'code_block',
    });
    expect(guardReply('Just explain the idea in prose.', '')).toEqual({ ok: true });
  });

  it('extracts only added/removed code lines, not headers or context', () => {
    expect(extractFixLines(SOLUTION_PATCH)).toEqual([
      'end = start + size',
      'end = start + size - 1',
      'def clamp_end(end, length):',
      'return min(end, length)',
    ]);
  });
});
