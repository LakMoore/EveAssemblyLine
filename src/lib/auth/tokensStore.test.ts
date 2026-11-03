import assert from "node:assert/strict";
import test from "node:test";
import { corporationRefreshScopes } from "../esi/corporationAccess";
import type { CharacterTokenRecord } from "./model";
import {
  deleteCharacter,
  findCorporationDirector,
  getCollections,
  mergeCollections,
  selectCorporationDirector,
} from "./tokensStore";
import type { Storage } from "../storage";
import { migrateCollectionMembership } from "../../../scripts/migrate-collection-membership";
import { cleanupExpiredAuth } from "../../../scripts/cleanup-expired-auth";

function character(
  characterId: number,
  options: Partial<CharacterTokenRecord> = {},
): CharacterTokenRecord {
  return {
    characterId,
    characterName: `Character ${characterId}`,
    corporationId: 100,
    hasDirectorRole: true,
    allowCorpRefreshOptIn: false,
    personalAuth: {
      accessToken: `access-${characterId}`,
      refreshToken: `refresh-${characterId}`,
      accessTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      scopes: [...corporationRefreshScopes],
      lastUsedAt: 0,
    },
    ...options,
  };
}

void test("does not select a non-opted-in Director when opt-in is enabled", () => {
  const selected = selectCorporationDirector([character(10)], 100, 20, true);
  assert.equal(selected, null);
});

void test("selects the lowest opted-in Director for a non-Director refresh", () => {
  const selected = selectCorporationDirector(
    [
      character(20, { allowCorpRefreshOptIn: true }),
      character(10, { allowCorpRefreshOptIn: true }),
    ],
    100,
    30,
    true,
  );
  assert.equal(selected?.characterId, 10);
});

void test("selects any eligible Director when opt-in is disabled", () => {
  const selected = selectCorporationDirector([character(20), character(10)], 100, 30, false);
  assert.equal(selected?.characterId, 10);
});

void test("allows a Director to use their own token without opting in", () => {
  const selected = selectCorporationDirector([character(10)], 100, 10, true);
  assert.equal(selected?.characterId, 10);
});

void test("does not bypass scope checks for a Director's own refresh", () => {
  const selected = selectCorporationDirector(
    [character(10, { personalAuth: { ...character(10).personalAuth, scopes: [] } })],
    100,
    10,
    true,
  );
  assert.equal(selected, null);
});

/** Supplies durable records while recording every read and forbidding global enumeration. */
function directorStorage(characters: CharacterTokenRecord[]) {
  const records = new Map<string, unknown>(
    characters.map((record) => [`character:${record.characterId}`, record]),
  );
  const reads: string[] = [];
  const storage: Pick<Storage, "getItem" | "getItemsByField"> = {
    getItem<T>(key: string) {
      reads.push(key);
      return Promise.resolve(structuredClone(records.get(key)) as T | undefined);
    },
    getItemsByField(field, value) {
      assert.equal(field, "corporationId");
      reads.push(`corporation:${value}`);
      return Promise.resolve(
        characters
          .filter((record) => record.corporationId === value)
          .map((record) => ({ key: `character:${record.characterId}`, value: record })),
      );
    },
  };
  return { storage, records, reads };
}

void test("Director lookup reads only its corporation and the selected token", async () => {
  const fixture = directorStorage([
    character(30, { corporationId: 200 }),
    character(20, { allowCorpRefreshOptIn: true }),
    character(10, { allowCorpRefreshOptIn: true }),
  ]);
  const selected = await findCorporationDirector(
    100,
    undefined,
    {
      storage: fixture.storage,
      optInEnabled: true,
    },
  );
  assert.equal(selected?.characterId, 10);
  assert.deepEqual(fixture.reads, ["corporation:100", "character-token:10"]);
});

