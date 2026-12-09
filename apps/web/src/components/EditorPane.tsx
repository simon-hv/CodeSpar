import Editor from '@monaco-editor/react';

const DUMMY_FILE = `// Dummy file: the real workspace is loaded once sessions exist.
export function paginate<T>(items: T[], page: number, size: number): T[] {
  const start = page * size;
  return items.slice(start, start + size);
}
`;

export function EditorPane() {
  return (
    <section className="flex h-full flex-col bg-ide-bg" aria-label="Editor">
      <div className="flex h-8 shrink-0 items-end border-b border-ide-border bg-ide-panel">
        <span className="border-r border-t-2 border-r-ide-border border-t-ide-accent bg-ide-bg px-3 py-1 text-xs text-white">
          index.ts
        </span>
      </div>
      <div className="min-h-0 flex-1">
        <Editor
          path="src/index.ts"
          defaultLanguage="typescript"
          defaultValue={DUMMY_FILE}
          theme="vs-dark"
          options={{
            fontSize: 13,
            minimap: { enabled: false },
            automaticLayout: true,
            scrollBeyondLastLine: false,
          }}
        />
      </div>
    </section>
  );
}
