import { z } from "zod";
import { initStorage, type Storage } from "../src/lib/storage";

const pendingExpirySchema = z.object({ expiresAt: z.string() });

/** Distinguishes consumed tombstones, valid expiration times, and malformed records. */
function expiryTime(value: unknown): number | undefined {
  if (value === null) return Number.NEGATIVE_INFINITY;
  const parsed = pendingExpirySchema.safeParse(value);
  if (!parsed.success) return undefined;
  const expiresAt = Date.parse(parsed.data.expiresAt);
  return Number.isFinite(expiresAt) ? expiresAt : undefined;
}

/** Explicit maintenance only: removes expired pending auth/merge records without racing renewals. */
export async function cleanupExpiredAuth(storage: Storage, apply: boolean, now = Date.now()) {
  const entries = (
    await Promise.all([
      storage.getItemsByPrefix("pending-auth:"),
      storage.getItemsByPrefix("pending-merge:"),
    ])
  ).flat();
  const summary = { scanned: entries.length, eligible: 0, deleted: 0, malformed: 0 };
  for (const entry of entries) {
    const expiresAt = expiryTime(entry.value);
    if (expiresAt === undefined) {
      summary.malformed += 1;
      console.error(`Malformed ${entry.key} retained.`);
      continue;
    }
    if (expiresAt > now) continue;
    summary.eligible += 1;
    if (!apply) continue;
    const deleted = await storage.runTransaction(async (transaction) => {
      const current = await transaction.getItem<unknown>(entry.key);
      const currentExpiry = expiryTime(current);
      if (currentExpiry === undefined || currentExpiry > now) return false;
      transaction.deleteItem(entry.key);
      return true;
    });
    if (deleted) summary.deleted += 1;
  }
  return summary;
}

if (require.main === module) {
  void initStorage()
    .then((storage) => cleanupExpiredAuth(storage, process.argv.includes("--apply")))
    .then((summary) => {
      console.log("Pending authorization cleanup:", summary);
      if (!process.argv.includes("--apply")) {
        console.log("Dry run; use --apply to delete expired records.");
      }
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "Authorization cleanup failed.");
      process.exitCode = 1;
    });
}
