/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the game server. Default: port 3000 of the host that served this page. */
  readonly VITE_SERVER_URL?: string;
}
