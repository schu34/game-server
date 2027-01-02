import { useState, type SubmitEvent } from 'react';
import { useGame, useSeat, useSecondsLeft, type LiveGame, type SeatControls } from '@gs/react';
import type { GameTypeInfo, GameView, Json } from '@gs/sdk';
import type { GameUi } from '#src/game-ui.ts';
import { games } from '#src/games.ts';
import { NameInput, rememberName } from '#src/NameInput.tsx';
import { settingsOf } from '#src/options.ts';
import { server, useGameTypes } from '#src/server.ts';
import { nameOf, statusOf, timeLeftText } from '#src/status.ts';

/** One game, from the lobby to its result, for a player or a spectator. */
export function GameScreen({ gameId }: { gameId: string }) {
  const seat = useSeat(server, gameId);
  const game = useGame(seat.viewer, seat.session);
  const { gameTypes } = useGameTypes();
  const { view } = game;

  if (!view) {
    if (game.connection !== 'failed') return <ConnectionStatus game={game} />;
    return <p className="error">Can’t open this game: {game.connectionError?.message}</p>;
  }
  const ui = games[view.type];
  if (!ui) return <p className="error">There is no UI for a game called “{view.type}”.</p>;

  const type = gameTypes?.find((gameType) => gameType.type === view.type);
  const timedOut = view.status === 'lobby' ? [] : ui.timedOut?.(view.state);
  const status = statusOf(view, type, timedOut);
  const waitingForMe = view.status === 'active' && view.you !== null && view.activePlayers.includes(view.you);

  return (
    <>
      <title>{`${status} ${ui.title}`}</title>
      <h1>{ui.title}</h1>
      <section className="card">
        <Players view={view} ui={ui} />
        {type?.options && <p className="muted">{settingsOf(type.options, view.config).join(' · ')}</p>}
        <div className="status-line">
          <p className={waitingForMe ? 'status my-turn' : 'status'} role="status">
            {status}
          </p>
          <Countdown deadline={game.deadline} />
        </div>
        <ConnectionStatus game={game} />
        {view.status !== 'lobby' && (
          <ui.Board
            view={view}
            canMove={waitingForMe}
            move={(move) => void game.move(move)}
            nameOf={(player) => nameOf(view, player)}
          />
        )}
        {game.pending && <p className="muted sending">Sending…</p>}
        {game.actionError && (
          <p className="error" role="alert">
            {game.actionError.message}
          </p>
        )}
        {view.status === 'lobby' && <Lobby view={view} type={type} seat={seat} game={game} />}
        {view.you === null && <Watching seat={seat} />}
        {view.status === 'finished' && <a href={`/?new=${encodeURIComponent(view.type)}`}>New game</a>}
      </section>
      <ShareLink />
    </>
  );
}

function ConnectionStatus({ game: { connection, connectionError } }: { game: LiveGame<Json, Json> }) {
  if (connection === 'live') return null;
  if (connection === 'connecting') return <p className="muted">Connecting…</p>;
  return (
    <p className="error" role="alert">
      {connection === 'lost' ? 'Connection lost, reconnecting…' : 'Disconnected.'} ({connectionError?.message})
    </p>
  );
}

function Players({ view, ui }: { view: GameView; ui: GameUi }) {
  return (
    <ul className="players" aria-label="Players">
      {view.players.map(({ id, name }) => {
        const active = view.activePlayers.includes(id);
        return (
          <li key={id} className={active ? 'active' : ''} aria-current={active}>
            <span className="player-name">{name}</span>
            {id === view.you && <span className="muted"> (you)</span>}
            {view.status !== 'lobby' && ui.playerNote && (
              <span className="player-note">{ui.playerNote(view.state, id)}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Countdown({ deadline }: { deadline: number | null }) {
  const seconds = useSecondsLeft(deadline);
  if (seconds === null) return null;
  return (
    <p className={seconds <= 5 ? 'timer urgent' : 'timer'} role="timer">
      {timeLeftText(seconds)}
    </p>
  );
}

type LobbyProps = {
  view: GameView;
  type: GameTypeInfo | undefined;
  seat: SeatControls<Json, Json>;
  game: LiveGame<Json, Json>;
};

function Lobby({ view, type, seat, game }: LobbyProps) {
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  async function join(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = rememberName(new FormData(event.currentTarget));
    setJoining(true);
    setError(null);
    try {
      await seat.join(name);
    } catch (e) {
      setError(e as Error);
    } finally {
      setJoining(false);
    }
  }

  if (seat.session) {
    // A full game starts by itself.
    if (!type || view.players.length < type.minPlayers) return <p>Send the link below to whoever you want to play.</p>;
    return (
      <button type="button" className="primary" disabled={game.pending} onClick={() => void game.start()}>
        Start game
      </button>
    );
  }
  return (
    <form onSubmit={join}>
      <NameInput />
      <button type="submit" className="primary" disabled={joining}>
        Join game
      </button>
      {error && (
        <p className="error" role="alert">
          {error.message}
        </p>
      )}
    </form>
  );
}

function Watching({ seat }: { seat: SeatControls<Json, Json> }) {
  return (
    <div className="watching">
      <p className="muted">You are watching.</p>
      {seat.saved.map((saved) => (
        <button key={saved.playerId} type="button" onClick={() => seat.resume(saved)}>
          Continue as {saved.name}
        </button>
      ))}
    </div>
  );
}

function ShareLink() {
  const [copied, setCopied] = useState(false);
  const url = location.href;
  return (
    <p className="share">
      <span className="muted">Anyone with this link can join or watch:</span> <code>{url}</code>{' '}
      <button
        type="button"
        onClick={() =>
          // Only pages on https or localhost have a clipboard. Elsewhere, the link above can be copied by hand.
          void navigator.clipboard?.writeText(url).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
      >
        {copied ? 'Copied' : 'Copy link'}
      </button>
    </p>
  );
}
