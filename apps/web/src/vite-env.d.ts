/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the multiplayer API. Optional: without it the app is solo only. */
  readonly VITE_API_URL?: string
}
