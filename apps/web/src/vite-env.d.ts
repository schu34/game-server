/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the game server. Default: the server that served this page, or its port 3000 in development. */
  readonly VITE_SERVER_URL?: string;
}
