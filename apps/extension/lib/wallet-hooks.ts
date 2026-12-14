// Wallet hooks, ported from reference/doorway-proven.js (tested live on jup.ag, 8 Dec).
// Two ways a page reaches a Solana wallet, so two hooks:
//   1. Legacy injected providers (window.phantom.solana, window.solflare, ...): wrap their sign methods.
//   2. Wallet Standard: catch the app's "app-ready" event and hand wallets a wrapped register().
// Every sign call goes through `intercept`, which decides to release (call the wallet) or reject.
import { APP_NAME } from "@tilt/core";
import { WALLET_POLL_MS, WALLET_POLL_TRIES } from "./config";

/** Decide, then either run the real wallet call or throw. */
export type Interceptor = (via: string, txs: unknown[], run: () => Promise<unknown>) => Promise<unknown>;

export const log = (...a: unknown[]) =>
  console.log(`%c[${APP_NAME}]`, "background:#111;color:#7CFC00;padding:2px 6px;border-radius:3px", ...a);

type AnyFn = (...args: unknown[]) => Promise<unknown>;
type Provider = Record<string, unknown> & { __tiltWrapped?: boolean };

// ---------- hook 1: legacy injected providers ----------
const LEGACY_METHODS = ["signTransaction", "signAllTransactions", "signAndSendTransaction", "signAndSendAllTransactions"];

function wrapLegacy(p: Provider | undefined, name: string, intercept: Interceptor) {
  if (!p || p.__tiltWrapped) return;
  try {
    for (const m of LEGACY_METHODS) {
      const orig = p[m];
      if (typeof orig !== "function") continue;
      p[m] = function (this: unknown, arg: unknown, ...rest: unknown[]) {
        return intercept(`${name}.${m}`, Array.isArray(arg) ? arg : [arg], () =>
          (orig as AnyFn).call(this, arg, ...rest),
        );
      };
    }
    p.__tiltWrapped = true;
    log(`hooked legacy provider: ${name}`);
  } catch (e) {
    log(`could not hook ${name}:`, e); // frozen provider: we miss this wallet, the page still works
  }
}

function legacyTargets(): [Provider | undefined, string][] {
  const w = window as unknown as Record<string, Provider | undefined>;
  const phantom = w.phantom as { solana?: Provider } | undefined;
  return [
    [phantom?.solana, "phantom.solana"],
    [w.solana, "window.solana"],
    [w.solflare, "solflare"],
    [w.backpack, "backpack"],
    [w.glowSolana, "glow"],
  ];
}

// ---------- hook 2: Wallet Standard ----------
interface WalletInput {
  transaction: Uint8Array;
}
type Features = Record<string, Record<string, unknown>>;

function wrapFeatures(features: Features, walletName: string, intercept: Interceptor): Features {
  const out = { ...features };
  for (const [feature, method] of [
    ["solana:signTransaction", "signTransaction"],
    ["solana:signAndSendTransaction", "signAndSendTransaction"],
  ] as const) {
    const f = features[feature];
    const orig = f?.[method];
    if (!f || typeof orig !== "function") continue;
    out[feature] = {
      ...f,
      [method]: (...inputs: WalletInput[]) =>
        intercept(
          `${walletName} (wallet-standard) ${method}`,
          inputs.map((i) => i.transaction),
          () => (orig as AnyFn)(...inputs),
        ),
    };
  }
  return out;
}

function proxyWallet<W extends object>(w: W, intercept: Interceptor, seen: WeakMap<object, object>): W {
  const known = seen.get(w);
  if (known) return known as W;
  const px = new Proxy(w, {
    get(t, prop) {
      const v = Reflect.get(t, prop, t);
      if (prop === "features") return wrapFeatures(v as Features, String((t as { name?: string }).name), intercept);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  seen.set(w, px);
  log(`hooked wallet-standard wallet: ${String((w as { name?: string }).name)}`);
  return px;
}

export function installWalletHooks(intercept: Interceptor): void {
  // Wallets inject at different times: poll for ~20 s.
  let tries = 0;
  const poll = setInterval(() => {
    for (const [p, n] of legacyTargets()) wrapLegacy(p, n, intercept);
    if (++tries > WALLET_POLL_TRIES) clearInterval(poll);
  }, WALLET_POLL_MS);

  // NOTE: never call stopImmediatePropagation on "wallet-standard:register-wallet": the
  // wallet-standard library forbids it and v0.1 crashed there. Wallets that register late that
  // way are still caught through their legacy provider hook above.
  // The app's api object is usually frozen, so we stop "app-ready" and re-dispatch a wrapped copy.
  const seen = new WeakMap<object, object>();
  const ours = new WeakSet<Event>();
  window.addEventListener(
    "wallet-standard:app-ready",
    (ev) => {
      if (ours.has(ev)) return;
      const api = (ev as CustomEvent).detail as { register?: (...w: object[]) => unknown } | undefined;
      const register = api?.register;
      if (typeof register !== "function") return;
      try {
        ev.stopImmediatePropagation();
      } catch {
        return; // some wallet libraries forbid this; then skip safely
      }
      const copy = new CustomEvent("wallet-standard:app-ready", {
        detail: Object.freeze({ register: (...ws: object[]) => register.apply(api, ws.map((w) => proxyWallet(w, intercept, seen))) }),
      });
      ours.add(copy);
      window.dispatchEvent(copy);
    },
    true,
  );
}
