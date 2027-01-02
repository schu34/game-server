import { useCallback, useEffect, useRef, useState } from 'react';
import { GameClientError, type PlayerSession, type Spectator, type Subscription } from '@gs/client';
import type { GameView, Json } from '@gs/sdk';

/** `lost` means it's reconnecting. `failed` means it gave up: the game doesn't exist, or the seat's key is wrong. */
export type Connection = 'connecting' | 'live' | 'lost' | 'failed';

export type LiveGame<TState extends Json, TMove extends Json> = {
  /** The latest view, or null until the first one arrives. */
  view: GameView<TState, TMove> | null;
  /** When the view's deadline expires, by this device's clock. For countdowns, instead of `view.deadline`. */
  deadline: number | null;
  connection: Connection;
  /** Why the connection was lost or failed. Null while it works. */
  connectionError: Error | null;
  /**
   * Send a move chosen from this `view`. If the game has moved on since, the server refuses it.
   * Never rejects: see `actionError`.
   */
  move(move: TMove): Promise<void>;
  /** Start the game before it's full. */
  start(): Promise<void>;
  /** True while a move or `start` is on its way. */
  pending: boolean;
  /** Why the last move or `start` was refused, if it was. Cleared by the next one, and when the game moves on. */
  actionError: Error | null;
};

const RETRY_MS = 1000;

/** The client gives up on these too: trying again can't help. */
const isPermanent = (error: unknown) =>
  error instanceof GameClientError && (error.status === 401 || error.status === 404);

/** When a view's deadline expires by this device's clock, which may be wrong. Call it when the view arrives. */
function localDeadline(view: GameView): number | null {
  if (view.status === 'lobby' || view.deadline === null) return null;
  return Date.now() + (view.deadline - view.now);
}

const phaseOf = (view: GameView | null) => (view && view.status !== 'lobby' ? view.phase : null);

/** Stream `viewer`'s view of a game, and act in it through `session`. Both come from `useSeat`. */
export function useGame<TState extends Json, TMove extends Json>(
  viewer: Spectator<TState, TMove>,
  session: PlayerSession<TState, TMove> | null,
): LiveGame<TState, TMove> {
  const [view, setView] = useState<GameView<TState, TMove> | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [connection, setConnection] = useState<Connection>('connecting');
  const [connectionError, setConnectionError] = useState<Error | null>(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<Error | null>(null);
  const latest = useRef<GameView<TState, TMove> | null>(null);

  // Views come from the stream and from the responses to moves: keep whichever is newest.
  const accept = useCallback((next: GameView<TState, TMove>) => {
    if (latest.current && next.version <= latest.current.version) return;
    if (phaseOf(next) !== phaseOf(latest.current)) setActionError(null);
    latest.current = next;
    setView(next);
    setDeadline(localDeadline(next));
  }, []);

  useEffect(() => {
    let closed = false;
    let subscription: Subscription | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // Someone who just took a seat has seen this version, but not their own view of it. The old view stays on screen
    // until that arrives.
    latest.current = null;

    const onLive = () => {
      if (closed) return;
      setConnection('live');
      setConnectionError(null);
    };
    const onError = (error: Error) => {
      if (closed) return;
      setConnection(isPermanent(error) ? 'failed' : 'lost');
      setConnectionError(error);
    };
    // The client reconnects by itself, but only once it has connected for the first time.
    const connect = async () => {
      try {
        subscription = await viewer.subscribe(accept, { onError, onReconnect: onLive });
        if (closed) subscription.close();
        onLive();
      } catch (error) {
        onError(error as Error);
        if (!closed && !isPermanent(error)) retry = setTimeout(connect, RETRY_MS);
      }
    };
    void connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      subscription?.close();
    };
  }, [viewer, accept]);

  const act = async (action: () => Promise<GameView<TState, TMove>>) => {
    setPending(true);
    setActionError(null);
    try {
      accept(await action());
    } catch (error) {
      setActionError(error as Error);
    } finally {
      setPending(false);
    }
  };

  const seated = () => {
    if (!session) throw new Error('Only players can do that');
    return session;
  };

  return {
    view,
    deadline,
    connection,
    connectionError,
    move: (move) =>
      act(async () => {
        if (!view || view.status === 'lobby') throw new Error('The game has not started');
        return seated().move(move, view.phase);
      }),
    start: () => act(async () => seated().start()),
    pending,
    actionError,
  };
}
