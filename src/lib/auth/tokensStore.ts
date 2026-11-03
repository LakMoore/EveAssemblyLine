import { randomUUID } from "node:crypto";
import { initStorage, type Storage } from "../storage";
import {
  mergeFacilitySettings,
  normalizeFacilitySettings,
  type FacilitySettingsPayload,
} from "../planning/facilities";
import type {
  CharacterCollectionRecord,
  CorporationCollectionSettings,
  CharacterTokenRecord,
  PendingMergeRecord,
  SessionRecord,
  TokenSet,
} from "./model";
import { corporationHangarFlags } from "./model";
import { hasCorporationRefreshScopes } from "../esi/corporationAccess";
import { isCorpRefreshOptInEnabled } from "./corpRefreshOptIn";

const characterTokenKeyPrefix = "character-token:";
const characterRecordKeyPrefix = "character:";

const corporationHangarFlagSet = new Set<string>(corporationHangarFlags);

type RawCorporationSettingsRecord = {
  corporationId?: unknown;
  supportEnabled?: unknown;
  directHangars?: unknown;
  containerItemIds?: unknown;
};

type StoredSessionRecord = SessionRecord & {
  accountId?: string;
  characterIds?: number[];
};

function characterTokenKey(characterId: number) {
  return `${characterTokenKeyPrefix}${characterId}`;
}

function characterRecordKey(characterId: number) {
  return `${characterRecordKeyPrefix}${characterId}`;
}

function normalizeTokenSet(value: unknown): TokenSet | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const tokenSet = value as Partial<TokenSet>;
  if (
    typeof tokenSet.accessToken !== "string"
    || !tokenSet.accessToken
    || typeof tokenSet.refreshToken !== "string"
    || !tokenSet.refreshToken
    || typeof tokenSet.accessTokenExpiresAt !== "string"
    || !tokenSet.accessTokenExpiresAt
  ) {
    return null;
  }
  return {
    accessToken: tokenSet.accessToken,
    refreshToken: tokenSet.refreshToken,
    accessTokenExpiresAt: tokenSet.accessTokenExpiresAt,
    scopes: Array.isArray(tokenSet.scopes)
      ? tokenSet.scopes.filter((scope): scope is string => typeof scope === "string")
      : [],
    lastUsedAt:
      typeof tokenSet.lastUsedAt === "number" && Number.isFinite(tokenSet.lastUsedAt)
        ? tokenSet.lastUsedAt
        : 0,
  };
}

function normalizeCharacter(value: unknown): CharacterTokenRecord | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<CharacterTokenRecord> & {
    accountId?: string;
    refreshToken?: string;
    accessToken?: string;
    accessTokenExpiresAt?: string;
    scopes?: string[];
  };
  if (!Number.isInteger(record.characterId) || typeof record.characterName !== "string") {
    return null;
  }
  const characterId = record.characterId as number;
  const personalAuth =
    normalizeTokenSet(record.personalAuth)
    ?? normalizeTokenSet({
      accessToken: record.accessToken,
      refreshToken: record.refreshToken,
      accessTokenExpiresAt: record.accessTokenExpiresAt,
      scopes: record.scopes,
    });
  if (!personalAuth) return null;
  return {
    characterId,
    characterName: record.characterName,
    onDeployment: record.onDeployment ?? false,
    collectionId: record.collectionId ?? record.accountId,
    personalAuth,
    corporationId: record.corporationId,
    allianceId: record.allianceId,
    corporationRoles: Array.isArray(record.corporationRoles) ? record.corporationRoles : [],
    rolesAtBase: Array.isArray(record.rolesAtBase) ? record.rolesAtBase : [],
    rolesAtHq: Array.isArray(record.rolesAtHq) ? record.rolesAtHq : [],
    rolesAtOther: Array.isArray(record.rolesAtOther) ? record.rolesAtOther : [],
    hasDirectorRole: record.hasDirectorRole,
    allowCorpRefreshOptIn: record.allowCorpRefreshOptIn === true,
    hasAccountantRole: record.hasAccountantRole,
    hasTraderRole: record.hasTraderRole,
    hasStationManagerRole: record.hasStationManagerRole,
  };
}

