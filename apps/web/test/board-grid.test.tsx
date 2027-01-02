import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BoardGrid } from '#src/BoardGrid.tsx';

/** A board of 2 rows and 3 columns, where only the squares in the first column can be used. */
function show() {
  const choose = vi.fn();
  render(
    <BoardGrid
      label="Board"
      rows={2}
      columns={3}
      square={(row, column) => ({
        label: column === 0 ? 'free' : 'taken',
        ...(column === 0 ? { onClick: () => choose(row, column) } : {}),
      })}
    />,
  );
  return choose;
}

const squares = () => screen.getAllByRole('button');
/** Where the focus is, as [row, column], counted from 0. */
const focused = () => {
  const index = squares().indexOf(document.activeElement as HTMLElement);
  return index === -1 ? null : [Math.floor(index / 3), index % 3];
};
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

describe('BoardGrid', () => {
  it('describes every square, row by row', () => {
    show();
    expect(screen.getByRole('grid', { name: 'Board' })).toBeTruthy();
    expect(screen.getAllByRole('row')).toHaveLength(2);
    expect(squares().map((square) => square.getAttribute('aria-label'))).toEqual([
      'Row 1, column 1: free',
      'Row 1, column 2: taken',
      'Row 1, column 3: taken',
      'Row 2, column 1: free',
      'Row 2, column 2: taken',
      'Row 2, column 3: taken',
    ]);
  });

  it('reports a click on a square that can be used, and ignores the others', () => {
    const choose = show();
    fireEvent.click(squares()[3]!);
    fireEvent.click(squares()[1]!);
    expect(choose.mock.calls).toEqual([[1, 0]]);
    const disabled = squares().map((square) => square.getAttribute('aria-disabled'));
    expect(disabled).toEqual(['false', 'true', 'true', 'false', 'true', 'true']);
  });

  it('moves between squares with the keyboard, and stops at the edges', () => {
    show();
    act(() => squares()[0]!.focus());
    for (const [key, where] of [
      ['ArrowUp', [0, 0]],
      ['ArrowLeft', [0, 0]],
      ['ArrowRight', [0, 1]],
      ['ArrowDown', [1, 1]],
      ['ArrowDown', [1, 1]],
      ['End', [1, 2]],
      ['ArrowRight', [1, 2]],
      ['ArrowUp', [0, 2]],
      ['Home', [0, 0]],
    ] as const) {
      press(key);
      expect(focused(), key).toEqual(where);
    }
  });

  it('is one stop for Tab: the square that last had the focus', () => {
    show();
    const stops = () => squares().flatMap((square, i) => (square.tabIndex === 0 ? [i] : []));
    expect(stops()).toEqual([0]);
    act(() => squares()[4]!.focus());
    expect(stops()).toEqual([4]);
  });

  it('leaves other keys to the browser', () => {
    show();
    act(() => squares()[0]!.focus());
    expect(press('ArrowRight'), 'the page would scroll').toBe(false);
    expect(press('Tab')).toBe(true);
  });
});
