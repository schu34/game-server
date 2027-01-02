import type { ReactNode } from 'react';
import { usePhaseState } from '@gs/react';
import {
  canPlace,
  sameCell,
  SHIP_NAMES,
  shipAt,
  SHIPS,
  SIZE,
  type BattleshipMove,
  type BattleshipView,
  type Cell,
  type Fleet,
  type Placement,
  type VisibleShot,
} from '@gs/game-battleship';
import type { PlayerId } from '@gs/sdk';
import { BoardGrid } from '#src/BoardGrid.tsx';
import { defineGameUi, type BoardProps } from '#src/game-ui.ts';
import { randomFleet } from '#src/games/battleship/fleet.ts';
import '#src/games/battleship/battleship.css';

type Props = BoardProps<BattleshipView, BattleshipMove>;

function Board(props: Props) {
  const { view, canMove, move, nameOf } = props;
  const { stage, order, placed, fleets, shots, sunk } = view.state;
  if (stage === 'placing' && view.you !== null && !placed.includes(view.you)) return <PlaceShips {...props} />;

  // The board you fire at comes first.
  const owners = [...order].sort((a, b) => Number(a === view.you) - Number(b === view.you));
  return (
    <div className="seas">
      {owners.map((owner) => {
        const shooter = order.find((player) => player !== owner)!;
        const canFire = canMove && stage === 'firing' && shooter === view.you;
        return (
          <section key={owner}>
            <h2>{owner === view.you ? 'Your ships' : `${nameOf(owner)}’s ships`}</h2>
            <Sea
              label={owner === view.you ? 'Your ships' : `${nameOf(owner)}’s ships`}
              fleet={fleets[owner] ?? {}}
              shots={shots[shooter]!}
              onClick={(cell) => (canFire ? () => move({ fire: cell }) : undefined)}
            />
            <LastShot shot={shots[shooter]!.at(-1)} />
            <ul className="ship-list" aria-label="Ships">
              {SHIP_NAMES.map((ship) => (
                <li key={ship} className={sunk[owner]!.includes(ship) ? 'sunk' : ''}>
                  {ship} ({SHIPS[ship]}){sunk[owner]!.includes(ship) && ', sunk'}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

const LastShot = ({ shot }: { shot: VisibleShot | undefined }): ReactNode => (
  <p className="muted">
    {shot
      ? `Last shot: row ${shot.row + 1}, column ${shot.column + 1}, a ${shot.hit ? 'hit' : 'miss'}.`
      : 'No shots yet.'}
  </p>
);

type SeaProps = {
  label: string;
  fleet: Partial<Fleet>;
  shots: readonly VisibleShot[];
  /** What clicking a square that hasn't been fired at does, if anything. */
  onClick(cell: Cell): (() => void) | undefined;
};

function Sea({ label, fleet, shots, onClick }: SeaProps) {
  return (
    <BoardGrid
      label={label}
      rows={SIZE}
      columns={SIZE}
      className="sea"
      square={(row, column) => {
        const cell = { row, column };
        const shot = shots.find((other) => sameCell(other, cell));
        const ship = shipAt(fleet, cell);
        const action = shot ? undefined : onClick(cell);
        const result = shot && (shot.hit ? 'hit' : 'miss');
        return {
          label: [ship ?? (shot ? undefined : 'unknown'), result].filter(Boolean).join(', '),
          content: shot && (shot.hit ? '✕' : '•'),
          className: [ship && 'ship', result, shot && shot === shots.at(-1) && 'last', action && 'available']
            .filter(Boolean)
            .join(' '),
          onClick: action,
        };
      }}
    />
  );
}

function PlaceShips({ view, canMove, move }: Props) {
  const [fleet, setFleet] = usePhaseState<Partial<Fleet>>(view.phase, {});
  const [direction, setDirection] = usePhaseState<Placement['direction']>(view.phase, 'across');
  const [chosen, setChosen] = usePhaseState(view.phase, SHIP_NAMES[0]!);
  const complete = SHIP_NAMES.every((ship) => fleet[ship]);

  function place(cell: Cell) {
    const next = { ...fleet, [chosen]: { ...cell, direction } };
    setFleet(next);
    setChosen(SHIP_NAMES.find((ship) => !next[ship]) ?? chosen);
  }

  return (
    <section className="placing">
      <p>Choose a ship, then the square for its top or left end. Nobody else can see where you put them.</p>
      <fieldset className="ship-choice">
        <legend>Ship</legend>
        {SHIP_NAMES.map((ship) => (
          <label key={ship} className="checkbox">
            <input type="radio" name="ship" checked={ship === chosen} onChange={() => setChosen(ship)} />
            {ship} ({SHIPS[ship]}){fleet[ship] && ' ✓'}
          </label>
        ))}
      </fieldset>
      <div className="buttons">
        <button type="button" onClick={() => setDirection(direction === 'across' ? 'down' : 'across')}>
          Direction: {direction}
        </button>
        <button type="button" onClick={() => setFleet(randomFleet())}>
          Place at random
        </button>
      </div>
      <Sea
        label="Your ships"
        fleet={fleet}
        shots={[]}
        onClick={(cell) => (canPlace(fleet, chosen, { ...cell, direction }) ? () => place(cell) : undefined)}
      />
      <button
        type="button"
        className="primary"
        disabled={!complete || !canMove}
        onClick={() => move({ ships: fleet as Fleet })}
      >
        Ready
      </button>
    </section>
  );
}

function playerNote({ stage, placed, sunk }: BattleshipView, player: PlayerId): string {
  if (stage === 'placing') return placed.includes(player) ? 'ready' : 'placing ships';
  return `ships left: ${SHIP_NAMES.length - sunk[player]!.length}`;
}

export const battleshipUi = defineGameUi<BattleshipView, BattleshipMove>({
  title: 'Battleship',
  summary:
    'Place your ships in secret, then take turns firing at the other player’s. The first to sink every ship wins.',
  Board,
  playerNote,
  timedOut: (state) => state.timedOut,
});
