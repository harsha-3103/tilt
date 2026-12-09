// Where the parts of the app find each other. Shared by the extension, the server and the web page.
// Nothing here is secret: a manifest public key and a URL are both visible to anyone who installs us.

/**
 * The server. The ONE place to change it: localhost now, the Railway URL later.
 * The extension calls it; the server serves /connect from it; CORS trusts its origin.
 */
export const SERVER_URL = "http://localhost:8787";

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