function withTokenSet(record: CharacterTokenRecord, tokenSet: TokenSet | null) {
  return tokenSet ? { ...record, personalAuth: tokenSet } : record;
}

/** Normalizes collection corporation settings without changing legacy records on read. */
export function normalizeCorporationSettings(value: unknown): CorporationCollectionSettings[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object") return [];
    const record = candidate as RawCorporationSettingsRecord;
    if (
      typeof record.corporationId !== "number"
      || !Number.isSafeInteger(record.corporationId)
      || record.corporationId <= 0
    ) return [];
    const corporationId = record.corporationId;
    const directHangars = Array.isArray(record.directHangars)
      ? record.directHangars.flatMap((source) => {
          if (!source || typeof source !== "object") return [];
          const candidateSource = source as Partial<
            CorporationCollectionSettings["directHangars"][number]
          >;
          const rootLocationId = candidateSource.rootLocationId;
          return typeof rootLocationId === "number"
            && Number.isSafeInteger(rootLocationId)
            && rootLocationId > 0
            && typeof candidateSource.locationFlag === "string"
            && corporationHangarFlagSet.has(candidateSource.locationFlag)
            ? [
                {
                  rootLocationId,
                  locationFlag: candidateSource.locationFlag,
                },
              ]
            : [];
        })
      : [];
    const containerItemIds = Array.isArray(record.containerItemIds)
      ? record.containerItemIds.filter(
          (itemId): itemId is number => Number.isSafeInteger(itemId) && itemId > 0,
        )
      : [];
    return [
      {
        corporationId,
        supportEnabled: record.supportEnabled === true,
        directHangars: [
          ...new Map(
            directHangars.map((source) => [
              `${source.rootLocationId}:${source.locationFlag}`,
              source,
            ]),
          ).values(),
        ],
        containerItemIds: [...new Set(containerItemIds)],
      },
    ];
  });
}

/** Merges collection corporation settings while preserving opt-ins and source selections. */
export function mergeCorporationSettings(
  target: CorporationCollectionSettings[] | undefined,
  source: CorporationCollectionSettings[] | undefined,
) {
  const merged = new Map<number, CorporationCollectionSettings>();
  for (const settings of [
    ...normalizeCorporationSettings(target),
    ...normalizeCorporationSettings(source),
  ]) {
    const current = merged.get(settings.corporationId);
    if (!current) {
      merged.set(
        settings.corporationId,
        {
          ...settings,
          directHangars: [...settings.directHangars],
          containerItemIds: [...settings.containerItemIds],
        },
      );
      continue;
    }
    current.supportEnabled ||= settings.supportEnabled;
    current.directHangars = [
      ...new Map(
        [...current.directHangars, ...settings.directHangars].map((source) => [
          `${source.rootLocationId}:${source.locationFlag}`,
          source,
        ]),
      ).values(),
    ];
    current.containerItemIds = [
      ...new Set([...current.containerItemIds, ...settings.containerItemIds]),
    ];
  }
  return [...merged.values()];
}

/** Loads every current keyed character record and its separately stored token, when present. */
export async function getAllCharacters(): Promise<CharacterTokenRecord[]> {
  const storage = await initStorage();
  const [characterEntries, tokenEntries] = await Promise.all([
    storage.getItemsByPrefix(characterRecordKeyPrefix),
    storage.getItemsByPrefix(characterTokenKeyPrefix),
  ]);
  const tokenSetsByCharacterId = new Map<number, TokenSet>();
  for (const entry of tokenEntries) {
    const characterId = Number(entry.key.slice(characterTokenKeyPrefix.length));
    const tokenSet = normalizeTokenSet(entry.value);
    if (Number.isSafeInteger(characterId) && tokenSet) {
      tokenSetsByCharacterId.set(characterId, tokenSet);
    }
  }
  const recordsById = new Map<number, CharacterTokenRecord>();
  for (const entry of characterEntries) {
    const record = normalizeCharacter(entry.value);
    if (record) recordsById.set(record.characterId, record);
  }
  return [...recordsById.values()].map((record) =>
    withTokenSet(record, tokenSetsByCharacterId.get(record.characterId) ?? null),
  );
}

