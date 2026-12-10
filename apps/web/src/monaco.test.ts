import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// jsdom has no layout engine, so the Find-widget tooltip overlap can't be reproduced here
// (it was verified in a real browser). Pin the CSS contract that fixes it instead: Monaco's
// context views (tooltips, context menu) must be fixed-positioned, otherwise they lay out inside
// the editor's panel, wrap over their anchor and make the "Close (Escape)" tooltip swallow the
// click on the Find widget's ×. See monaco.css.
const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

describe('Monaco context views', () => {
  it('are fixed-positioned so tooltips never cover their anchor', () => {
    const css = read('./monaco.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = /\.context-view\s*\{([^}]*)\}/.exec(css);
    expect(rule?.[1]).toMatch(/position:\s*fixed\s*!important/);
  });

  it('load that CSS with the Monaco setup', () => {
    expect(read('./monaco.ts')).toMatch(/^import '\.\/monaco\.css';$/m);
  });
});
