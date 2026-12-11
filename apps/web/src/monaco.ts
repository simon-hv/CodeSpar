// Bundle Monaco locally instead of loading it from a CDN (the app must work offline, e.g.
// on a private network). Each language service needs its own worker, otherwise its requests
// hit the base editor worker and throw "Missing requestHandler".
import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import './monaco.css';
import { PyWorkspace } from './lib/pyDefinitions';
import { modelUri, workspacePathOf } from './lib/workspaceIndex';

self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    switch (label) {
      case 'typescript':
      case 'javascript':
        return new TsWorker();
      case 'json':
        return new JsonWorker();
      case 'css':
      case 'scss':
      case 'less':
        return new CssWorker();
      case 'html':
      case 'handlebars':
      case 'razor':
        return new HtmlWorker();
      default:
        return new EditorWorker();
    }
  },
};

// Workspace sources are loaded as models (useWorkspaceModels) so the TS worker resolves
// cross-file imports for go-to-definition. Problems import with explicit `.ts`/`.js`
// extensions (ESM), hence bundler resolution + allowImportingTsExtensions. node_modules are not
// in the browser, so semantic diagnostics stay off (package imports would be underlined red).
const BUNDLER_RESOLUTION = 100 as monaco.typescript.ModuleResolutionKind;
for (const defaults of [
  monaco.typescript.typescriptDefaults,
  monaco.typescript.javascriptDefaults,
]) {
  defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
  defaults.setCompilerOptions({
    target: monaco.typescript.ScriptTarget.ESNext,
    module: monaco.typescript.ModuleKind.ESNext,
    moduleResolution: BUNDLER_RESOLUTION,
    allowImportingTsExtensions: true,
    allowJs: true,
    checkJs: false,
    jsx: monaco.typescript.JsxEmit.ReactJSX,
    esModuleInterop: true,
    resolveJsonModule: true,
    allowNonTsExtensions: true,
    noEmit: true,
  });
  // Sync every TS/JS model to the worker when it starts, not only the one being queried.
  defaults.setEagerModelSync(true);
}

// Python has no language service in Monaco: resolve definitions from the loaded models. The
// provider runs on every Ctrl/Cmd+hover, so the parsed workspace is reused until a model changes.
let pyCache: { key: string; workspace: PyWorkspace } | null = null;
function pyWorkspace(): PyWorkspace {
  const models = monaco.editor
    .getModels()
    .filter((m) => m.getLanguageId() === 'python' && workspacePathOf(m.uri.path) !== null);
  const key = models.map((m) => `${m.uri.path}@${m.getVersionId()}`).join('|');
  if (pyCache?.key !== key) {
    const files = new Map(models.map((m) => [workspacePathOf(m.uri.path)!, m.getValue()]));
    pyCache = { key, workspace: new PyWorkspace(files) };
  }
  return pyCache.workspace;
}

monaco.languages.registerDefinitionProvider('python', {
  provideDefinition(model, position) {
    const word = model.getWordAtPosition(position);
    const path = workspacePathOf(model.uri.path);
    if (!word || path === null) return [];
    const found = pyWorkspace().findDefinitions(
      path,
      position.lineNumber,
      model.getLineContent(position.lineNumber),
      word.word,
      word.startColumn,
    );
    return found.map((l) => ({
      uri: monaco.Uri.parse(modelUri(l.path)),
      range: new monaco.Range(l.line, l.column, l.line, l.endColumn),
    }));
  },
});

loader.config({ monaco });
