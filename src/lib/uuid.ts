/**
 * Canonicalizes UUID strings to lowercase so advisory lock keys (`hashtext(...)`),
 * storage paths, and Map/Set lookups never split across mixed-case representations
 * while PostgreSQL UUID comparisons normalize case.
 */
export function normalizeUuid(id: string): string {
  return id.trim().toLowerCase();
}
