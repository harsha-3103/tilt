// Where the parts of the app find each other. Shared by the extension, the server and the web page.
// Nothing here is secret: a manifest public key and a URL are both visible to anyone who installs us.

/** The deployed server on Railway (see docs/DEPLOY.md). Must equal PUBLIC_URL there. */
export const LIVE_SERVER_URL = "https://tiltserver-production.up.railway.app";
/** `pnpm --filter @tilt/server dev` on this machine. */
export const LOCAL_SERVER_URL = "http://localhost:8787";

/** An http(s) origin with no trailing slash, or undefined if `url` isn't one. */
export function normalizeServerUrl(url: string | undefined): string | undefined {
  const v = url?.trim();
  if (!v || !/^https?:\/\/[^/\s]+\/?$/.test(v)) return undefined;
  return v.replace(/\/$/, "");
}

// Build-time switch for the extension: `TILT_SERVER_URL=http://localhost:8787 pnpm build`
// makes WXT replace __TILT_SERVER_URL__ with that string (apps/extension/wxt.config.ts).
// Anywhere it isn't replaced (tests, the server, the web page) it doesn't exist: typeof keeps
// that from throwing, and the live server is used.
declare const __TILT_SERVER_URL__: string | undefined;
const buildOverride = typeof __TILT_SERVER_URL__ === "string" ? __TILT_SERVER_URL__ : undefined;

/**
 * The server the extension talks to: the live one, unless the build said otherwise.
 * The extension calls it, the popup opens its /connect page, and the background accepts a session
 * only from its origin. The manifest lists BOTH origins, so switching never changes the extension ID.
 */
export const SERVER_URL = normalizeServerUrl(buildOverride) ?? LIVE_SERVER_URL;

/** The page where the trader signs in with their wallet and hands the session to the extension. */
export const CONNECT_PATH = "/connect";

/**
 * Public key from the extension's manifest ("key"). Chrome derives the extension's ID from it,
 * so the ID is the same on every machine, and the server and the web page can trust it.
 * The private half was never saved: an unpacked extension doesn't need it. When we publish to the
 * Chrome Web Store, swap in the store's public key (and EXTENSION_ID below), so the ID stays put.
 */
export const MANIFEST_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAt1HFhTRvZgKretXyyronGYph4ZqG+mbpSo64bJENRLI9SwhBTQyJmRLfAAmZsnMh/jiBei762Y+Vo3vjsFL83pw0E6SEDzG1or/xe/lr1Sk1u9Zj0B77q974R8MdjNZNzQ0e2wu4vSFYRk8xbsGGzAHep5Q6NlOmCHqI+8pF6hg/dILCElwdpDF0Wwmd2hR2rRGLImjBr84n6f0wCB205J/JTbfQY8JixPWzRFrLyVn4RYGItiMbXvlsR/jEmAn6oPiS5Mw+IKxLmfH7UntOCN546a6M1DGVHUtZTgv+1fKQDlVL5yFCXjHRY6TzmbwJJW8Iq6PgOZiCKaN1vl08twIDAQAB";

/** sha256(key) -> first 32 hex chars -> 0-f mapped to a-p. A test checks it matches MANIFEST_KEY. */
export const EXTENSION_ID = "oihecfpplelanbilbbobdgehgkdbkdge";

export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;
