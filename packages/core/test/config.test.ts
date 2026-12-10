// The pinned extension ID must really be the one Chrome derives from the manifest key,
// or the server's CORS and the Connect page would trust the wrong extension.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EXTENSION_ID, LIVE_SERVER_URL, MANIFEST_KEY, normalizeServerUrl, SERVER_URL } from "../src/config";

describe("extension ID", () => {
  it("is sha256(manifest key) mapped to a-p, as Chrome does it", () => {
    const hex = createHash("sha256").update(Buffer.from(MANIFEST_KEY, "base64")).digest("hex").slice(0, 32);
    const id = [...hex].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join("");
    expect(id).toBe(EXTENSION_ID);
  });
});

describe("server URL", () => {
  it("defaults to the live Railway server when the build didn't override it", () => {
    expect(SERVER_URL).toBe(LIVE_SERVER_URL);
    expect(LIVE_SERVER_URL).toMatch(/^https:\/\//); // the live server is never plain http
  });

  it("an override must be a bare http(s) origin; a trailing slash is dropped", () => {
    expect(normalizeServerUrl("http://localhost:8787")).toBe("http://localhost:8787");
    expect(normalizeServerUrl(" https://x.up.railway.app/ ")).toBe("https://x.up.railway.app");
    for (const bad of [undefined, "", "localhost:8787", "ftp://x", "https://x.app/connect", "http://"]) {
      expect(normalizeServerUrl(bad)).toBeUndefined();
    }
  });
});