void test("requesting Director uses two point reads and never enumerates candidates", async () => {
  const fixture = directorStorage([character(10), character(20)]);
  const selected = await findCorporationDirector(
    100,
    20,
    {
      storage: fixture.storage,
      optInEnabled: true,
    },
  );
  assert.equal(selected?.characterId, 20);
  assert.deepEqual(fixture.reads, ["character:20", "character-token:20"]);
});

void test("requesting Director cannot borrow another token when their current scopes are missing", async () => {
  const fixture = directorStorage([character(10), character(20, { allowCorpRefreshOptIn: true })]);
  fixture.records.set("character-token:10", { ...character(10).personalAuth, scopes: [] });
  const selected = await findCorporationDirector(
    100,
    10,
    {
      storage: fixture.storage,
      optInEnabled: true,
    },
  );
  assert.equal(selected, null);
  assert.deepEqual(fixture.reads, ["character:10", "character-token:10"]);
});

void test("shared Director selection checks current token scopes and preserves deterministic order", async () => {
  const fixture = directorStorage([
    character(20, { allowCorpRefreshOptIn: true }),
    character(10, { allowCorpRefreshOptIn: true }),
  ]);
  fixture.records.set("character-token:10", { ...character(10).personalAuth, scopes: [] });
  const selected = await findCorporationDirector(
    100,
    undefined,
    {
      storage: fixture.storage,
      optInEnabled: true,
    },
  );
  assert.equal(selected?.characterId, 20);
  assert.deepEqual(fixture.reads, ["corporation:100", "character-token:10", "character-token:20"]);
});

void test("shared Director selection enforces consent without reading ineligible tokens", async () => {
  const fixture = directorStorage([character(10), character(20, { hasDirectorRole: false })]);
  const selected = await findCorporationDirector(
    100,
    undefined,
    {
      storage: fixture.storage,
      optInEnabled: true,
    },
  );
  assert.equal(selected, null);
  assert.deepEqual(fixture.reads, ["corporation:100"]);
});

/** Implements isolated atomic writes and records point reads; scans require explicit migration mode. */
function collectionStorage(initial: Record<string, unknown>, allowScan = false) {
  const records = new Map(Object.entries(initial));
  const reads: string[] = [];
  const storage: Storage = {
    getItem<T>(key: string) {
      reads.push(key);
      return Promise.resolve(structuredClone(records.get(key)) as T | undefined);
    },
    getItemsByField: () => Promise.reject(new Error("Unexpected field query")),
    getItemsByPrefix(prefix) {
      assert.equal(allowScan, true, "Runtime collection operations must not enumerate characters");
      reads.push(`scan:${prefix}`);
      return Promise.resolve(
        [...records]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => ({ key, value: structuredClone(value) })),
      );
    },
    setItem(key, value) {
      records.set(key, structuredClone(value));
      return Promise.resolve();
    },
    deleteItem(key) {
      records.delete(key);
      return Promise.resolve();
    },
    async runTransaction(work) {
      const writes = new Map<string, unknown>();
      const result = await work({
        getItem: <T>(key: string) => storage.getItem<T>(key),
        getItemsByPrefix: (prefix) => storage.getItemsByPrefix(prefix),
        setItem(key, value) {
          writes.set(key, structuredClone(value));
        },
        deleteItem(key) {
          writes.set(key, undefined);
        },
      });
      for (const [key, value] of writes) {
        if (value === undefined) records.delete(key);
        else records.set(key, value);
      }
      return result;
    },
  };
  return { storage, records, reads };
}

/** Supplies a current collection record without any auth secrets. */
function collection(collectionId: string, characterIds: number[]) {
  return { collectionId, characterIds, createdAt: "2026-01-01", lastSeenAt: "2026-01-01" };
}

void test("collection reads cost one document and never reconstruct global membership", async () => {
  const fixture = collectionStorage({ collections: [collection("one", [10])] });
  const result = await getCollections(fixture.storage);
  assert.deepEqual(result[0].characterIds, [10]);
  assert.deepEqual(fixture.reads, ["collections"]);
});

