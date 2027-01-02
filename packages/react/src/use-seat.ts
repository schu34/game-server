import { useCallback, useMemo, useState } from 'react';
import type { GameServer, PlayerSession, Spectator } from '@gs/client';
import type { Json } from '@gs/sdk';
import { addSeat, chooseSeat, savedSeats, tabSeat, type SavedSeat } from '#src/seats.ts';

export type SeatControls<TState extends Json, TMove extends Json> = {
  /** This tab's seat in the game, or null if it's only watching. */
  session: PlayerSession<TState, TMove> | null;
  /** What to pass to `useGame`: the session if seated, so that it shows this player's own view, or else a spectator. */
  viewer: Spectator<TState, TMove>;
  /** Seats taken from this browser. If this tab has none, offer to return to one of these. */
  saved: SavedSeat[];
  /** Take a new seat. */
  join(name: string): Promise<void>;
  /** Go back to a saved seat. */
  resume(seat: SavedSeat): void;
};

/** This tab's seat in a game, which it keeps when the page reloads, and ways to get one. */
export function useSeat<TState extends Json = Json, TMove extends Json = Json>(
  server: GameServer,
  gameId: string,
): SeatControls<TState, TMove> {
  const [seat, setSeat] = useState(() => tabSeat(gameId));
  const session = useMemo(() => (seat ? server.session<TState, TMove>(gameId, seat) : null), [server, gameId, seat]);
  const spectator = useMemo(() => server.spectate<TState>(gameId) as Spectator<TState, TMove>, [server, gameId]);

  const join = useCallback(
    async (name: string) => {
      const joined = await server.join(gameId, name);
      const taken = { ...joined.seat, name };
      addSeat(gameId, taken);
      setSeat(taken);
    },
    [server, gameId],
  );

  const resume = useCallback(
    (saved: SavedSeat) => {
      chooseSeat(gameId, saved.playerId);
      setSeat(saved);
    },
    [gameId],
  );

  return { session, viewer: session ?? spectator, saved: savedSeats(gameId), join, resume };
}

/** Create a game and take the first seat in it, for this tab. Returns the game's id. */
export async function createAndJoin(server: GameServer, type: string, name: string, config?: Json): Promise<string> {
  const { id } = await server.create(type, config);
  const session = await server.join(id, name);
  addSeat(id, { ...session.seat, name });
  return id;
}
