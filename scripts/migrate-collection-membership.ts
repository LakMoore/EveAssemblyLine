import { randomUUID } from "node:crypto";
import { z } from "zod";
import { initStorage, type Storage } from "../src/lib/storage";

const migrationKey = "migration:collection-membership:v1";
const characterSchema = z.looseObject({
  characterId: z.number().int().positive(),
  collectionId: z.string().min(1).optional(),
  accountId: z.string().min(1).optional(),
});
const collectionSchema = z.looseObject({
  collectionId: z.string().min(1),
  characterIds: z.array(z.number().int().positive()),
  createdAt: z.string(),
  lastSeenAt: z.string(),
});

/** Repairs collection membership once, preserving other fields and rejecting malformed records. */
export async function migrateCollectionMembership(storage: Storage, apply: boolean) {
  return storage.runTransaction(async (transaction) => {
    if (await transaction.getItem(migrationKey)) return { skipped: true, characters: 0 };
    const [entries, stored] = await Promise.all([
      transaction.getItemsByPrefix("character:"),
      transaction.getItem<unknown>("collections"),
    ]);
    const parsedCollections = z.array(collectionSchema).safeParse(stored ?? []);
    if (!parsedCollections.success) {
      throw new Error("Malformed collections retained; membership migration aborted.");
    }
    const collections = parsedCollections.data;
    const byId = new Map(collections.map((collection) => [collection.collectionId, collection]));
    if (byId.size !== collections.length) {
      throw new Error("Duplicate collection IDs retained; membership migration aborted.");
    }
    for (const collection of collections) collection.characterIds = [];
    const changedCharacters: Array<{ key: string; value: unknown }> = [];
    const now = new Date().toISOString();
    for (const entry of entries) {
      const parsed = characterSchema.safeParse(entry.value);
      if (!parsed.success || entry.key !== `character:${parsed.data.characterId}`) {
        throw new Error(`Malformed ${entry.key} retained; membership migration aborted.`);
      }
      const character = parsed.data;
      const collectionId = character.collectionId ?? character.accountId ?? randomUUID();
      let collection = byId.get(collectionId);
      if (!collection) {
        collection = { collectionId, characterIds: [], createdAt: now, lastSeenAt: now };
        collections.push(collection);
        byId.set(collectionId, collection);
      }
      collection.characterIds.push(character.characterId);
      if (character.collectionId !== collectionId) {
        changedCharacters.push({ key: entry.key, value: { ...character, collectionId } });
      }
    }
    if (apply) {
      for (const entry of changedCharacters) transaction.setItem(entry.key, entry.value);
      transaction.setItem("collections", collections);
      transaction.setItem(migrationKey, { completedAt: now });
    }
    return { skipped: false, characters: entries.length };
  });
}

if (require.main === module) {
  void initStorage()
    .then((storage) => migrateCollectionMembership(storage, process.argv.includes("--apply")))
    .then((summary) => {
      console.log("Collection membership migration:", summary);
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "Membership migration failed.");
      process.exitCode = 1;
    });
}