/** Selects a Director for a corporation refresh from already loaded character records. */
export function selectCorporationDirector(
  characters: readonly CharacterTokenRecord[],
  corporationId: number,
  requesterCharacterId?: number,
  optInEnabled = isCorpRefreshOptInEnabled(),
): CharacterTokenRecord | null {
  const eligibleDirectors = characters.filter(
    (character) =>
      character.corporationId === corporationId
      && character.hasDirectorRole === true
      && hasCorporationRefreshScopes(character.personalAuth.scopes),
  );
  const requester =
    requesterCharacterId === undefined
      ? undefined
      : characters.find((character) => character.characterId === requesterCharacterId);
  if (requester?.corporationId === corporationId && requester.hasDirectorRole === true) {
    return (
      eligibleDirectors.find((character) => character.characterId === requester.characterId) ?? null
    );
  }
  if (!optInEnabled) {
    return eligibleDirectors.sort((left, right) => left.characterId - right.characterId)[0] ?? null;
  }
  return (
    eligibleDirectors
      .filter((character) => character.allowCorpRefreshOptIn === true)
      .sort((left, right) => left.characterId - right.characterId)[0] ?? null
  );
}

/** Injectable storage and consent policy used to verify scoped Director selection. */
type DirectorLookupOptions = {
  storage?: Pick<Storage, "getItem" | "getItemsByField">;
  optInEnabled?: boolean;
};

/** Loads current tokens for a candidate without rereading its character document. */
async function loadDirectorToken(
  storage: Pick<Storage, "getItem">,
  character: CharacterTokenRecord,
): Promise<CharacterTokenRecord> {
  const token = await storage.getItem<unknown>(characterTokenKey(character.characterId));
  return withTokenSet(character, normalizeTokenSet(token));
}

/** Finds a Director using only corporation-scoped records and relevant token overrides. */
export async function findCorporationDirector(
  corporationId: number,
  requesterCharacterId?: number,
  options: DirectorLookupOptions = {},
): Promise<CharacterTokenRecord | null> {
  const storage = options.storage ?? (await initStorage());
  const optInEnabled = options.optInEnabled ?? isCorpRefreshOptInEnabled();
  if (requesterCharacterId !== undefined) {
    const requester = normalizeCharacter(
      await storage.getItem<unknown>(characterRecordKey(requesterCharacterId)),
    );
    if (requester?.corporationId === corporationId && requester.hasDirectorRole === true) {
      const current = await loadDirectorToken(storage, requester);
      return selectCorporationDirector(
        [current],
        corporationId,
        requesterCharacterId,
        optInEnabled,
      );
    }
  }
  const entries = await storage.getItemsByField("corporationId", corporationId);
  const candidates = entries
    .filter((entry) => entry.key.startsWith(characterRecordKeyPrefix))
    .map((entry) => normalizeCharacter(entry.value))
    .filter(
      (record): record is CharacterTokenRecord =>
        record !== null
        && record.corporationId === corporationId
        && record.hasDirectorRole === true
        && (!optInEnabled || record.allowCorpRefreshOptIn === true),
    )
    .sort((left, right) => left.characterId - right.characterId);
  for (const candidate of candidates) {
    const current = await loadDirectorToken(storage, candidate);
    const selected = selectCorporationDirector(
      [current],
      corporationId,
      requesterCharacterId,
      optInEnabled,
    );
    if (selected) return selected;
  }
  return null;
}

