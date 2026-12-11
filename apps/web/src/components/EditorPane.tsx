import Editor, { type OnMount } from '@monaco-editor/react';
import type * as MonacoApi from 'monaco-editor';
import { useCallback, useEffect, useRef } from 'react';
import { attachChangeMarkers, type BaselineLoader } from '../lib/changeMarkers';
import { isDirty, type EditorTab } from '../lib/editorTabs';
import { languageForPath } from '../lib/language';
import { closeTabShortcutLabel, isMacPlatform } from '../lib/shortcuts';
import { modelUri, workspacePathOf } from '../lib/workspaceIndex';

export interface EditorPaneProps {
  tabs: EditorTab[];
  active: string | null;
  onActivate: (path: string) => void;
  onClose: (path: string) => void;
  onChange: (path: string, content: string) => void;
  onSave: (path: string) => void;
  onResolveConflict: (path: string, choice: 'disk' | 'mine') => void;
  /** Go to a range (Search view result): applied once the file's model is in the editor. */
  reveal?: EditorReveal | null;
  /** Go to definition / peek "open" landed in another workspace file. */
  onOpenLocation?: (location: EditorLocation) => void;
  /** Session-start content of a file, for the gutter change markers (none when omitted). */
  loadBaseline?: BaselineLoader;
}

export interface EditorLocation {
  path: string;
  line: number;
  column: number;
  /** Selection end (defaults to `line` / `column`: a caret). */
  endLine?: number;
  endColumn?: number;
}

export interface EditorReveal extends EditorLocation {
  /** Distinguishes two clicks on the same result. */
  seq: number;
}

/** Ctrl/Cmd+W only reaches the page in an installed app window or fullscreen: show the
 * alternative that always works (see lib/shortcuts). */
const closeTitle = `Close (${closeTabShortcutLabel(isMacPlatform())})`;

/** Monaco models live at `file:///workspace/<path>` (one per file: tabs + background index). */
const modelPath = modelUri;

