import type { SearchMatch, SearchResponse } from '@mock-coding/shared';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PaneHeader } from './PaneHeader';

export interface SearchParams {
  query: string;
  regex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
}

export interface SearchViewProps {
  /** Runs one search (the page binds it to the session). */
  search: (params: SearchParams, signal: AbortSignal) => Promise<SearchResponse>;
  disabled?: boolean;
  /** Bumped by Ctrl/Cmd+Shift+F: focus and select the query input. */
  focusToken: number;
  onOpenMatch: (path: string, match: SearchMatch) => void;
}

export const SEARCH_DEBOUNCE_MS = 300;

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** VS Code style Search view: query + Aa / ab / .* toggles, results grouped by file. */
export function SearchView({ search, disabled, focusToken, onOpenMatch }: SearchViewProps) {
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  /** Last answer and the request it belongs to (stale answers are simply not shown). */
  const [answer, setAnswer] = useState<{
    key: string;
    result: SearchResponse | null;
    error: string | null;
  } | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const inputRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef(search);
  useEffect(() => {
    searchRef.current = search;
  });

  useEffect(() => {
    if (focusToken === 0) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusToken]);

  // Debounced search; a newer query aborts the request in flight.
  const active = Boolean(query) && !disabled;
  const key = JSON.stringify([query, regex, caseSensitive, wholeWord]);
  useEffect(() => {
    if (!active) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      searchRef
        .current({ query, regex, caseSensitive, wholeWord }, abort.signal)
        .then((result) => {
          setAnswer({ key, result, error: null });
          setCollapsed(new Set());
        })
        .catch((err: unknown) => {
          if (!abort.signal.aborted) setAnswer({ key, result: null, error: errorText(err) });
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [active, key, query, regex, caseSensitive, wholeWord]);

  const current = active && answer?.key === key ? answer : null;
  const loading = active && !current;
  // While the next query runs, keep the previous results on screen (less flicker).
  const result = active ? (current ? current.result : (answer?.result ?? null)) : null;
  const error = current?.error ?? null;

  const toggleFile = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const fileCount = result?.files.length ?? 0;
  const summary = result
    ? result.totalMatches === 0
      ? 'No results found.'
      : `${result.totalMatches} result${result.totalMatches > 1 ? 's' : ''} in ${fileCount} file${
          fileCount > 1 ? 's' : ''
        }${result.truncated ? ' (results capped: refine the search)' : ''}`
    : null;

  return (
    <aside className="flex h-full flex-col bg-ide-panel" aria-label="Search">
      <PaneHeader>Search</PaneHeader>
      <div className="shrink-0 px-2 pt-2 pb-1">
        <div className="flex items-center rounded border border-ide-input-border bg-ide-input focus-within:border-ide-accent">
          <input
            ref={inputRef}
            type="text"
            value={query}
            disabled={disabled}
            placeholder="Search"
            aria-label="Search query"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setQuery('');
            }}
            className="min-w-0 flex-1 bg-transparent px-2 py-1 text-[13px] text-ide-text outline-none placeholder:text-ide-faint"
          />
          <Toggle label="Match Case" pressed={caseSensitive} onChange={setCaseSensitive}>
            Aa
          </Toggle>
          <Toggle label="Match Whole Word" pressed={wholeWord} onChange={setWholeWord}>
            <span className="underline underline-offset-2">ab</span>
          </Toggle>
          <Toggle label="Use Regular Expression" pressed={regex} onChange={setRegex}>
            .*
          </Toggle>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto pb-2 text-[13px]">
        {disabled && <p className="px-3 text-xs text-ide-muted">Session ended.</p>}
        {error && (
          <p role="alert" className="px-3 text-xs text-ide-error">
            {error}
          </p>
        )}
        {summary && (
          <p className="px-3 pb-1 text-xs text-ide-muted" aria-live="polite">
            {loading ? 'Searching… ' : ''}
            {summary}
          </p>
        )}
        {!summary && loading && <p className="px-3 text-xs text-ide-muted">Searching…</p>}
        {result && result.files.length > 0 && (
          <ul role="tree" aria-label="Search results">
            {result.files.map((file) => {
              const open = !collapsed.has(file.path);
              const slash = file.path.lastIndexOf('/');
              const name = file.path.slice(slash + 1);
              const dir = slash > 0 ? file.path.slice(0, slash) : '';
              return (
                <li key={file.path} role="treeitem" aria-expanded={open} aria-selected={false}>
                  <button
                    type="button"
                    title={file.path}
                    onClick={() => toggleFile(file.path)}
                    className="flex w-full items-center gap-1 py-0.5 pr-2 pl-2 text-left hover:bg-ide-hover"
                  >
                    <span className="inline-block w-3 shrink-0 text-ide-muted">
                      {open ? '▾' : '▸'}
                    </span>
                    <span className="truncate text-ide-text">{name}</span>
                    {dir && <span className="truncate text-xs text-ide-faint">{dir}</span>}
                    <span className="ml-auto shrink-0 rounded-full bg-ide-control px-1.5 text-[11px] leading-4 text-white">
                      {file.matches.length}
                    </span>
                  </button>
                  {open && (
                    <ul role="group">
                      {file.matches.map((m) => (
                        <li key={`${m.line}:${m.column}`} role="treeitem" aria-selected={false}>
                          <button
                            type="button"
                            title={`${file.path}:${m.line}:${m.column}`}
                            onClick={() => onOpenMatch(file.path, m)}
                            className="block w-full truncate py-0.5 pr-2 pl-8 text-left whitespace-pre text-ide-muted hover:bg-ide-hover"
                          >
                            <MatchPreview match={m} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}

function MatchPreview({ match }: { match: SearchMatch }) {
  const { preview, previewStart, length } = match;
  return (
    <>
      {preview.slice(0, previewStart)}
      <mark className="rounded-sm bg-[#623315] text-ide-text">
        {preview.slice(previewStart, previewStart + length)}
      </mark>
      {preview.slice(previewStart + length)}
    </>
  );
}

function Toggle({
  label,
  pressed,
  onChange,
  children,
}: {
  label: string;
  pressed: boolean;
  onChange: (value: boolean) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={() => onChange(!pressed)}
      className={`mr-0.5 flex h-5 min-w-5 items-center justify-center rounded border px-0.5 font-mono text-[12px] ${
        pressed
          ? 'border-ide-accent bg-[#24547c] text-white'
          : 'border-transparent text-ide-muted hover:bg-ide-control'
      }`}
    >
      {children}
    </button>
  );
}
