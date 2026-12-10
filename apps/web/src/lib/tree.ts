import type { FileEntry } from '@mock-coding/shared';

export interface TreeNode {
  name: string;
  path: string;
  type: 'file' | 'dir';
  children: TreeNode[];
}

/**
 * Builds a nested tree from the flat list returned by `GET /files`. Directories sort before
 * files, each group alphabetically. Missing parent dirs are synthesised.
 */
export function buildTree(entries: FileEntry[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', type: 'dir', children: [] };
  const dirs = new Map<string, TreeNode>([['', root]]);

  const ensureDir = (path: string): TreeNode => {
    const existing = dirs.get(path);
    if (existing) return existing;
    const slash = path.lastIndexOf('/');
    const parent = ensureDir(slash === -1 ? '' : path.slice(0, slash));
    const node: TreeNode = { name: path.slice(slash + 1), path, type: 'dir', children: [] };
    parent.children.push(node);
    dirs.set(path, node);
    return node;
  };

  for (const entry of entries) {
    if (entry.type === 'dir') {
      ensureDir(entry.path);
      continue;
    }
    const slash = entry.path.lastIndexOf('/');
    const parent = ensureDir(slash === -1 ? '' : entry.path.slice(0, slash));
    parent.children.push({
      name: entry.path.slice(slash + 1),
      path: entry.path,
      type: 'file',
      children: [],
    });
  }

  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) =>
      a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1,
    );
    for (const n of nodes) sort(n.children);
  };
  sort(root.children);
  return root.children;
}

/** All ancestor directory paths of `path` (`a/b/c.ts` → `['a', 'a/b']`). */
export function ancestors(path: string): string[] {
  const parts = path.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
}