/** Loads one character without scanning unrelated character records. */
export async function getCharacter(
  characterId: number,
  options?: { fresh?: boolean },
): Promise<CharacterTokenRecord | null> {
  const storage = await initStorage();
  const [stored, tokenValue] = await Promise.all([
    storage.getItem<unknown>(characterRecordKey(characterId), options),
    storage.getItem<Partial<TokenSet>>(characterTokenKey(characterId), options),
  ]);
  const record = normalizeCharacter(stored);
  if (!record) return null;
  return withTokenSet(record, normalizeTokenSet(tokenValue));
}

/** Persists one character record independently from every other character. */
export async function saveCharacter(record: CharacterTokenRecord): Promise<void> {
  const storage = await initStorage();
  await storage.runTransaction(async (transaction) => {
    let collections: CharacterCollectionRecord[] | undefined;
    if (record.collectionId) {
      collections = (await transaction.getItem<CharacterCollectionRecord[]>("collections")) ?? [];
    }
    transaction.setItem(characterRecordKey(record.characterId), record);
    transaction.deleteItem(characterTokenKey(record.characterId));
    if (!collections || !record.collectionId) return;
    const collection = collections.find(
      (candidate) => candidate.collectionId === record.collectionId,
    );
    if (collection) {
      if (!collection.characterIds.includes(record.characterId)) {
        collection.characterIds.push(record.characterId);
      }
    }
    else {
      const now = new Date().toISOString();
      collections.push({
        collectionId: record.collectionId,
        characterIds: [record.characterId],
        createdAt: now,
        lastSeenAt: now,
      });
    }
    transaction.setItem("collections", collections);
  });
}

/** Updates corporation authorization fields without overwriting a separately rotated token. */
export async function updateCharacterCorporationAuthorization(
  characterId: number,
  authorization: Pick<
    CharacterTokenRecord,
    | "corporationId"
    | "allianceId"
    | "corporationRoles"
    | "rolesAtBase"
    | "rolesAtHq"
    | "rolesAtOther"
    | "hasDirectorRole"
    | "allowCorpRefreshOptIn"
    | "hasAccountantRole"
    | "hasTraderRole"
    | "hasStationManagerRole"
  >,
): Promise<CharacterTokenRecord | null> {
  const storage = await initStorage();
  await storage.runTransaction(async (transaction) => {
    const stored = await transaction.getItem<unknown>(characterRecordKey(characterId));
    if (!stored || typeof stored !== "object") return;
    transaction.setItem(characterRecordKey(characterId), { ...stored, ...authorization });
  });
  return getCharacter(characterId);
}

/** Removes corporation identity, roles, and authorization flags from a character record. */
export async function clearCharacterCorporationAuthorization(characterId: number) {
  return updateCharacterCorporationAuthorization(
    characterId,
    {
      corporationId: undefined,
      allianceId: undefined,
      corporationRoles: [],
      rolesAtBase: [],
      rolesAtHq: [],
      rolesAtOther: [],
      hasDirectorRole: false,
      allowCorpRefreshOptIn: false,
      hasAccountantRole: false,
      hasTraderRole: false,
      hasStationManagerRole: false,
    },
  );
}

export function normalizeSessions(raw: StoredSessionRecord[] | undefined): SessionRecord[] {
  return (raw ?? []).map((session) => ({
    sessionId: session.sessionId,
    collectionId: session.collectionId ?? session.accountId,
    authenticatedCharacterId: session.authenticatedCharacterId,
    authorizationWarningAcknowledgedAt: session.authorizationWarningAcknowledgedAt,
    createdAt: session.createdAt,
    lastSeenAt: session.lastSeenAt,
  }));
}

export async function getSessions(): Promise<SessionRecord[]> {
  const storage = await initStorage();
  return normalizeSessions(await storage.getItem<StoredSessionRecord[]>("sessions"));
}
export async function saveSessions(records: SessionRecord[]) {
  await (await initStorage()).setItem("sessions", records);
}

