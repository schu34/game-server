import { useEffect, useState } from 'react';
import { GameServer } from '@gs/client';
import type { GameTypeInfo } from '@gs/sdk';

// The page's own host rather than localhost, so that it also works from a phone on the same network.
export const server = new GameServer(import.meta.env.VITE_SERVER_URL ?? `http://${location.hostname}:3000`);

const RETRY_MS = 2000;

/** The games that the server has, or null until it answers. Keeps asking until it does. */
export function useGameTypes(): { gameTypes: GameTypeInfo[] | null; error: Error | null } {
  const [gameTypes, setGameTypes] = useState<GameTypeInfo[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        setGameTypes(await server.gameTypes());
        setError(null);
      } catch (e) {
        setError(e as Error);
        if (!closed) retry = setTimeout(load, RETRY_MS);
      }
    };
    void load();
    return () => {
      closed = true;
      clearTimeout(retry);
    };
  }, []);
  return { gameTypes, error };
}
