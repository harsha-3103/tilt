import { defineConfig } from "wxt";
import { APP_NAME } from "@tilt/core";
import { CONNECT_PATH, MANIFEST_KEY, SERVER_URL } from "@tilt/core/config";
import { JUP_MATCHES } from "./lib/messages";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  // No magic globals: every import is written out, so each file shows where things come from.
  imports: false,
  manifest: {
    name: APP_NAME,
    description: "Checks your Jupiter Perps trades against your own rules before the wallet signs.",
    // Pins the extension ID (see core/config.ts), so the server's CORS and the Connect page know us.
    key: MANIFEST_KEY,
    permissions: ["storage", "alarms"],
    host_permissions: JUP_MATCHES,
    // Only our Connect page may message the extension (to hand over the session).
    // The pattern leaves the port out (it then matches any port, which keeps it simple across
    // localhost and Railway); the background checks the exact origin, port included, and the path.
    externally_connectable: { matches: [`${new URL(SERVER_URL).protocol}//${new URL(SERVER_URL).hostname}${CONNECT_PATH}*`] },
  },
  hooks: {
    // WXT takes the toolbar tooltip from the popup's <title>; set it from APP_NAME instead.
    "build:manifestGenerated": (_wxt, manifest) => {
      if (manifest.action) manifest.action.default_title = APP_NAME;
    },
  },
});
