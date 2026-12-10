import { watch, type FSWatcher } from 'node:fs';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import type { FileChangeKind } from '@mock-coding/shared';
import { isIgnoredPath } from './paths.js';

export interface WorkspaceChange {
  path: string;
  kind: FileChangeKind;
  isDir: boolean;
}

/**
 * Recursive watcher on the host side of the bind mount (inotify, Node ≥ 20). Events are
 * debounced per path and classified with lstat; ignored dirs (node_modules, caches…) are dropped.
 */
export class WorkspaceWatcher {
  private watcher: FSWatcher | undefined;
  private readonly pending = new Map<string, NodeJS.Timeout>();
  /** Paths known to exist, to tell `created` from `changed`. */
  private readonly known = new Set<string>();

  constructor(
    private readonly root: string,
    private readonly onChange: (change: WorkspaceChange) => void,
    private readonly debounceMs = 150,
  ) {}

  start(initialPaths: Iterable<string> = []): void {
    for (const p of initialPaths) this.known.add(p);
    this.watcher = watch(this.root, { recursive: true }, (_event, filename) => {
      if (!filename) return;
      const rel = filename.toString().split(path.sep).join('/');
      if (!rel || rel.startsWith('..') || isIgnoredPath(rel)) return;
      const prev = this.pending.get(rel);
      if (prev) clearTimeout(prev);
      this.pending.set(
        rel,
        setTimeout(() => {
          this.pending.delete(rel);
          void this.classify(rel);
        }, this.debounceMs),
      );
    });
    this.watcher.on('error', () => undefined);
  }

  /** Marks a path as existing (e.g. after a write through the file API). */
  markKnown(rel: string): void {
    this.known.add(rel);
  }

  private async classify(rel: string): Promise<void> {
    let st;
    try {
      st = await lstat(path.join(this.root, rel));
    } catch {
      st = null;
    }
    if (!st) {
      if (!this.known.has(rel)) return; // created and deleted within the debounce window
      for (const k of [...this.known])
        if (k === rel || k.startsWith(`${rel}/`)) this.known.delete(k);
      this.emit({ path: rel, kind: 'deleted', isDir: false });
      return;
    }
    if (st.isSymbolicLink()) return;
    const isDir = st.isDirectory();
    const existed = this.known.has(rel);
    this.known.add(rel);
    // A directory "change" (entry added/removed) is reported via its children.
    if (isDir && existed) return;
    this.emit({ path: rel, kind: existed ? 'changed' : 'created', isDir });
  }

  private emit(change: WorkspaceChange): void {
    try {
      this.onChange(change);
    } catch {
      // listener errors must not kill the watcher
    }
  }

  close(): void {
    this.watcher?.close();
    this.watcher = undefined;
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
  }
}
