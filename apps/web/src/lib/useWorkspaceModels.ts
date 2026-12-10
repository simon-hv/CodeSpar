import type { FileEntry } from '@mock-coding/shared';
import * as monaco from 'monaco-editor';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { EditorTab } from './editorTabs';
import { languageForPath } from './language';
import { MODEL_PREFIX, modelUri, pickIndexedFiles, workspacePathOf } from './workspaceIndex';

const CONCURRENCY = 6;
const TS_LIKE = new Set(['typescript', 'javascript']);

interface WorkspaceIndexStatus {
  indexed: number;
  /** Source files left out by the caps (go-to-definition can't reach them). */
  skipped: number;
}

const uriOf = (path: string) => monaco.Uri.parse(modelUri(path));
const workspaceModels = () =>
  monaco.editor.getModels().filter((m) => m.uri.toString().startsWith(MODEL_PREFIX));

/** Push models to the TS/JS workers so imports resolve before the file is ever opened. */
async function syncTsWorkers(uris: monaco.Uri[]) {
  if (!uris.length) return;
  const getters = [monaco.typescript.getTypeScriptWorker, monaco.typescript.getJavaScriptWorker];
  for (const getWorker of getters) {
    // A language mode registers asynchronously after its first model; JS may never register.
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        const worker = await getWorker();
        await worker(...uris);
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
  }
}

function replaceContent(model: monaco.editor.ITextModel, content: string) {
  if (model.isDisposed() || model.getValue() === content) return;
  // An undoable edit, so an open tab keeps its undo stack.
  model.pushEditOperations([], [{ range: model.getFullModelRange(), text: content }], () => null);
}

/**
 * Loads the workspace's source files (capped, see `pickIndexedFiles`) as background Monaco
 * models so cross-file go-to-definition works, and keeps them in sync: open tabs follow their
 * buffer, closed files follow the disk (tree diffs + `refresh` on watcher events). Every
 * workspace model is disposed on unmount (the next session reuses the same URIs).
 */
export function useWorkspaceModels(opts: {
  entries: readonly FileEntry[] | undefined;
  live: boolean;
  tabs: readonly EditorTab[];
  readFile: (path: string) => Promise<string>;
}) {
  const { entries, live, tabs, readFile } = opts;
  const openPaths = useRef(new Set<string>());
  const [status, setStatus] = useState<WorkspaceIndexStatus>({ indexed: 0, skipped: 0 });

  /** Re-read a closed file from disk; open tabs have their own reload flow. */
  const refresh = useCallback(
    async (path: string) => {
      if (!monaco.editor.getModel(uriOf(path)) || openPaths.current.has(path)) return;
      try {
        const content = await readFile(path);
        const model = monaco.editor.getModel(uriOf(path));
        if (model && !openPaths.current.has(path)) replaceContent(model, content);
      } catch {
        // Deleted: the tree refetch disposes the model.
      }
    },
    [readFile],
  );

  // Open tabs: the model follows the tab buffer (the editor only syncs the visible one).
  // Closed tabs: back to the disk content (the buffer may have been discarded unsaved).
  useEffect(() => {
    const open = new Set(tabs.map((t) => t.path));
    const closed = [...openPaths.current].filter((p) => !open.has(p));
    openPaths.current = open;
    for (const t of tabs) {
      if (t.loading || t.error) continue;
      const model = monaco.editor.getModel(uriOf(t.path));
      if (model) replaceContent(model, t.content);
    }
    for (const path of closed) void refresh(path);
  }, [tabs, refresh]);

  // Load new files / drop deleted ones whenever the tree changes.
  useEffect(() => {
    if (!live || !entries) return;
    let cancelled = false;
    const { paths, skipped } = pickIndexedFiles(entries);
    const wanted = new Set(paths);
    for (const m of workspaceModels()) {
      const p = workspacePathOf(m.uri.path);
      if (p !== null && !wanted.has(p) && !openPaths.current.has(p)) m.dispose();
    }
    const missing = paths.filter((p) => !monaco.editor.getModel(uriOf(p)));
    const load = async () => {
      const created: monaco.Uri[] = [];
      let next = 0;
      const loop = async () => {
        while (!cancelled && next < missing.length) {
          const path = missing[next++]!;
          try {
            const content = await readFile(path);
            if (cancelled || monaco.editor.getModel(uriOf(path))) continue;
            const model = monaco.editor.createModel(content, languageForPath(path), uriOf(path));
            if (TS_LIKE.has(model.getLanguageId())) created.push(model.uri);
          } catch {
            // Unreadable (deleted meanwhile…): go-to-definition just won't reach it.
          }
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, loop));
      if (cancelled) return;
      setStatus({ indexed: paths.length, skipped });
      await syncTsWorkers(created);
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [entries, live, readFile]);

  useEffect(
    () => () => {
      for (const m of workspaceModels()) m.dispose();
    },
    [],
  );

  return { status, refresh };
}
