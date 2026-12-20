import dotenv from "dotenv";

// Load .env.local first (Next.js convention), then fallback to .env
dotenv.config({ path: ".env.local" });
dotenv.config();

import { ensureSystemBootstrapped } from "@/lib/bootstrap";

async function main() {
  console.log("[xHome] Bootstrapping admin account and system config...");
  await ensureSystemBootstrapped();
  console.log("[xHome] Bootstrap complete.");
}

main().catch((err) => {
  console.error("[xHome] Bootstrap failed:", err);
  process.exit(1);
});
