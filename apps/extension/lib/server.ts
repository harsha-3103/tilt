// Every call the extension makes to the server, in one file. Only the background imports it:
// the session token must never reach the jup.ag page.
import { SERVER_URL } from "@tilt/core/config";
import type { AssetFreshness } from "@tilt/core/freshness";
import type { CoachCall, RecordCall } from "./messages";
import { timeZone, type ServerContext } from "./sync";
import type { VerdictReport } from "./verdict-report";

/** 401: the session expired or was signed out elsewhere. The background then forgets the token. */
export class SignedOutError extends Error {}

/** The server answered, but refused (4xx) or failed (5xx). Network failures are plain TypeErrors. */
export class ServerError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${SERVER_URL}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init.headers },
  });
  if (res.status === 401) throw new SignedOutError("session expired");
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ServerError(body.error ?? `server answered ${res.status}`, res.status);
  return body;
}

/** GET /v1/weather: public market weather (no token, no user data). Gives up after `timeoutMs`. */
export async function fetchWeather(timeoutMs: number): Promise<PublicWeather> {
  const res = await fetch(`${SERVER_URL}/v1/weather`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new ServerError(`server answered ${res.status}`, res.status);
  return (await res.json()) as PublicWeather;
}

/** What GET /v1/weather sends (the parts the extension reads). `price` is the latest stored hour's close. */
export interface PublicWeather {
  at: number;
  assets: Record<string, { price: number; hourAt: number; volatility?: string | null; trend?: string | null; mood?: string | null }>;
  freshness: Record<string, AssetFreshness>;
}

export const fetchMe = (token: string) => call<{ wallet: string }>(token, "/v1/me");

export const fetchContext = (token: string, tz: string) =>
  call<ServerContext>(token, `/v1/context?tz=${encodeURIComponent(tz)}`);

export const postVerdict = (token: string, report: VerdictReport) =>
  call<{ id: string }>(token, "/v1/verdicts", { method: "POST", body: JSON.stringify(report) });

export const signOutOnServer = (token: string) => call<{ ok: true }>(token, "/v1/sign-out", { method: "POST" });

// ---- the coach (server side does the AI; these only carry the trader's words and taps) ----
const post = (token: string, path: string, body: unknown) => call<unknown>(token, path, { method: "POST", body: JSON.stringify(body) });

export function coachCall(token: string, c: CoachCall, tz: string): Promise<unknown> {
  switch (c.kind) {
    case "history":
      return call(token, "/v1/coach/history");
    case "send":
      return post(token, "/v1/coach/message", { text: c.text, tz });
    case "starter":
      return post(token, "/v1/coach/starter", { answers: c.answers, tz });
    case "confirm":
      return post(token, `/v1/coach/proposals/${encodeURIComponent(c.id)}/confirm`, { outcome: c.outcome });
    case "dismiss":
      return post(token, `/v1/coach/proposals/${encodeURIComponent(c.id)}/dismiss`, {});
    case "starter-pack":
      return call(token, "/v1/coach/starter-pack");
    case "starter-pack-add":
      return post(token, "/v1/coach/starter-pack", { items: c.items });
  }
}

// ---- the Record tab (pure computation on the server's stored record; no AI) ----
export function recordCall(token: string, c: RecordCall): Promise<unknown> {
  switch (c.kind) {
    case "rules":
      return call(token, "/v1/record/rules");
    case "trades":
      return call(token, "/v1/record/trades");
    case "replay":
      return call(token, `/v1/record/trades/${encodeURIComponent(c.id)}/replay`);
    case "activity":
      return call(token, `/v1/record/activity?tz=${encodeURIComponent(timeZone())}`);
    case "rule-disable":
      return post(token, `/v1/rules/${encodeURIComponent(c.id)}/disable`, { reason: c.reason });
    case "rule-enable":
      return post(token, `/v1/rules/${encodeURIComponent(c.id)}/enable`, {});
    case "rule-delete":
      return call(token, `/v1/rules/${encodeURIComponent(c.id)}`, { method: "DELETE", body: JSON.stringify({ reason: c.reason }) });
  }
}
