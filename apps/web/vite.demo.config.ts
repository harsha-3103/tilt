import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The hosted demo: the server serves this build at /demo (apps/server/src/app.ts). It bundles the
// extension's demo page (apps/extension/ui/demo). No env values: nothing is read from process.env.
export default defineConfig({
  root: "demo",
  base: "/demo/",
  envPrefix: "TILT_DEMO_PUBLIC_", // nothing uses it; keeps every other env var out of the bundle
  plugins: [react(), tailwindcss()],
  // The extension's files import react from their own package: use one copy.
  resolve: { dedupe: ["react", "react-dom"] },
  build: { outDir: "../dist-demo", emptyOutDir: true },
});
