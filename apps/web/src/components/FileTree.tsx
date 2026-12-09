import { PaneHeader } from './PaneHeader';

// Placeholder tree until the file API exists.
const DUMMY_TREE = [
  { name: 'src', depth: 0, dir: true },
  { name: 'index.ts', depth: 1, dir: false, active: true },
  { name: 'utils.ts', depth: 1, dir: false },
  { name: 'tests', depth: 0, dir: true },
  { name: 'index.test.ts', depth: 1, dir: false },
  { name: 'package.json', depth: 0, dir: false },
];

export function FileTree() {
  return (
    <aside className="flex h-full flex-col bg-ide-panel" aria-label="File tree">
      <PaneHeader>Explorer</PaneHeader>
      <ul className="flex-1 overflow-auto py-1 text-sm">
        {DUMMY_TREE.map((node) => (
          <li
            key={`${node.depth}-${node.name}`}
            className={`cursor-default truncate py-0.5 pr-2 hover:bg-ide-border ${
              node.active ? 'bg-ide-border text-white' : ''
            }`}
            style={{ paddingLeft: `${12 + node.depth * 14}px` }}
          >
            <span className="mr-1.5 inline-block w-3 text-ide-muted">{node.dir ? '▾' : ''}</span>
            {node.name}
          </li>
        ))}
      </ul>
    </aside>
  );
}
