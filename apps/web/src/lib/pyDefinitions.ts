/**
 * Lightweight Python go-to-definition over the workspace files loaded in the browser (no LSP:
 * session containers are offline and the Python images have no Node for pyright).
 *
 * Resolution order for the word under the cursor:
 * 1. inside an import statement: the imported module / the name in that module;
 * 2. `alias.name` where `alias` is an imported module: `name` in that module;
 * 3. a `def` / `class` / top-level assignment in the current file;
 * 4. a name imported into the current file: followed into its module (re-exports included);
 * 5. fallback: every `def` / `class` with that name in the workspace (capped).
 * It does not understand scopes, parameters, attributes of instances or inheritance.
 */

export interface PyLocation {
  path: string;
  /** 1-based. */
  line: number;
  column: number;
  endColumn: number;
}

export interface PySymbol extends PyLocation {
  name: string;
  indent: number;
  kind: 'def' | 'class' | 'assign';
}

/** `local name → what it refers to`, from the file's import statements. */
interface PyImport {
  /** Absolute dotted module (relative imports resolved), or null when unresolvable. */
  module: string;
  /** Imported name in that module (`from m import name`), or null for `import m`. */
  name: string | null;
  line: number;
}

const KEYWORDS = new Set(
  (
    'False None True and as assert async await break class continue def del elif else except ' +
    'finally for from global if import in is lambda nonlocal not or pass raise return try while ' +
    'with yield self cls'
  ).split(' '),
);

const MAX_FALLBACK = 20;
const MAX_HOPS = 4;

export function pySymbols(path: string, source: string): PySymbol[] {
  const out: PySymbol[] = [];
  const lines = source.split('\n');
  lines.forEach((text, i) => {
    const def = /^(\s*)(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)/.exec(text);
    if (def) {
      const indent = def[1]!.length;
      const column = text.indexOf(def[3]!, indent + def[2]!.length) + 1;
      out.push({
        path,
        name: def[3]!,
        kind: def[2] as 'def' | 'class',
        indent,
        line: i + 1,
        column,
        endColumn: column + def[3]!.length,
      });
      return;
    }
    // Top-level `NAME = …` / `NAME: T = …` / `NAME: T` (not `==`).
    const assign = /^([A-Za-z_]\w*)\s*(?::[^=]*)?(?:=(?!=)|$)/.exec(text);
    if (assign && !KEYWORDS.has(assign[1]!) && /[:=]/.test(text)) {
      out.push({
        path,
        name: assign[1]!,
        kind: 'assign',
        indent: 0,
        line: i + 1,
        column: 1,
        endColumn: 1 + assign[1]!.length,
      });
    }
  });
  return out;
}

/** Package of a file for relative imports: its directory (`pkg/__init__.py` → `pkg` too). */
function packageOf(path: string): string[] {
  return path.split('/').slice(0, -1);
}

function absoluteModule(fromPath: string, spec: string): string {
  const dots = /^\.*/.exec(spec)![0].length;
  if (dots === 0) return spec;
  const base = packageOf(fromPath);
  const up = base.slice(0, Math.max(0, base.length - (dots - 1)));
  const rest = spec.slice(dots);
  return [...up, ...(rest ? rest.split('.') : [])].join('.');
}

