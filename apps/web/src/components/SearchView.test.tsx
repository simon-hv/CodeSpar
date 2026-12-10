import type { SearchResponse } from '@mock-coding/shared';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEARCH_DEBOUNCE_MS, SearchView, type SearchParams } from './SearchView';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const RESULT: SearchResponse = {
  files: [
    {
      path: 'src/calc.py',
      matches: [{ line: 2, column: 12, length: 3, preview: 'return add - b', previewStart: 7 }],
    },
    {
      path: 'README.md',
      matches: [
        { line: 1, column: 1, length: 3, preview: 'add things', previewStart: 0 },
        { line: 4, column: 5, length: 3, preview: 'to add', previewStart: 3 },
      ],
    },
  ],
  totalMatches: 3,
  truncated: false,
};

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS + 10);
  });
}

describe('SearchView', () => {
  it('debounces, sends the toggles, renders grouped results and opens a match', async () => {
    const search = vi.fn(async (_p: SearchParams, _s: AbortSignal) => RESULT);
    const onOpenMatch = vi.fn();
    render(<SearchView search={search} focusToken={0} onOpenMatch={onOpenMatch} />);
    const input = screen.getByLabelText('Search query');
    fireEvent.change(input, { target: { value: 'a' } });
    fireEvent.change(input, { target: { value: 'ad' } });
    fireEvent.change(input, { target: { value: 'add' } });
    await flush();
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]![0]).toEqual({
      query: 'add',
      regex: false,
      caseSensitive: false,
      wholeWord: false,
    });
    expect(screen.getByText('3 results in 2 files')).toBeTruthy();
    expect(screen.getByTitle('src/calc.py').textContent).toContain('calc.py');

    fireEvent.click(screen.getByTitle('README.md:4:5'));
    expect(onOpenMatch).toHaveBeenCalledWith('README.md', RESULT.files[1]!.matches[1]);

    fireEvent.click(screen.getByLabelText('Match Case'));
    fireEvent.click(screen.getByLabelText('Match Whole Word'));
    fireEvent.click(screen.getByLabelText('Use Regular Expression'));
    expect(screen.getByLabelText('Use Regular Expression').getAttribute('aria-pressed')).toBe(
      'true',
    );
    await flush();
    expect(search).toHaveBeenCalledTimes(2);
    expect(search.mock.calls[1]![0]).toEqual({
      query: 'add',
      regex: true,
      caseSensitive: true,
      wholeWord: true,
    });

    // Collapse a file group.
    fireEvent.click(screen.getByTitle('README.md'));
    expect(screen.queryByTitle('README.md:4:5')).toBeNull();
  });

  it('shows server errors (invalid regex) and focuses on the shortcut', async () => {
    const search = vi.fn(async () => {
      throw new Error('invalid regular expression');
    });
    const { rerender } = render(
      <SearchView search={search} focusToken={0} onOpenMatch={() => undefined} />,
    );
    fireEvent.change(screen.getByLabelText('Search query'), { target: { value: '(' } });
    await flush();
    expect(screen.getByRole('alert').textContent).toBe('invalid regular expression');

    rerender(<SearchView search={search} focusToken={1} onOpenMatch={() => undefined} />);
    expect(document.activeElement).toBe(screen.getByLabelText('Search query'));
  });
});
