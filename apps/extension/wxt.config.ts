import { defineConfig } from "wxt";
import { APP_NAME } from "@tilt/core";
import { JUP_MATCHES } from "./lib/messages";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  // No magic globals: every import is written out, so each file shows where things come from.
  imports: false,
  manifest: {
    name: APP_NAME,
    description: "Checks your Jupiter Perps trades against your own rules before the wallet signs.",
    permissions: ["storage", "alarms"],
    host_permissions: JUP_MATCHES,
  },
});
