import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import { drizzle, type NeonHttpDatabase } from "drizzle-orm/neon-http";
import * as schema from "./schema";

let cachedSql: NeonQueryFunction<false, false> | null = null;
let cachedDb: NeonHttpDatabase<typeof schema> | null = null;

export function getNeonSql(): NeonQueryFunction<false, false> {
  if (cachedSql) return cachedSql;
  const connectionString =
    process.env.DATABASE_URL || process.env.POSTGRES_URL;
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