export function EditorPane(props: EditorPaneProps) {
  const { tabs, active } = props;
  const tab = tabs.find((t) => t.path === active);
  // Monaco's keybinding is registered once on mount: read the latest props through a ref.
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });

  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);

  // Monaco can mount while the pane is still 0-height and then pin its DOM to 5px, which makes
  // the editor invisible. Re-assert the full size and relayout whenever the pane changes size.
  const relayout = useCallback(() => {
    const dom = document.querySelector<HTMLElement>('.monaco-editor');
    if (!dom) return;
    dom.style.width = '100%';
    dom.style.height = '100%';
    editorRef.current?.layout();
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const observer = new ResizeObserver(relayout);
    observer.observe(host);
    const id = setTimeout(relayout, 0);
    return () => {
      observer.disconnect();
      clearTimeout(id);
    };
  }, [relayout]);

  // The file may still be loading (or the editor mounting) when a result is clicked: try on
  // every render and on mount, apply once when the editor shows that file's model.
  const appliedReveal = useRef<number | null>(null);
  const applyReveal = useCallback(() => {
    const reveal = latest.current.reveal;
    const editor = editorRef.current;
    if (!reveal || !editor || appliedReveal.current === reveal.seq) return;
    const model = editor.getModel();
    if (!model || model.uri.path !== `/workspace/${reveal.path}`) return;
    appliedReveal.current = reveal.seq;
    const range = {
      startLineNumber: reveal.line,
      startColumn: reveal.column,
      endLineNumber: reveal.endLine ?? reveal.line,
      endColumn: reveal.endColumn ?? reveal.column,
    };
    editor.setSelection(range);
    editor.focus();
    // Right after a model switch the view isn't laid out yet: revealing now scrolls the line
    // horizontally as if the viewport were a few characters wide.
    requestAnimationFrame(() => {
      if (editor.getModel() !== model) return;
      editor.setScrollLeft(0);
      editor.revealRangeInCenterIfOutsideViewport(range);
    });
  }, []);
  useEffect(() => {
    applyReveal();
  });

  // The standalone editor can't switch files by itself: definitions in another file (Ctrl/Cmd
  // +click, F12, "open" from peek) come through this opener and open the file's tab.
  const opener = useRef<{ dispose(): void } | null>(null);
  useEffect(() => () => opener.current?.dispose(), []);

  const onMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      const path = latest.current.active;
      if (path) latest.current.onSave(path);
    });
    opener.current?.dispose();
    const handler: MonacoApi.editor.ICodeEditorOpener = {
      openCodeEditor(source, resource, selectionOrPosition) {
        const path = workspacePathOf(resource.path);
        const onOpen = latest.current.onOpenLocation;
        // Same file: let Monaco move the cursor itself.
        if (
          source !== editorRef.current ||
          resource.toString() === source.getModel()?.uri.toString() ||
          resource.scheme !== 'file' ||
          path === null ||
          !onOpen
        ) {
          return false;
        }
        const s = selectionOrPosition;
        const location: EditorLocation =
          s && 'startLineNumber' in s
            ? {
                path,
                line: s.startLineNumber,
                column: s.startColumn,
                endLine: s.endLineNumber,
                endColumn: s.endColumn,
              }
            : { path, line: s?.lineNumber ?? 1, column: s?.column ?? 1 };
        onOpen(location);
        return true;
      },
    };
    opener.current = (monaco as typeof MonacoApi).editor.registerEditorOpener(handler);
    // Added / modified / deleted lines vs the session-start file (VS Code dirty diff).
    const markers = attachChangeMarkers(editor, () => latest.current.loadBaseline);
    editor.onDidDispose(() => markers.dispose());
    requestAnimationFrame(relayout);
    applyReveal();
  };

  return (
    <section className="flex h-full flex-col bg-ide-bg" aria-label="Editor">
      <div
        role="tablist"
        aria-label="Open files"
        className="flex h-8 shrink-0 items-end overflow-x-auto border-b border-ide-border bg-ide-panel"
      >
        {tabs.map((t) => {
          const dirty = isDirty(t);
          const selected = t.path === active;
          return (
            <div
              key={t.path}
              role="tab"
              aria-selected={selected}
              title={dirty ? `${t.path} (unsaved)` : t.path}
              data-dirty={dirty || undefined}
              onClick={() => props.onActivate(t.path)}
              onAuxClick={(e) => {
                if (e.button === 1) props.onClose(t.path);
              }}
              className={`group flex cursor-pointer items-center gap-1.5 border-r border-t-2 border-r-ide-border px-3 py-1 text-xs whitespace-nowrap ${
                selected
                  ? 'border-t-ide-accent bg-ide-bg text-white'
                  : 'border-t-transparent text-ide-muted hover:text-ide-text'
              }`}
            >
              <span>{t.path.split('/').pop()}</span>
              <button
                type="button"
                aria-label={`Close ${t.path}`}
                title={closeTitle}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onClose(t.path);
                }}
                className="flex h-4 w-4 items-center justify-center rounded hover:bg-ide-border"
              >
                {dirty ? (
                  <>
                    <span className="group-hover:hidden" aria-hidden data-testid="dirty-marker">
                      ●
                    </span>
                    <span className="hidden group-hover:inline" aria-hidden>
                      ×
                    </span>
                  </>
                ) : (
                  <span className="opacity-60" aria-hidden>
                    ×
                  </span>
                )}
              </button>
            </div>
          );
        })}
      </div>

      {tab?.conflict && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-3 border-b border-amber-700 bg-amber-950 px-3 py-1.5 text-xs text-amber-200"
        >
          <span className="flex-1">
            {tab.conflict.kind === 'changed'
              ? `${tab.path} changed on disk while you had unsaved edits.`
              : `${tab.path} was deleted on disk.`}
          </span>
          <button
            type="button"
            className="rounded bg-amber-700 px-2 py-0.5 text-white"
            onClick={() => props.onResolveConflict(tab.path, 'disk')}
          >
            {tab.conflict.kind === 'changed' ? 'Reload from disk' : 'Close tab'}
          </button>
          <button
            type="button"
            className="rounded bg-ide-border px-2 py-0.5 text-white"
            onClick={() => props.onResolveConflict(tab.path, 'mine')}
          >
            Keep my version
          </button>
        </div>
      )}

      <div ref={hostRef} className="relative min-h-0 flex-1">
        {!tab && (
          <div className="flex h-full items-center justify-center text-sm text-ide-muted">
            Open a file from the explorer.
          </div>
        )}
        {tab?.error && <div className="p-4 text-sm text-red-400">{tab.error}</div>}
        {tab?.loading && <div className="p-4 text-sm text-ide-muted">Loading {tab.path}…</div>}
        {tab && !tab.loading && !tab.error && (
          <Editor
            path={modelPath(tab.path)}
            language={languageForPath(tab.path)}
            value={tab.content}
            theme="vs-dark"
            // Models are shared with the background index (useWorkspaceModels disposes them).
            keepCurrentModel
            onMount={onMount}
            onChange={(value) => props.onChange(tab.path, value ?? '')}
            options={{
              fontSize: 13,
              fontFamily: "'JetBrains Mono Variable', ui-monospace, Menlo, monospace",
              minimap: { enabled: false },
              automaticLayout: true,
              scrollBeyondLastLine: false,
            }}
          />
        )}
      </div>
    </section>
  );
}