void test("character removal reads only that character and the collections document", async () => {
  const fixture = collectionStorage({
    collections: [collection("one", [10]), collection("two", [20])],
    "character:10": character(10, { collectionId: "one" }),
    "character:20": character(20, { collectionId: "two" }),
    "character-token:10": character(10).personalAuth,
  });
  await deleteCharacter(10, "one", fixture.storage);
  assert.deepEqual(fixture.reads, ["character:10", "collections"]);
  assert.equal(fixture.records.has("character:10"), false);
  assert.equal(fixture.records.has("character-token:10"), false);
  assert.equal(fixture.records.has("character:20"), true);
});

void test("collection merging reads only source members and preserves token overrides", async () => {
  const rotated = { ...character(20).personalAuth, accessToken: "rotated" };
  const fixture = collectionStorage({
    collections: [collection("one", [10]), collection("two", [20]), collection("three", [30])],
    sessions: [
      {
        sessionId: "source",
        collectionId: "two",
        authorizationWarningAcknowledgedAt: "2026-01-01",
      },
    ],
    "character:10": character(10, { collectionId: "one" }),
    "character:20": character(20, { collectionId: "two" }),
    "character:30": character(30, { collectionId: "three" }),
    "character-token:20": rotated,
  });
  await mergeCollections("one", "two", fixture.storage);
  assert.deepEqual(fixture.reads, ["collections", "character:20", "sessions"]);
  assert.deepEqual(fixture.records.get("character-token:20"), rotated);
  assert.equal((fixture.records.get("character:20") as CharacterTokenRecord).collectionId, "one");
  assert.equal((fixture.records.get("character:30") as CharacterTokenRecord).collectionId, "three");
  assert.equal(
    (fixture.records.get("sessions") as Array<{ authorizationWarningAcknowledgedAt: string }>)[0]
      .authorizationWarningAcknowledgedAt,
    "2026-01-01",
  );
});

void test("membership migration repairs stale members once and skips later scans", async () => {
  const fixture = collectionStorage(
    {
      collections: [collection("one", [10, 20])],
      "character:10": character(10, { collectionId: "one" }),
      "character:20": character(20, { collectionId: "two" }),
    },
    true,
  );
  await migrateCollectionMembership(fixture.storage, true);
  const result = await getCollections(fixture.storage);
  assert.deepEqual(
    result.map((entry) => [entry.collectionId, entry.characterIds]),
    [
      ["one", [10]],
      ["two", [20]],
    ],
  );
  fixture.reads.length = 0;
  assert.equal((await migrateCollectionMembership(fixture.storage, true)).skipped, true);
  assert.deepEqual(fixture.reads, ["migration:collection-membership:v1"]);
});

void test("membership migration retains malformed records and does not mark completion", async () => {
  const fixture = collectionStorage({ "character:10": { characterId: "broken" } }, true);
  await assert.rejects(
    migrateCollectionMembership(fixture.storage, true),
    /Malformed character:10/,
  );
  assert.deepEqual(fixture.records.get("character:10"), { characterId: "broken" });
  assert.equal(fixture.records.has("migration:collection-membership:v1"), false);
});

void test("explicit pending cleanup preserves live and malformed records and defaults to dry run", async () => {
  const fixture = collectionStorage(
    {
      "pending-auth:expired": { expiresAt: "2020-01-01T00:00:00Z" },
      "pending-auth:live": { expiresAt: "2099-01-01T00:00:00Z" },
      "pending-merge:consumed": null,
      "pending-merge:malformed": { expiresAt: "invalid" },
    },
    true,
  );
  const dryRun = await cleanupExpiredAuth(fixture.storage, false);
  assert.equal(dryRun.eligible, 2);
  assert.equal(fixture.records.size, 4);
  const applied = await cleanupExpiredAuth(fixture.storage, true);
  assert.equal(applied.deleted, 2);
  assert.equal(applied.malformed, 1);
  assert.equal(fixture.records.has("pending-auth:live"), true);
  assert.equal(fixture.records.has("pending-merge:malformed"), true);
});
