# CLAUDE.md: standing rules for this repo

## What this project is
Tilt: a Chrome extension that catches Jupiter Perps trades on jup.ag before the wallet signs,
checks them against rules the trader locked with an AI coach, and warns or blocks.
CoinGecko data supplies market conditions. Hackathon: CoinGecko x Superteam "Long Tail",
Trading track, submit by 15 Dec 2026. Full design: docs/ARCHITECTURE.md. Decisions log: docs/REQUIREMENTS.md.

## The owner
The owner is a trader who knows MERN, some Python, the Solana data model, Tailwind and Figma.
He must understand every part of the code. So:
- Before writing code, explain the plan in plain English: what you'll build, which files, why. Wait for OK.
- Build one module at a time. Small commits with clear messages.
- After each module, add a short plain-English section to docs/LEARNING.md
  (what it does, how data flows, which file to read first, one thing he could change himself).
- Prefer simple, readable code over clever code. Comments explain WHY, not what.

## Hard rules
- TypeScript everywhere (strict mode). pnpm workspaces.
- NEVER put API keys or secrets in code or commits. Secrets live in .env (git-ignored) and host env vars.
  Before every commit, search the diff for anything that looks like a key.
- Rules are DATA (WHEN / IF / THEN JSON validated with Zod), never AI-generated code.
- The checker must NEVER return "block" for exits, reductions or tighter stops.
- The doorway never holds a sign request for a decision: green = release in milliseconds;
  warn/block = reject immediately, show the warning; "proceed" = one-time pass + trader clicks again.
  (Measured 8 Dec: Jupiter rejects requests held ~33 s as "Stale request"; 8 s was fine.)
- Unknown Jupiter instructions: show "couldn't read this trade", never guess.
- Every fact in packages/core has unit tests using real transaction fixtures.
- The product name lives in ONE constant (APP_NAME); never hard-code it elsewhere.
- Attribute CoinGecko data wherever it is shown. Never use it to train models.

## Layout
packages/core      shared: Action type, Jupiter adapter, facts, rule schema, checker, read-back
apps/extension     WXT (MV3) + React: doorway (main world), bridge, background, popup, side panel
apps/server        Hono on Node: API, jobs, CoinGecko/Helius/Claude services, Drizzle + Postgres
apps/web           Vite + React: wallet sign-in, install guide, judge mode
reference/         proven code from the 8 Dec doorway test + community Jupiter Perps IDL (read-only)
