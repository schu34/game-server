import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

export type Square = {
  /** What's on the square, for screen readers, such as "black king". */
  label: string;
  content?: ReactNode;
  className?: string;
  /** Leave it out if the player can't do anything here now. */
  onClick?: (() => void) | undefined;
};

type BoardGridProps = {
  label: string;
  rows: number;
  columns: number;
  square(row: number, column: number): Square;
  className?: string;
};

/**
 * A board of squares that are buttons. The arrow keys move between them, so the whole board is one stop for Tab.
 * Squares that do nothing are `aria-disabled` rather than `disabled`, which would make them lose the focus after a move.
 */
export function BoardGrid({ label, rows, columns, square, className = '' }: BoardGridProps) {
  const grid = useRef<HTMLDivElement>(null);
  const [tabStop, setTabStop] = useState(0);

  function onKeyDown(event: KeyboardEvent) {
    const row = Math.floor(tabStop / columns);
    const column = tabStop % columns;
    const target = {
      ArrowUp: [row - 1, column],
      ArrowDown: [row + 1, column],
      ArrowLeft: [row, column - 1],
      ArrowRight: [row, column + 1],
      Home: [row, 0],
      End: [row, columns - 1],
    }[event.key];
    if (!target) return;
    event.preventDefault(); // or the page would scroll
    const [nextRow, nextColumn] = target as [number, number];
    if (nextRow < 0 || nextRow >= rows || nextColumn < 0 || nextColumn >= columns) return;
    grid.current?.querySelectorAll('button')[nextRow * columns + nextColumn]?.focus();
  }

  return (
    <div
      ref={grid}
      role="grid"
      aria-label={label}
      className={`board ${className}`}
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      onKeyDown={onKeyDown}
    >
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} role="row">
          {Array.from({ length: columns }, (_, column) => {
            const index = row * columns + column;
            const { label, content, className = '', onClick } = square(row, column);
            return (
              <div key={column} role="gridcell">
                <button
                  type="button"
                  className={`square ${className}`}
                  aria-label={`Row ${row + 1}, column ${column + 1}: ${label}`}
                  aria-disabled={!onClick}
                  tabIndex={index === tabStop ? 0 : -1}
                  onFocus={() => setTabStop(index)}
                  onClick={onClick}
                >
                  {content}
                </button>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
