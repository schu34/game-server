import { useEffect, useState } from 'react';
import { GameServer } from '@gs/client';
import type { GameTypeInfo } from '@gs/sdk';

// Once built, the app is served by the game server. Vite's own server isn't that one, but runs on the same host, which
// isn't always localhost: it may be open on a phone on the same network.
const defaultUrl = import.meta.env.PROD ? location.origin : `http://${location.hostname}:3000`;
export const server = new GameServer(import.meta.env.VITE_SERVER_URL ?? defaultUrl);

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
