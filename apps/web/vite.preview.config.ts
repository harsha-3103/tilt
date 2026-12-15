import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// DEV ONLY: `pnpm --filter web preview:ui` renders the extension's popup and side panel in a normal
// browser tab, with a fake background (preview/browser-mock.ts) instead of chrome.runtime. For looking
// at layouts and taking screenshots; never built or shipped.
export default defineConfig({
  root: "preview",
  plugins: [react(), tailwindcss()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: { "wxt/browser": fileURLToPath(new URL("./preview/browser-mock.ts", import.meta.url)) },
  },
  server: { port: 5199 },
});