/** Reads migrated collection membership without scanning characters or writing during a read. */
export async function getCollections(
  providedStorage?: Pick<Storage, "getItem">,
): Promise<CharacterCollectionRecord[]> {
  const storage = providedStorage ?? (await initStorage());
  const stored = await storage.getItem<CharacterCollectionRecord[]>("collections");
  return (stored ?? []).map((collection) => ({
    ...collection,
    corporationSettings: normalizeCorporationSettings(collection.corporationSettings),
  }));
}

export async function getCollection(collectionId?: string) {
  if (!collectionId) return null;
  const storage = await initStorage();
  const stored = await storage.getItem<CharacterCollectionRecord[]>("collections");
  const collection = stored?.find((record) => record.collectionId === collectionId);
  return collection ?? null;
}

export async function getCollectionForCharacter(characterId: number) {
  const character = await getCharacter(characterId);
  return character?.collectionId ? getCollection(character.collectionId) : null;
}

export async function createCollection(): Promise<CharacterCollectionRecord> {
  const now = new Date().toISOString();
  const collection = {
    collectionId: randomUUID(),
    characterIds: [],
    createdAt: now,
    lastSeenAt: now,
    corporationSettings: [],
  };
  await saveCollection(collection);
  return collection;
}

export async function saveCollection(record: CharacterCollectionRecord) {
  const storage = await initStorage();
  await storage.runTransaction(async (transaction) => {
    const collections =
      (await transaction.getItem<CharacterCollectionRecord[]>("collections")) ?? [];
    const index = collections.findIndex(
      (collection) => collection.collectionId === record.collectionId,
    );
    const normalized = {
      ...record,
      corporationSettings: normalizeCorporationSettings(record.corporationSettings),
    };
    if (index === -1) collections.push(normalized);
    else collections[index] = normalized;
    transaction.setItem("collections", collections);
  });
}

export async function deleteCharacter(
  characterId: number,
  collectionId: string,
  providedStorage?: Storage,
) {
  const storage = providedStorage ?? (await initStorage());
  await storage.runTransaction(async (transaction) => {
    const character = normalizeCharacter(
      await transaction.getItem<unknown>(characterRecordKey(characterId)),
    );
    if (!character || character.collectionId !== collectionId) {
      throw new Error("Character is not attached to this collection.");
    }

    const storedCollections = await transaction.getItem<CharacterCollectionRecord[]>("collections");
    const collections = storedCollections ?? [];
    for (const collection of collections) {
      collection.characterIds = collection.characterIds.filter((id) => id !== characterId);
    }
    transaction.deleteItem(characterRecordKey(characterId));
    transaction.deleteItem(characterTokenKey(characterId));
    transaction.setItem("collections", collections);
  });
}

export async function mergeCollections(
  targetId: string,
  sourceId: string,
  providedStorage?: Storage,
) {
  if (targetId === sourceId) return;
  const storage = providedStorage ?? (await initStorage());
  await storage.runTransaction(async (transaction) => {
    const storedCollections = await transaction.getItem<CharacterCollectionRecord[]>("collections");
    const collections = storedCollections ?? [];
    const target = collections.find((collection) => collection.collectionId === targetId);
    const source = collections.find((collection) => collection.collectionId === sourceId);
    if (!target || !source) throw new Error("Collection not found");
    const characters = await Promise.all(
      source.characterIds.map(async (characterId) => {
        const character = normalizeCharacter(
          await transaction.getItem<unknown>(characterRecordKey(characterId)),
        );
        if (!character || character.collectionId !== sourceId) {
          throw new Error(
            "Collection membership is inconsistent; migration or repair is required.",
          );
        }
        return character;
      }),
    );
    target.characterIds = [...new Set([...target.characterIds, ...source.characterIds])];
    target.lastSeenAt = new Date().toISOString();
    target.facilities = mergeFacilitySettings(
      normalizeFacilitySettings(target.facilities),
      normalizeFacilitySettings(source.facilities),
    );
    target.corporationSettings = mergeCorporationSettings(
      target.corporationSettings,
      source.corporationSettings,
    );
    for (const character of characters) {
      if (character.collectionId === sourceId) character.collectionId = targetId;
    }
    const rawSessions = await transaction.getItem<StoredSessionRecord[]>("sessions");
    const sessions = normalizeSessions(rawSessions);
    for (const session of sessions) {
      if (session.collectionId === sourceId) session.collectionId = targetId;
    }
    for (const character of characters) {
      if (character.collectionId === targetId) {
        transaction.setItem(characterRecordKey(character.characterId), character);
      }
    }
    transaction.setItem("sessions", sessions);
    transaction.setItem(
      "collections",
      collections.filter((collection) => collection.collectionId !== sourceId),
    );
  });
}

