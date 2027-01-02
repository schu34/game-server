import type { GameTypeInfo } from '@gs/sdk';
import { games } from '#src/games.ts';
import { useGameTypes } from '#src/server.ts';

const playerCount = ({ minPlayers: min, maxPlayers: max }: GameTypeInfo) =>
  min === max ? `${min} players` : `${min}–${max} players`;

export function Home() {
  const { gameTypes, error } = useGameTypes();
  return (
    <>
      <title>Games</title>
      <h1>Games</h1>
      {error && <p className="error">Can’t reach the game server: {error.message}</p>}
      {!gameTypes && !error && <p className="muted">Loading…</p>}
      <ul className="game-list">
        {gameTypes?.map((gameType) => {
          const ui = games[gameType.type];
          return (
            ui && (
              <li key={gameType.type} className="card">
                <h2>
                  <a href={`/?new=${encodeURIComponent(gameType.type)}`}>{ui.title}</a>
                </h2>
                <p>{ui.summary}</p>
                <p className="muted">{playerCount(gameType)}</p>
              </li>
            )
          );
        })}
      </ul>
    </>
  );
}
