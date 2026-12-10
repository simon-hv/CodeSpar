import { describe, expect, it } from 'vitest';
import { PyWorkspace, pyImports, pySymbols } from './pyDefinitions';
import { pickIndexedFiles } from './workspaceIndex';

const files = new Map<string, string>([
  ['shop/__init__.py', 'from .cart import Cart\n__all__ = ["Cart"]\n'],
  [
    'shop/cart.py',
    [
      'from __future__ import annotations',
      'from decimal import Decimal',
      'from shop.pricing import (',
      '    unit_price,',
      '    discount as disc,',
      ')',
      'from . import pricing',
      'import shop.tax as tax',
      '',
      'MAX_ITEMS: int = 50',
      '',
      'class Cart:',
      '    def total(self) -> Decimal:',
      '        return unit_price() - disc() + tax.vat(self.total_raw())',
      '',
      '    def total_raw(self):',
      '        return pricing.unit_price()',
      '',
    ].join('\n'),
  ],
  ['shop/pricing.py', 'def unit_price():\n    return 1\n\n\nasync def discount():\n    return 0\n'],
  ['shop/tax.py', 'RATE = 0.2\n\ndef vat(x):\n    return x * RATE\n'],
  ['tests/test_cart.py', 'from shop import Cart\n\ndef test_total():\n    assert Cart().total()\n'],
]);

const ws = new PyWorkspace(files);
const at = (path: string, line: number, word: string, nth = 0) => {
  const text = files.get(path)!.split('\n')[line - 1]!;
  let idx = -1;
  for (let i = 0; i <= nth; i++) idx = text.indexOf(word, idx + 1);
  return ws.findDefinitions(path, line, text, word, idx + 1);
};

describe('pySymbols / pyImports', () => {
  it('finds defs, classes (any indent) and top-level assignments', () => {
    const s = pySymbols('shop/cart.py', files.get('shop/cart.py')!);
    expect(s.map((x) => [x.name, x.kind, x.line, x.column])).toEqual([
      ['MAX_ITEMS', 'assign', 10, 1],
      ['Cart', 'class', 12, 7],
      ['total', 'def', 13, 9],
      ['total_raw', 'def', 16, 9],
    ]);
  });

  it('parses multi-line, aliased and relative imports', () => {
    const imp = pyImports('shop/cart.py', files.get('shop/cart.py')!);
    expect(imp.get('unit_price')).toMatchObject({ module: 'shop.pricing', name: 'unit_price' });
    expect(imp.get('disc')).toMatchObject({ module: 'shop.pricing', name: 'discount' });
    expect(imp.get('pricing')).toMatchObject({ module: 'shop', name: 'pricing' });
    expect(imp.get('tax')).toMatchObject({ module: 'shop.tax', name: null });
  });
});

describe('PyWorkspace.findDefinitions', () => {
  it('follows an imported name into its module', () => {
    expect(at('shop/cart.py', 14, 'unit_price')).toEqual([
      { path: 'shop/pricing.py', line: 1, column: 5, endColumn: 15 },
    ]);
  });

  it('follows an alias to the original name', () => {
    expect(at('shop/cart.py', 14, 'disc')).toEqual([
      { path: 'shop/pricing.py', line: 5, column: 11, endColumn: 19 },
    ]);
  });

  it('resolves module.attr for module aliases and submodule imports', () => {
    expect(at('shop/cart.py', 14, 'vat')[0]).toMatchObject({ path: 'shop/tax.py', line: 3 });
    expect(at('shop/cart.py', 17, 'unit_price')[0]).toMatchObject({
      path: 'shop/pricing.py',
      line: 1,
    });
  });

  it('resolves names and modules inside import statements', () => {
    expect(at('shop/cart.py', 3, 'pricing')).toEqual([
      { path: 'shop/pricing.py', line: 1, column: 1, endColumn: 1 },
    ]);
    expect(at('shop/cart.py', 5, 'discount')[0]).toMatchObject({
      path: 'shop/pricing.py',
      line: 5,
    });
    expect(at('shop/cart.py', 8, 'tax')[0]).toMatchObject({ path: 'shop/tax.py', line: 1 });
  });

  it('follows package re-exports (__init__.py)', () => {
    expect(at('tests/test_cart.py', 4, 'Cart')).toEqual([
      { path: 'shop/cart.py', line: 12, column: 7, endColumn: 11 },
    ]);
  });

  it('finds same-file definitions and falls back to a name search for attributes', () => {
    expect(at('shop/cart.py', 14, 'total_raw')).toEqual([
      { path: 'shop/cart.py', line: 16, column: 9, endColumn: 18 },
    ]);
    expect(at('tests/test_cart.py', 4, 'total')[0]).toMatchObject({
      path: 'shop/cart.py',
      line: 13,
    });
  });

  it('ignores keywords, unknown names and the definition under the cursor', () => {
    expect(at('shop/cart.py', 14, 'return')).toEqual([]);
    expect(at('shop/cart.py', 2, 'Decimal')).toEqual([]);
    expect(at('shop/pricing.py', 1, 'unit_price')).toEqual([]);
  });
});