export async function getCollectionFacilities(
  collectionId: string,
): Promise<FacilitySettingsPayload> {
  return normalizeFacilitySettings((await getCollection(collectionId))?.facilities);
}

/** Returns normalized corporation support and planning-source settings for a collection. */
export async function getCollectionCorporationSettings(collectionId?: string) {
  if (!collectionId) return [];
  return normalizeCorporationSettings((await getCollection(collectionId))?.corporationSettings);
}

/** Returns whether a collection has a Director with the scopes required for corporation refresh. */
export async function hasCollectionRefreshEligibleDirector(
  collectionId: string,
  corporationId: number,
) {
  const collection = await getCollection(collectionId);
  if (!collection) return false;
  const characters = await Promise.all(
    collection.characterIds.map((characterId) => getCharacter(characterId)),
  );
  return characters.some(
    (character) =>
      character?.corporationId === corporationId
      && character.hasDirectorRole === true
      && hasCorporationRefreshScopes(character.personalAuth.scopes),
  );
}

/** Saves one corporation's support and planning-source settings for a collection. */
export async function saveCollectionCorporationSettings(
  collectionId: string,
  settings: CorporationCollectionSettings,
) {
  const normalizedSettings = normalizeCorporationSettings([settings]).find(
    (candidate) => candidate.corporationId === settings.corporationId,
  );
  if (!normalizedSettings) throw new Error("Invalid corporation settings.");
  const storage = await initStorage();
  return storage.runTransaction(async (transaction) => {
    const collections =
      (await transaction.getItem<CharacterCollectionRecord[]>("collections")) ?? [];
    const collection = collections.find((record) => record.collectionId === collectionId);
    if (!collection) throw new Error("Collection not found");
    const existing = normalizeCorporationSettings(collection.corporationSettings);
    collection.corporationSettings = [
      ...existing.filter((candidate) => candidate.corporationId !== settings.corporationId),
      normalizedSettings,
    ];
    transaction.setItem("collections", collections);
    return normalizedSettings;
  });
}

/** Merges facility settings into the collection, keeping the newer edit. */
export async function saveCollectionFacilities(
  collectionId: string,
  payload: FacilitySettingsPayload,
): Promise<FacilitySettingsPayload> {
  const derived = await getCollection(collectionId);
  const storage = await initStorage();
  return storage.runTransaction(async (transaction) => {
    const collections =
      (await transaction.getItem<CharacterCollectionRecord[]>("collections")) ?? [];
    let collection = collections.find((record) => record.collectionId === collectionId);
    if (!collection) {
      // The collection may exist only as a record derived from character membership.
      if (!derived) throw new Error("Collection not found");
      collection = { ...derived };
      collections.push(collection);
    }
    const merged = mergeFacilitySettings(
      normalizeFacilitySettings(collection.facilities),
      normalizeFacilitySettings(payload),
    );
    collection.facilities = merged;
    transaction.setItem("collections", collections);
    return merged;
  });
}

