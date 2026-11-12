/// <reference types="svelte" />
/// <reference types="vite/client" />

/** App version injected at build time from package.json (vite `define`). */
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /** The account server's origin for the browser build (e.g. https://coretools-api.x.workers.dev). */
  readonly VITE_ACCOUNT_API?: string;
  /** The account server's Ed25519 public key (raw, base64), for offline Premium passes. */
  readonly VITE_PREMIUM_PUBKEY?: string;
  /** "1" = Premium on in `npm run dev` only, for working on Premium tools without a server. */
  readonly VITE_PREMIUM_DEV_UNLOCK?: string;
}