describe('localBinding', () => {
  const src = [
    'def row(x):', // 1: a global function with the same name as a parameter below
    '    return x',
    '',
    'def handle(',
    '    row,',
    '    *, limit: int = 3,',
    ') -> None:',
    '    total = 0',
    '    first, rest = row[0], row[1:]',
    '    for i, item in enumerate(rest):',
    '        total += item',
    '        call(total=total)',
    '    with open(row) as fh:',
    '        print(fh, first, limit, total, i)',
    '    print(row)',
  ].join('\n');
  const ws = new PyWorkspace(new Map([['m.py', src]]));
  const def = (line: number, word: string) => {
    const text = src.split('\n')[line - 1]!;
    return ws.findDefinitions('m.py', line, text, word, text.lastIndexOf(word) + 1);
  };

  it('prefers parameters and locals over globals with the same name', () => {
    expect(def(15, 'row')).toEqual([{ path: 'm.py', line: 5, column: 5, endColumn: 8 }]);
    expect(def(14, 'limit')).toEqual([{ path: 'm.py', line: 6, column: 8, endColumn: 13 }]);
    expect(def(14, 'first')).toEqual([{ path: 'm.py', line: 9, column: 5, endColumn: 10 }]);
    expect(def(14, 'total')).toEqual([{ path: 'm.py', line: 8, column: 5, endColumn: 10 }]);
    expect(def(14, 'i')).toEqual([{ path: 'm.py', line: 10, column: 9, endColumn: 10 }]);
    expect(def(14, 'fh')).toEqual([{ path: 'm.py', line: 13, column: 23, endColumn: 25 }]);
    expect(def(2, 'x')).toEqual([{ path: 'm.py', line: 1, column: 9, endColumn: 10 }]);
  });

  it('gives nothing on the binding itself and leaves globals alone', () => {
    expect(def(5, 'row')).toEqual([]);
    expect(def(10, 'enumerate')).toEqual([]);
  });
});

describe('pickIndexedFiles', () => {
  it('keeps source files only, within the caps', () => {
    const entries = [
      { path: 'src', type: 'dir' as const },
      { path: 'src/a.ts', type: 'file' as const, size: 10 },
      { path: 'src/b.py', type: 'file' as const, size: 10 },
      { path: 'README.md', type: 'file' as const, size: 10 },
      { path: 'src/huge.ts', type: 'file' as const, size: 999 },
      { path: 'src/c.js', type: 'file' as const, size: 10 },
      { path: 'src/d.tsx', type: 'file' as const, size: 10 },
    ];
    expect(
      pickIndexedFiles(entries, { maxFiles: 2, maxFileBytes: 100, maxTotalBytes: 1000 }),
    ).toEqual({ paths: ['src/a.ts', 'src/b.py'], skipped: 3 });
    expect(
      pickIndexedFiles(entries, { maxFiles: 10, maxFileBytes: 100, maxTotalBytes: 25 }),
    ).toEqual({ paths: ['src/a.ts', 'src/b.py'], skipped: 3 });
  });
});
