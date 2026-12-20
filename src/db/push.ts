import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });
dotenv.config();

import { syncDatabaseSchema } from "./sync";

async function main() {
  console.log("[xHome] Syncing PostgreSQL schema via Neon HTTP...");
  await syncDatabaseSchema();
  console.log("[xHome] Schema sync complete!");
}

main().catch((err) => {
  console.error("[xHome] Schema sync failed:", err);
  process.exit(1);
});