export async function setCharacterOnDeployment(
  characterId: number,
  collectionId: string,
  onDeployment: boolean,
) {
  const existing = await getCharacter(characterId);
  if (!existing || existing.collectionId !== collectionId) {
    throw new Error("Character is not attached to this collection.");
  }
  const storage = await initStorage();
  await storage.runTransaction(async (transaction) => {
    const record =
      normalizeCharacter(await transaction.getItem<unknown>(characterRecordKey(characterId)))
      ?? existing;
    if (record.collectionId !== collectionId) {
      throw new Error("Character is not attached to this collection.");
    }
    transaction.setItem(characterRecordKey(characterId), { ...record, onDeployment });
  });
}

/** Persists a Director's consent for non-Director corporation refreshes. */
export async function setCharacterCorpRefreshOptIn(
  characterId: number,
  collectionId: string,
  enabled: boolean,
): Promise<void> {
  const existing = await getCharacter(characterId);
  if (!existing || existing.collectionId !== collectionId) {
    throw new Error("Character is not attached to this collection.");
  }
  const storage = await initStorage();
  await storage.runTransaction(async (transaction) => {
    const stored = await transaction.getItem<unknown>(characterRecordKey(characterId));
    const record = normalizeCharacter(stored) ?? existing;
    if (record.collectionId !== collectionId) {
      throw new Error("Character is not attached to this collection.");
    }
    if (record.hasDirectorRole !== true) {
      throw new Error("Only a Director can change corporation refresh opt-in.");
    }
    transaction.setItem(
      characterRecordKey(characterId),
      {
        ...record,
        allowCorpRefreshOptIn: enabled,
      },
    );
  });
}

/**
 * Persists a rotated token for one character without touching any other field or character.
 * If another session already stored a still-usable token for the same character, that token wins so
 * a slower writer cannot restore an already-consumed refresh token.
 */
export async function saveCharacterTokens(
  characterId: number,
  previousAccessToken: string,
  tokenSet: TokenSet,
): Promise<TokenSet> {
  const character = await getCharacter(characterId, { fresh: true });
  if (!character) return tokenSet;
  const storage = await initStorage();
  return storage.runTransaction(async (transaction) => {
    const stored =
      normalizeTokenSet(
        await transaction.getItem<Partial<TokenSet>>(characterTokenKey(characterId)),
      ) ?? character.personalAuth;
    if (
      stored.accessToken !== previousAccessToken
      && stored.accessToken !== tokenSet.accessToken
      && Date.parse(stored.accessTokenExpiresAt) > Date.now() + 5 * 60 * 1000
    ) {
      return stored;
    }
    transaction.setItem(characterTokenKey(characterId), tokenSet);
    return tokenSet;
  });
}

export async function getSession(sessionId: string) {
  return (await getSessions()).find((session) => session.sessionId === sessionId) ?? null;
}

export async function deleteSession(sessionId: string) {
  const storage = await initStorage();
  await storage.runTransaction(async (transaction) => {
    const sessions = normalizeSessions(
      await transaction.getItem<StoredSessionRecord[]>("sessions"),
    );
    transaction.setItem(
      "sessions",
      sessions.filter((session) => session.sessionId !== sessionId),
    );
  });
}

export async function saveSession(record: SessionRecord) {
  const storage = await initStorage();
  await storage.runTransaction(async (transaction) => {
    const sessions = normalizeSessions(
      await transaction.getItem<StoredSessionRecord[]>("sessions"),
    );
    const index = sessions.findIndex((session) => session.sessionId === record.sessionId);
    if (index === -1) sessions.push(record);
    else sessions[index] = record;
    transaction.setItem("sessions", sessions);
  });
}

export async function savePendingMerge(mergeId: string, record: PendingMergeRecord) {
  const storage = await initStorage();
  await storage.setItem(`pending-merge:${mergeId}`, record);
}

export async function getPendingMerge(mergeId: string) {
  return (await initStorage()).getItem<PendingMergeRecord>(`pending-merge:${mergeId}`);
}

export async function deletePendingMerge(mergeId: string) {
  await (await initStorage()).deleteItem(`pending-merge:${mergeId}`);
}