export function pyImports(path: string, source: string): Map<string, PyImport> {
  const map = new Map<string, PyImport>();
  const lineOf = (index: number) => source.slice(0, index).split('\n').length;
  const fromRe = /^[ \t]*from[ \t]+([.\w]+)[ \t]+import[ \t]+(\([^)]*\)|[^\n]*)/gm;
  for (const m of source.matchAll(fromRe)) {
    const module = absoluteModule(path, m[1]!);
    const list = m[2]!
      .replace(/[()]/g, ' ')
      .replace(/#[^\n]*/g, ' ')
      .replace(/\\\n/g, ' ');
    for (const part of list.split(',')) {
      const bits = part.trim().split(/\s+as\s+/);
      const name = bits[0]?.trim();
      if (!name || name === '*' || !/^\w+$/.test(name)) continue;
      const local = (bits[1] ?? name).trim();
      map.set(local, { module, name, line: lineOf(m.index) });
    }
  }
  const importRe = /^[ \t]*import[ \t]+([^\n#]+)/gm;
  for (const m of source.matchAll(importRe)) {
    for (const part of m[1]!.split(',')) {
      const bits = part.trim().split(/\s+as\s+/);
      const module = bits[0]?.trim();
      if (!module || !/^[\w.]+$/.test(module)) continue;
      // `import a.b` binds `a`; `import a.b as c` binds `c` to `a.b`.
      const local = bits[1]?.trim() ?? module.split('.')[0]!;
      map.set(local, {
        module: bits[1] ? module : module.split('.')[0]!,
        name: null,
        line: lineOf(m.index),
      });
    }
  }
  return map;
}

export class PyWorkspace {
  private readonly symbolCache = new Map<string, PySymbol[]>();
  private readonly importCache = new Map<string, Map<string, PyImport>>();

  /** `files`: workspace path → source (Python files only are considered). */
  constructor(private readonly files: ReadonlyMap<string, string>) {}

  symbols(path: string): PySymbol[] {
    let s = this.symbolCache.get(path);
    if (!s) {
      s = pySymbols(path, this.files.get(path) ?? '');
      this.symbolCache.set(path, s);
    }
    return s;
  }

  imports(path: string): Map<string, PyImport> {
    let s = this.importCache.get(path);
    if (!s) {
      s = pyImports(path, this.files.get(path) ?? '');
      this.importCache.set(path, s);
    }
    return s;
  }

  /** Workspace file of a dotted module: tries the root, `src/`, then any matching suffix. */
  moduleFile(module: string): string | null {
    if (!module) return null;
    const rel = module.split('.').join('/');
    const candidates = [`${rel}.py`, `${rel}/__init__.py`, `${rel}.pyi`, `${rel}/__init__.pyi`];
    for (const root of ['', 'src/']) {
      for (const c of candidates) if (this.files.has(root + c)) return root + c;
    }
    for (const c of candidates) {
      for (const p of this.files.keys()) if (p.endsWith(`/${c}`)) return p;
    }
    return null;
  }

  /** Definition of `name` in `module` (follows re-exports and submodules). */
  resolveInModule(module: string, name: string, hops = 0): PyLocation[] {
    const file = this.moduleFile(module);
    if (file) {
      const top = this.symbols(file).filter((s) => s.name === name && s.indent === 0);
      if (top.length) return top.map(loc);
      const imp = this.imports(file).get(name);
      if (imp && hops < MAX_HOPS) {
        const found = this.resolveImport(imp, hops + 1);
        if (found.length) return found;
      }
    }
    const sub = this.moduleFile(`${module}.${name}`);
    if (sub) return [fileStart(sub)];
    return [];
  }

  resolveImport(imp: PyImport, hops = 0): PyLocation[] {
    if (imp.name === null) {
      const file = this.moduleFile(imp.module);
      return file ? [fileStart(file)] : [];
    }
    return this.resolveInModule(imp.module, imp.name, hops);
  }

  /**
   * Definitions for the identifier `word` spanning `[startColumn, endColumn)` on `lineText`
   * (1-based line `line` of `path`).
   */
  findDefinitions(
    path: string,
    line: number,
    lineText: string,
    word: string,
    startColumn: number,
  ): PyLocation[] {
    if (KEYWORDS.has(word) || !/^[A-Za-z_]\w*$/.test(word)) return [];
    const notHere = (l: PyLocation) =>
      !(l.path === path && l.line === line && l.column <= startColumn && startColumn < l.endColumn);
    const before = lineText.slice(0, startColumn - 1);

    // 1. Import statements.
    const fromStmt = /^\s*from\s+([.\w]+)\s+import\b/.exec(lineText);
    if (fromStmt) {
      const moduleSpec = fromStmt[1]!;
      const specStart = lineText.indexOf(moduleSpec) + 1;
      if (startColumn < specStart + moduleSpec.length) {
        const upTo = moduleSpec.slice(0, startColumn - specStart + word.length);
        const file = this.moduleFile(absoluteModule(path, upTo));
        return file ? [fileStart(file)] : [];
      }
      const asAlias = new RegExp(`\\bas\\s+${word}\\s*$`).test(before + word);
      const original = asAlias ? /(\w+)\s+as\s*$/.exec(before)?.[1] : word;
      if (original) return this.resolveInModule(absoluteModule(path, moduleSpec), original);
    }
    if (/^\s*import\s/.test(lineText)) {
      const dotted = /([\w.]*)$/.exec(before)![1]! + word;
      const file = this.moduleFile(dotted);
      if (file) return [fileStart(file)];
    }

    const imports = this.imports(path);
    // 2. `alias.name` on an imported module.
    const qualifier = /([A-Za-z_][\w.]*)\.\s*$/.exec(before)?.[1];
    if (qualifier) {
      const [head, ...rest] = qualifier.split('.');
      const imp = imports.get(head!);
      if (imp) {
        const base = imp.name === null ? imp.module : `${imp.module}.${imp.name}`;
        const module = [base, ...rest].join('.');
        if (this.moduleFile(module)) {
          const found = this.resolveInModule(module, word);
          if (found.length) return found.filter(notHere);
        }
      }
      // `self.x`, `obj.method`: no type inference, fall through to the name search.
    } else {
      // 3a. Parameter / local variable of the enclosing function.
      const binding = localBinding(path, this.files.get(path) ?? '', line, word);
      if (binding && notHere(binding)) return [binding];
      if (binding) return [];
      // 3b. Same file (prefer top-level definitions).
      const local = this.symbols(path).filter((s) => s.name === word);
      const top = local.filter((s) => s.indent === 0 && s.kind !== 'assign');
      const pick = (top.length ? top : local).map(loc).filter(notHere);
      if (pick.length) return pick;
      // 4. Imported name.
      const imp = imports.get(word);
      if (imp) {
        const found = this.resolveImport(imp);
        if (found.length) return found;
      }
    }

    // 5. Workspace-wide defs/classes with that name.
    const all: PyLocation[] = [];
    for (const p of this.files.keys()) {
      for (const s of this.symbols(p)) {
        if (s.name === word && s.kind !== 'assign') all.push(loc(s));
        if (all.length >= MAX_FALLBACK) break;
      }
      if (all.length >= MAX_FALLBACK) break;
    }
    return all.filter(notHere);
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * First binding of `word` inside the function enclosing 1-based `line`: a parameter, or an
 * assignment / `for` / `as` target above the line. Null when the line is not in a function or
 * the name is not bound there (then it is a global, an import or a builtin).
 */
export function localBinding(
  path: string,
  source: string,
  line: number,
  word: string,
): PyLocation | null {
  const lines = source.split('\n');
  const indentOf = (t: string) => /^\s*/.exec(t)![0].length;
  const current = lines[line - 1] ?? '';
  let indent = current.trim() ? indentOf(current) : Infinity;
  let defLine = -1;
  for (let i = line - 2; i >= 0; i--) {
    const t = lines[i]!;
    // Blank lines and closing brackets (`) -> None:` of a multi-line signature) don't nest.
    if (!t.trim() || /^\s*[)\]}]/.test(t)) continue;
    const ind = indentOf(t);
    if (ind >= indent) continue;
    if (/^\s*(?:async\s+)?def\s/.test(t)) {
      defLine = i;
      break;
    }
    if (/^\s*class\s/.test(t) || ind === 0) return null;
    indent = ind;
  }
  if (defLine < 0) return null;
  const w = escapeRe(word);
  // Group 1 is the name; the `d` flag gives its exact column.
  const find = (i: number, text: string, re: RegExp): PyLocation | null => {
    const m = re.exec(text);
    const span = m?.indices?.[1];
    if (!span) return null;
    return { path, line: i + 1, column: span[0] + 1, endColumn: span[1] + 1 };
  };
  // Signature: from the `def` line to the line closing the parameter list.
  const paramRe = new RegExp(`(?:^|[(,*])\\s*(${w})(?:\\s*[:=,)]|\\s*$)`, 'd');
  for (let i = defLine; i < Math.min(lines.length, defLine + 15); i++) {
    const text = lines[i]!.replace(/^\s*(?:async\s+)?def\s+\w+/, (s) => ' '.repeat(s.length));
    const found = find(i, text, paramRe);
    if (found) return found;
    if (/\)\s*(?:->[^:]*)?:\s*(?:#.*)?$/.test(lines[i]!)) break;
  }
  // Body, from the top down to the current line: `x =`, `a, x =`, `for x in`, `as x`. A space
  // before `=` is required so keyword arguments on continuation lines (`x=1,`) don't count.
  const bindRe = [
    new RegExp(
      `^\\s*(?:\\(?[\\w\\s,]*,\\s*)?\\(?(${w})(?::[^=]*)?(?:\\s*,[\\w\\s,]*\\)?)?\\s=(?!=)`,
      'd',
    ),
    new RegExp(
      `^\\s*(?:async\\s+)?for\\s+(?:[\\w\\s,()]*[\\s,(])?(${w})\\b[\\w\\s,()]*\\bin\\b`,
      'd',
    ),
    new RegExp(`\\bas\\s+(${w})\\b`, 'd'),
  ];
  for (let i = defLine + 1; i < Math.min(line, lines.length); i++) {
    for (const re of bindRe) {
      const found = find(i, lines[i]!, re);
      if (found) return found;
    }
  }
  return null;
}

function loc(s: PyLocation): PyLocation {
  return { path: s.path, line: s.line, column: s.column, endColumn: s.endColumn };
}

function fileStart(path: string): PyLocation {
  return { path, line: 1, column: 1, endColumn: 1 };
}
