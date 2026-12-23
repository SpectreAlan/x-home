import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import { drizzle, type NeonHttpDatabase } from "drizzle-orm/neon-http";
import * as schema from "./schema";

let cachedSql: NeonQueryFunction<false, false> | null = null;
let cachedDb: NeonHttpDatabase<typeof schema> | null = null;

function normalizeConnectionString(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function getNeonSql(): NeonQueryFunction<false, false> {
  if (cachedSql) return cachedSql;
  const connectionString =
    normalizeConnectionString(process.env.DATABASE_URL) ||
    normalizeConnectionString(process.env.POSTGRES_URL);
  if (!connectionString) {
    throw new Error(
      "Missing DATABASE_URL or POSTGRES_URL environment variable."
    );
  }
  cachedSql = neon(connectionString);
  return cachedSql;
}

export function getDb(): NeonHttpDatabase<typeof schema> {
  if (cachedDb) return cachedDb;
  const sql = getNeonSql();
  cachedDb = drizzle(sql, { schema });
  return cachedDb;
}
