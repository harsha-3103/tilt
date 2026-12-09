// What the extension and the Connect page need from the server: CORS for exactly those two
// origins, "who am I", sign-out that really ends the session, and the page itself at /connect.
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXTENSION_ORIGIN } from "@tilt/core/config";
import { post, signIn, testApp, testWallet } from "./helpers";

const preflight = (origin: string) =>
  new Request("http://localhost:8787/v1/context", {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
  });

describe("CORS", () => {
  it("the extension and the Connect page's own origin are allowed", async () => {
    const { app } = await testApp();
    for (const origin of [EXTENSION_ORIGIN, "http://localhost:8787"]) {
      const res = await app.request(preflight(origin));
      expect(res.headers.get("access-control-allow-origin")).toBe(origin);
      expect(res.headers.get("access-control-allow-headers")).toContain("authorization");
    }
  });

  it("jup.ag, other extensions and other sites get no CORS header, so the browser blocks them", async () => {
    const { app } = await testApp();
    for (const origin of ["https://jup.ag", "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "http://localhost:5173"]) {
      const res = await app.request(preflight(origin));
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
      const get = await app.request("/health", { headers: { origin } });
      expect(get.headers.get("access-control-allow-origin")).toBeNull();
    }
  });
});

describe("session from the extension's side", () => {
  it("GET /v1/me names the wallet behind the token", async () => {
    const { app } = await testApp();
    const w = testWallet();
    const token = await signIn(app, w);
    const res = await app.request("/v1/me", { headers: { authorization: `Bearer ${token}` } });
    expect(await res.json()).toEqual({ wallet: w.address });
  });

  it("sign-out ends the session on the server: the same token is refused afterwards", async () => {
    const { app } = await testApp();
    const token = await signIn(app);
    expect((await post(app, "/v1/sign-out", {}, token)).status).toBe(200);
    const res = await app.request("/v1/me", { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(401);
  });
});

describe("/connect", () => {
  it("serves the built page and its assets; unknown paths fall back to index.html", async () => {
    const dir = mkdtempSync(join(tmpdir(), "connect-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>connect</title>");
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "assets", "app.js"), "console.log(1)");
    const { app } = await testApp(undefined, { webDir: dir });

    expect((await app.request("/connect")).status).toBe(302);
    expect(await (await app.request("/connect/")).text()).toContain("<title>connect</title>");
    const js = await app.request("/connect/assets/app.js");
    expect(js.headers.get("content-type")).toContain("javascript");
    expect(await (await app.request("/connect/anything")).text()).toContain("<title>connect</title>");
  });

  it("without a build, /connect is a plain 404", async () => {
    const { app } = await testApp();
    expect((await app.request("/connect/")).status).toBe(404);
  });
});
