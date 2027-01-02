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
   * Ignored while another move or `start` is pending. Never rejects: see `actionError`.
   */
  move(move: TMove): Promise<void>;
  /** Start the game before it's full. */
  start(): Promise<void>;
  /** True while a move or `start` is on its way: until the server answers, the game moves on, or it has taken too long. */
  pending: boolean;
  /** Why the last move or `start` was refused or got no answer, if so. Cleared by the next one, and when the game moves on. */
  actionError: Error | null;
};

const RETRY_MS = 1000;
const ANSWER_TIMEOUT_MS = 10_000;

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
  /** The last move or `start`, and whether it's still pending. A ref, so that a double-click can't send two. */
  const lastAction = useRef({ pending: false });

  const settle = useCallback((action: { pending: boolean }) => {
    action.pending = false;
    if (action === lastAction.current) setPending(false);
  }, []);

  // Views come from the stream and from the responses to moves: keep whichever is newest.
  const accept = useCallback(
    (next: GameView<TState, TMove>) => {
      if (latest.current && next.version <= latest.current.version) return;
      // A game can end without a new phase, as when a player resigns out of turn.
      if (phaseOf(next) !== phaseOf(latest.current) || next.status !== latest.current?.status) {
        // Don't wait for the answer to an earlier move: it may never come.
        settle(lastAction.current);
        setActionError(null);
      }
      latest.current = next;
      setView(next);
      setDeadline(localDeadline(next));
    },
    [settle],
  );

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

  const act = async (send: () => Promise<GameView<TState, TMove>>) => {
    if (lastAction.current.pending) return;
    const action = { pending: true };
    lastAction.current = action;
    setPending(true);
    setActionError(null);
    // The answer can still come after this, and then replaces the error.
    const timeout = setTimeout(() => {
      if (!action.pending) return;
      settle(action);
      setActionError(new Error('The server didn’t answer. Try again.'));
    }, ANSWER_TIMEOUT_MS);
    try {
      accept(await send());
      if (action === lastAction.current) setActionError(null);
    } catch (error) {
      // Once it's no longer pending, only the server's own refusal is news: a lost connection isn't.
      const isNews = action.pending || error instanceof GameClientError;
      if (isNews && action === lastAction.current) setActionError(error as Error);
    } finally {
      clearTimeout(timeout);
      settle(action);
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
