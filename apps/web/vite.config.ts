import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { CONNECT_PATH, LOCAL_SERVER_URL } from "@tilt/core/config";

// The server serves this build at /connect (apps/server/src/app.ts), so the page and the API share
// one origin and the page calls /auth/... with plain relative URLs.
export default defineConfig({
  base: `${CONNECT_PATH}/`,
  plugins: [react(), tailwindcss()],
  // `pnpm dev` only: forward API calls to the local server. (The extension only accepts a session
  // from its server's origin, so the final hand-off needs the build served by the server.)
  server: { proxy: { "/auth": LOCAL_SERVER_URL } },
});
