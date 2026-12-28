import type { AddressInfo } from 'node:net';
import { after, before } from 'node:test';
import { GameServer } from '@gs/client';
import type { GameServerOptions } from '@gs/server';
import { buildServer } from '../src/app.ts';

/**
 * Run a dev server on a free port for this test file, and stop it afterwards. Call it once, at the top of the file.
 * `connect` makes a client for it, and only works inside a test: the server isn't listening until then.
 *
 * Close every subscription with `t.after(() => subscription.close())`: one left open by a failed test reconnects for
 * ever, so the run never ends.
 */
export function useTestServer(options: Omit<GameServerOptions, 'registry'> = {}) {
  const { server, manager } = buildServer(options);

  before(() => new Promise<void>((resolve) => server.listen(0, resolve)));
  after(() => {
    manager.close();
    server.closeAllConnections();
    server.close();
  });

  const connect = () => new GameServer(`http://localhost:${(server.address() as AddressInfo).port}`);
  return { server, connect };
}
