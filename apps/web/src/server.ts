import { useEffect, useState } from 'react';
import { GameServer } from '@gs/client';
import type { GameTypeInfo } from '@gs/sdk';

// The page's own host rather than localhost, so that it also works from a phone on the same network.
export const server = new GameServer(import.meta.env.VITE_SERVER_URL ?? `http://${location.hostname}:3000`);

/** The games that the server has, or null until it answers. */
export function useGameTypes(): { gameTypes: GameTypeInfo[] | null; error: Error | null } {
  const [gameTypes, setGameTypes] = useState<GameTypeInfo[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    server.gameTypes().then(setGameTypes, setError);
  }, []);
  return { gameTypes, error };
}
