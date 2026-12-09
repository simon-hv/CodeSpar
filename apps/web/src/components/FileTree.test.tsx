import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileTree } from './FileTree';

afterEach(cleanup);

const entries = [
  { path: 'src', type: 'dir' as const },
  { path: 'src/a.ts', type: 'file' as const, size: 1 },
  { path: 'README.md', type: 'file' as const, size: 1 },
];

describe('FileTree', () => {
  it('renders nested entries, opens files, collapses dirs and marks dirty files', () => {
    const onOpen = vi.fn();
    render(
      <FileTree
        entries={entries}
        activePath="src/a.ts"
        dirtyPaths={new Set(['src/a.ts'])}
        onOpen={onOpen}
      />,
    );
    fireEvent.click(screen.getByTitle('src/a.ts'));
    expect(onOpen).toHaveBeenCalledWith('src/a.ts');
    expect(screen.getByLabelText('unsaved')).toBeTruthy();

    fireEvent.click(screen.getByTitle('src'));
    expect(screen.queryByTitle('src/a.ts')).toBeNull();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.getByTitle('README.md')).toBeTruthy();
  });
});
