// The boot-time checks Railway depends on: which variables are missing (names only), and that
// PUBLIC_URL alone decides the web origin CORS allows.
import { describe, expect, it } from "vitest";
import { EXTENSION_ORIGIN } from "@tilt/core/config";
import { allowedOrigins } from "../src/app";
import { missingEnv, REQUIRED_ENV } from "../src/env";

describe("missingEnv", () => {
  const full = { DATABASE_URL_POOLED: "x", COINGECKO_API_KEY: "x", HELIUS_API_KEY: "x", PUBLIC_URL: "https://a.example" };

  it("nothing missing: empty list", () => {
    expect(missingEnv(full)).toEqual([]);
  });

  it("names exactly the missing or blank ones, in a fixed order, and never a value", () => {
    const env = { ...full, COINGECKO_API_KEY: "  ", PUBLIC_URL: undefined, HELIUS_API_KEY: "secret-value-123" };
    const missing = missingEnv(env);
    expect(missing).toEqual(["COINGECKO_API_KEY", "PUBLIC_URL"]);
    expect(missing.join(" ")).not.toContain("secret-value-123");
  });

  it("checks the four variables the server can't run without", () => {
    expect([...REQUIRED_ENV]).toEqual(["DATABASE_URL_POOLED", "COINGECKO_API_KEY", "HELIUS_API_KEY", "PUBLIC_URL"]);
  });
});

describe("CORS origins come from PUBLIC_URL", () => {
  it("the pinned extension + PUBLIC_URL's origin (path dropped), nothing else", () => {
    const cfg = { domain: "tilt.up.railway.app", uri: "https://tilt.up.railway.app/", now: Date.now };
    expect(allowedOrigins(cfg)).toEqual([EXTENSION_ORIGIN, "https://tilt.up.railway.app"]);
    expect(allowedOrigins(cfg)).not.toContain("*");
  });
});
