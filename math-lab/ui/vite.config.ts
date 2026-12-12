import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// UI on 5180; /api goes to the lab's API on 5181. Neither clashes with the Tilt server (8787).
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react()],
  server: { port: 5180, strictPort: true, proxy: { "/api": "http://127.0.0.1:5181" } },
});
