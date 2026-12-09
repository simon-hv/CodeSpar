import type { FileEntry } from '@mock-coding/shared';
import { useMemo, useState } from 'react';
import { buildTree, type TreeNode } from '../lib/tree';
import { PaneHeader } from './PaneHeader';

export interface FileTreeProps {
  entries: FileEntry[] | undefined;
  truncated?: boolean;
  error?: string;
  activePath: string | null;
  dirtyPaths: ReadonlySet<string>;
  onOpen: (path: string) => void;
}

export function FileTree({
  entries,
  truncated,
  error,
  activePath,
  dirtyPaths,
  onOpen,
}: FileTreeProps) {
  const tree = useMemo(() => buildTree(entries ?? []), [entries]);
  // Directories start expanded (workspaces are small); this holds the collapsed ones.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

  const toggle = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const renderNodes = (nodes: TreeNode[], depth: number) =>
    nodes.map((node) => {
      const isDir = node.type === 'dir';
      const open = isDir && !collapsed.has(node.path);
      const active = node.path === activePath;
      return (
        <li
          key={node.path}
          role="treeitem"
          aria-expanded={isDir ? open : undefined}
          aria-selected={active}
        >
          <button
            type="button"
            title={node.path}
            onClick={() => (isDir ? toggle(node.path) : onOpen(node.path))}
            className={`flex w-full items-center truncate py-0.5 pr-2 text-left hover:bg-ide-border ${
              active ? 'bg-ide-border text-white' : ''
            }`}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
          >
            <span className="mr-1 inline-block w-3 shrink-0 text-ide-muted">
              {isDir ? (open ? '▾' : '▸') : ''}
            </span>
            <span className="truncate">{node.name}</span>
            {dirtyPaths.has(node.path) && (
              <span className="ml-auto pl-2 text-[10px] text-ide-muted" aria-label="unsaved">
                ●
              </span>
            )}
          </button>
          {open && node.children.length > 0 && (
            <ul role="group">{renderNodes(node.children, depth + 1)}</ul>
          )}
        </li>
      );
    });

  return (
    <aside className="flex h-full flex-col bg-ide-panel" aria-label="File tree">
      <PaneHeader>Explorer</PaneHeader>
      <div className="flex-1 overflow-auto py-1 text-sm">
        {error && <p className="px-3 text-xs text-red-400">{error}</p>}
        {!entries && !error && <p className="px-3 text-xs text-ide-muted">Loading…</p>}
        <ul role="tree" aria-label="Workspace files">
          {renderNodes(tree, 0)}
        </ul>
        {truncated && (
          <p className="px-3 pt-2 text-xs text-ide-muted">Tree truncated (too many files).</p>
        )}
      </div>
    </aside>
  );
}
