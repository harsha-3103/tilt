// Dev only: lock the 3 demo rules for YOUR wallet, after you've signed in once on /connect.
//
//   pnpm --filter @tilt/server seed:wallet <WALLET_ADDRESS>
//
// Writes straight to the database in DATABASE_URL_POOLED (.env); already-locked demo rules are skipped.
import { connect } from "../src/db/client";
import { seedDemoRules } from "../src/dev/seedDemoRules";
import { loadEnv, required } from "../src/env";

const wallet = process.argv[2]?.trim();
if (!wallet) {
  console.error("usage: pnpm --filter @tilt/server seed:wallet <WALLET_ADDRESS>");
  process.exit(1);
}

loadEnv();
const db = connect(required("DATABASE_URL_POOLED"));
try {
  const { added, skipped } = await seedDemoRules(db, wallet);
  for (const s of added) console.log(`locked:  ${s}`);
  for (const s of skipped) console.log(`skipped: ${s} (already locked)`);
  console.log(`\n${added.length} added, ${skipped.length} skipped. The extension picks them up on its next sync (within a minute).`);
} catch (e) {
  // Only our own message: a driver error could carry the database URL.
  console.error(e instanceof Error && e.message.startsWith("no user") ? e.message : "seed failed (database error)");
  process.exitCode = 1;
} finally {
  await (db as unknown as { $client: { end: () => Promise<void> } }).$client.end();
}
