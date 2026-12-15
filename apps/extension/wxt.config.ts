import { defineConfig } from "wxt";
import { APP_NAME } from "@tilt/core";
import { CONNECT_PATH, LIVE_SERVER_URL, LOCAL_SERVER_URL, MANIFEST_KEY, normalizeServerUrl } from "@tilt/core/config";
import { JUP_MATCHES } from "./lib/messages";

// Which server this build talks to: live by default, or TILT_SERVER_URL (e.g. `pnpm build:local`).
// A typo fails the build instead of shipping an extension that calls nowhere.
const override = process.env.TILT_SERVER_URL;
if (override && !normalizeServerUrl(override)) throw new Error("TILT_SERVER_URL must look like http://localhost:8787");
const serverUrl = normalizeServerUrl(override) ?? LIVE_SERVER_URL;
console.log(`[build] extension talks to ${serverUrl}`);

/** "https://host" -> "https://host<path>". Match patterns leave the port out: they then match any port. */
const pattern = (url: string, path: string) => `${new URL(url).protocol}//${new URL(url).hostname}${path}`;

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  // No magic globals: every import is written out, so each file shows where things come from.
  imports: false,
  manifest: {
    name: APP_NAME,
    description: "Checks your Jupiter Perps trades against your own rules before the wallet signs.",
    // Pins the extension ID (see core/config.ts), so the server's CORS and the Connect page know us.
    key: MANIFEST_KEY,
    // sidePanel: the app can also open in Chrome's side panel (entrypoints/sidepanel), full height.
    permissions: ["storage", "alarms", "sidePanel"],
    // jup.ag for the doorway; the live server so the background can always reach it.
    // (Localhost needs no entry: the server's CORS already allows our extension.)
    host_permissions: [...JUP_MATCHES, pattern(LIVE_SERVER_URL, "/*")],
    // Only our Connect page may message the extension (to hand over the session).
    // The pattern leaves the port out (it then matches any port, which keeps it simple across
    // localhost and Railway); the background checks the exact origin, port included, and the path.
    // Both servers are listed, whichever this build uses, so the manifest (and so the extension ID)
    // never changes between a local and a live build.
    externally_connectable: {
      matches: [pattern(LOCAL_SERVER_URL, `${CONNECT_PATH}*`), pattern(LIVE_SERVER_URL, `${CONNECT_PATH}*`)],
    },
  },
  // Bakes the chosen server into core's SERVER_URL (see packages/core/src/config.ts).
  vite: () => ({ define: { __TILT_SERVER_URL__: JSON.stringify(serverUrl) } }),
  hooks: {
    // WXT takes the toolbar tooltip from the popup's <title>; set it from APP_NAME instead.
    "build:manifestGenerated": (_wxt, manifest) => {
      if (manifest.action) manifest.action.default_title = APP_NAME;
    },
  },
});
