// The pinned extension ID must really be the one Chrome derives from the manifest key,
// or the server's CORS and the Connect page would trust the wrong extension.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EXTENSION_ID, MANIFEST_KEY } from "../src/config";

describe("extension ID", () => {
  it("is sha256(manifest key) mapped to a-p, as Chrome does it", () => {
    const hex = createHash("sha256").update(Buffer.from(MANIFEST_KEY, "base64")).digest("hex").slice(0, 32);
    const id = [...hex].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join("");
    expect(id).toBe(EXTENSION_ID);
  });
});
