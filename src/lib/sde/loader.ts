import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  BlueprintsRecord,
  BlueprintsRecordActivitiesManufacturingMaterialsItem,
  BlueprintsRecordActivitiesManufacturingProductsItem,
  BlueprintsRecordActivitiesReactionMaterialsItem,
  BlueprintsRecordActivitiesReactionProductsItem,
  CompressibleTypesRecord,
  DogmaAttributesRecord,
  DogmaEffectsRecord,
  GroupsRecord,
  IndustryAssemblyLinesRecord,
  IndustryInstallationTypesRecord,
  IndustryModifierSourcesRecord,
  IndustryTargetFiltersRecord,
  MapSolarSystemsRecord,
  MarketGroupsRecord,
  NpcStationsRecord,
  TypeDogmaRecord,
  TypeBonusRecord,
  TypesRecord,
  TypeMaterialsRecord,
} from "./generated";
import { z } from "zod";

const processedDir = resolve("sde/processed");
const rigSizeAttribute = 1547;
export type LoadedType = TypesRecord & { packagedVolume?: number };
export type SkillPrerequisite = { skillId: number; level: number };
let sdeBuildNumber = "unknown";
const typeById = new Map<number, LoadedType>();
const marketGroupById = new Map<number, MarketGroupsRecord>();
const blueprintByBuildProductTypeId = new Map<
  number,
  { activity: "manufacturing" | "reaction"; blueprint: BlueprintsRecord }
>();
const blueprintById = new Map<number, BlueprintsRecord>();
const blueprintByInventionProductId = new Map<number, BlueprintsRecord[]>();
const productByTypeId = new Map<number, BlueprintsRecordActivitiesManufacturingProductsItem[]>();
const materialsByBlueprintId = new Map<
  number,
  BlueprintsRecordActivitiesManufacturingMaterialsItem[]
>();
const reactionMaterialsByBlueprintId = new Map<
  number,
  BlueprintsRecordActivitiesReactionMaterialsItem[]
>();
const activityInputTypeIds = new Set<number>();
const reactionProductByTypeId = new Map<number, BlueprintsRecordActivitiesReactionProductsItem[]>();
const compressibleTypeByTypeId = new Map<number, number>();
const typeMaterialsByTypeId = new Map<number, TypeMaterialsRecord>();
const dogmaEffectById = new Map<number, DogmaEffectsRecord>();
const groupById = new Map<number, GroupsRecord>();
const industryAssemblyLineById = new Map<number, IndustryAssemblyLinesRecord>();
const industryInstallationTypeById = new Map<number, IndustryInstallationTypesRecord>();
const industryModifierSourceByTypeId = new Map<number, IndustryModifierSourcesRecord>();
const industryTargetFilterById = new Map<number, IndustryTargetFiltersRecord>();
const typeBonusById = new Map<number, TypeBonusRecord>();
const systemById = new Map<number, MapSolarSystemsRecord>();
const stationById = new Map<number, NpcStationsRecord>();
const rigDogmaByTypeId = new Map<number, TypeDogmaRecord>();
const typeDogmaByTypeId = new Map<number, TypeDogmaRecord>();
const skillPrerequisitesByTypeId = new Map<number, SkillPrerequisite[]>();
const bonusDogmaAttributesById = new Map<number, DogmaAttributesRecord>();
const dogmaAttributeById = new Map<number, DogmaAttributesRecord>();
const loadPromises = new Map<string, Promise<unknown>>();
const localizedStationNameSchema = z.record(z.string(), z.string());
const stationNamingIndexSchema = z.object({
  version: z.literal(1),
  corporations: z.array(
    z.object({ _key: z.number().int().positive(), name: localizedStationNameSchema }),
  ),
  operations: z.array(
    z.object({ _key: z.number().int().positive(), operationName: localizedStationNameSchema }),
  ),
  planets: z.array(
    z.object({
      _key: z.number().int().positive(),
      uniqueName: localizedStationNameSchema.optional(),
    }),
  ),
  moons: z.array(
    z.object({
      _key: z.number().int().positive(),
      orbitID: z.number().int().positive(),
      orbitIndex: z.number().int().nonnegative(),
      uniqueName: localizedStationNameSchema.optional(),
    }),
  ),
});

function records<T>(file: string) {
  const path = join(processedDir, file);
  if (!existsSync(path)) return [] as T[];
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  return Array.isArray(value) ? (value as T[]) : [];
}

function packagedVolumes() {
  const path = join(processedDir, "repackagedvolumes.json");
  if (!existsSync(path)) return new Map<number, number>();
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) return new Map<number, number>();
  return new Map(
    Object
      .entries(value)
      .flatMap(([typeId, volume]) =>
        /^\d+$/.test(typeId) && typeof volume === "number" && Number.isFinite(volume) && volume >= 0
          ? [[Number(typeId), volume] as const]
          : [],
      ),
  );
}

function requireProcessedSde() {
  if (!existsSync(processedDir)) {
    throw new Error("SDE is not prepared. Run npm run sde:prepare before using SDE-backed routes.");
  }
}

function getOnce<T>(name: string, get: () => T) {
  const cached = loadPromises.get(name);
  if (cached) return cached as Promise<T>;
  const promise = Promise.resolve()
    .then(() => {
      requireProcessedSde();
      return get();
    })
    .catch((error: unknown) => {
      loadPromises.delete(name);
      throw error;
    });
  loadPromises.set(name, promise);
  return promise;
}

/** Returns the compact, station-referenced naming index produced during SDE preparation. */
export function getStationNamingData() {
  return getOnce(
    "stationNaming",
    () => {
      const path = join(processedDir, "stationNaming.json");
      if (!existsSync(path)) {
        throw new Error("SDE station naming data is missing. Run npm run sde:prepare.");
      }
      const parsed = stationNamingIndexSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
      if (!parsed.success) {
        throw new Error("Processed station naming data is invalid. Run npm run sde:prepare.");
      }
      const { corporations, operations, planets, moons } = parsed.data;
      return {
        corporations: new Map(corporations.map(({ _key, name }) => [_key, { name }])),
        operations: new Map(operations.map(({ _key, operationName }) => [_key, { operationName }])),
        planets: new Map(planets.map(({ _key, uniqueName }) => [_key, { uniqueName }])),
        moons: new Map(
          moons.map(({ _key, orbitID, orbitIndex, uniqueName }) => [
            _key,
            { orbitID, orbitIndex, uniqueName },
          ]),
        ),
      };
    },
  );
}

export function getTypes() {
  return getOnce(
    "types",
    () => {
      const packagedVolumeByTypeId = packagedVolumes();
      for (const record of records<TypesRecord>("types.json")) {
        const packagedVolume = packagedVolumeByTypeId.get(record._key);
        typeById.set(
          record._key,
          packagedVolume === undefined ? record : { ...record, packagedVolume },
        );
      }
      return typeById;
    },
  );
}

export function getMarketGroups() {
  return getOnce(
    "marketGroups",
    () => {
      for (const record of records<MarketGroupsRecord>("marketGroups.json")) {
        marketGroupById.set(record._key, record);
      }
      return marketGroupById;
    },
  );
}

export function getBlueprints() {
  return getOnce(
    "blueprints",
    () => {
      for (const record of records<BlueprintsRecord>("blueprints.json")) {
        blueprintById.set(record._key, record);
        const manufacturing = record.activities.manufacturing;
        if (manufacturing?.materials) {
          materialsByBlueprintId.set(record._key, manufacturing.materials);
        }
        if (manufacturing?.products) {
          for (const product of manufacturing.products) {
            blueprintByBuildProductTypeId.set(
              product.typeID,
              {
                activity: "manufacturing",
                blueprint: record,
              },
            );
          }
          for (const product of manufacturing.products) {
            productByTypeId.set(
              product.typeID,
              [...(productByTypeId.get(product.typeID) ?? []), product],
            );
          }
        }
        const reaction = record.activities.reaction;
        if (reaction?.materials) {
          reactionMaterialsByBlueprintId.set(record._key, reaction.materials);
        }
        if (reaction?.products) {
          for (const product of reaction.products) {
            blueprintByBuildProductTypeId.set(
              product.typeID,
              {
                activity: "reaction",
                blueprint: record,
              },
            );
            reactionProductByTypeId.set(
              product.typeID,
              [...(reactionProductByTypeId.get(product.typeID) ?? []), product],
            );
          }
        }
        const invention = record.activities.invention;
        for (const product of invention?.products ?? []) {
          blueprintByInventionProductId.set(
            product.typeID,
            [...(blueprintByInventionProductId.get(product.typeID) ?? []), record],
          );
        }
      }
      return {
        byBuildProductTypeId: blueprintByBuildProductTypeId,
        byBlueprintId: blueprintById,
        byInventionProductId: blueprintByInventionProductId,
        productByTypeId,
        materialsByBlueprintId,
        reactionMaterialsByBlueprintId,
        reactionProductByTypeId,
      };
    },
  );
}

export async function getCompressibleTypes() {
  const types = await getTypes();
  return getOnce(
    "compressibleTypes",
    () => {
      for (const record of records<CompressibleTypesRecord>("compressibleTypes.json")) {
        if (types.get(record.compressedTypeID)?.name.en.startsWith("Batch Compressed ")) continue;
        compressibleTypeByTypeId.set(record._key, record.compressedTypeID);
      }
      return compressibleTypeByTypeId;
    },
  );
}

export function getTypeMaterials() {
  return getOnce(
    "typeMaterials",
    () => {
      for (const record of records<TypeMaterialsRecord>("typeMaterials.json")) {
        typeMaterialsByTypeId.set(record._key, record);
      }
      return typeMaterialsByTypeId;
    },
  );
}

export function getActivityInputTypeIds() {
  return getOnce(
    "activityInputTypeIds",
    async () => {
      const indexes = await getBlueprints();
      for (const materials of indexes.materialsByBlueprintId.values()) {
        for (const material of materials) activityInputTypeIds.add(material.typeID);
      }
      for (const materials of indexes.reactionMaterialsByBlueprintId.values()) {
        for (const material of materials) activityInputTypeIds.add(material.typeID);
      }
      for (const blueprint of indexes.byBlueprintId.values()) {
        for (const material of blueprint.activities.invention?.materials ?? []) {
          activityInputTypeIds.add(material.typeID);
        }
      }
      return activityInputTypeIds;
    },
  );
}

export function getSystems() {
  return getOnce(
    "systems",
    () => {
      for (const record of records<MapSolarSystemsRecord>("mapSolarSystems.json")) {
        systemById.set(record._key, record);
      }
      return systemById;
    },
  );
}

export function getStations() {
  return getOnce(
    "stations",
    () => {
      for (const record of records<NpcStationsRecord>("npcStations.json")) {
        stationById.set(record._key, record);
      }
      return stationById;
    },
  );
}

export async function getRigDogma() {
  return getOnce(
    "rigDogma",
    async () => {
      const typeDogma = await getTypeDogma();
      for (const [typeId, record] of typeDogma) {
        if (
          record.dogmaAttributes.some((attribute) => attribute.attributeID === rigSizeAttribute)
        ) {
          rigDogmaByTypeId.set(typeId, record);
        }
      }
      return rigDogmaByTypeId;
    },
  );
}

export function getTypeDogma() {
  return getOnce(
    "typeDogma",
    async () => {
      const types = await getTypes();
      for (const record of records<TypeDogmaRecord>("typeDogma.json")) {
        // don't load the dogma for types that don't exist in "our" SDE
        if (!types.has(record._key)) continue;
        typeDogmaByTypeId.set(record._key, record);
      }
      return typeDogmaByTypeId;
    },
  ).then((typeDogma) => typeDogma);
}

/** Loads the skill prerequisites encoded in the SDE skill dogma attributes. */
export async function getSkillPrerequisites() {
  return getOnce(
    "skillPrerequisites",
    async () => {
      const typeDogma = await getTypeDogma();
      for (const [skillId, record] of typeDogma) {
        const prerequisites = [182, 183, 184].flatMap((attributeId, index) => {
          const skillAttribute = record.dogmaAttributes.find(
            (attribute) => attribute.attributeID === attributeId,
          );
          const levelAttribute = record.dogmaAttributes.find(
            (attribute) => attribute.attributeID === 277 + index,
          );
          return skillAttribute
            && levelAttribute
            && Number.isSafeInteger(skillAttribute.value)
            && skillAttribute.value > 0
            && Number.isSafeInteger(levelAttribute.value)
            && levelAttribute.value > 0
            ? [{ skillId: skillAttribute.value, level: levelAttribute.value }]
            : [];
        });
        if (prerequisites.length > 0) skillPrerequisitesByTypeId.set(skillId, prerequisites);
      }
      return skillPrerequisitesByTypeId;
    },
  );
}

export async function getBonusDogmaAttributes() {
  const dogmaAttributes = await getDogmaAttributes();
  return getOnce(
    "bonusDogmaAttributes",
    () => {
      for (const record of dogmaAttributes.values()) {
        if (record.attributeCategoryID === 37) bonusDogmaAttributesById.set(record._key, record);
      }
      return bonusDogmaAttributesById;
    },
  );
}

export function getDogmaAttributes() {
  return getOnce(
    "dogmaAttributes",
    () => {
      for (const record of records<DogmaAttributesRecord>("dogmaAttributes.json")) {
        dogmaAttributeById.set(record._key, record);
      }
      return dogmaAttributeById;
    },
  );
}

export function getDogmaEffects() {
  return getOnce(
    "dogmaEffects",
    () => {
      for (const record of records<DogmaEffectsRecord>("dogmaEffects.json")) {
        dogmaEffectById.set(record._key, record);
      }
      return dogmaEffectById;
    },
  );
}

export function getGroups() {
  return getOnce(
    "groups",
    () => {
      for (const record of records<GroupsRecord>("groups.json")) groupById.set(record._key, record);
      return groupById;
    },
  );
}

export function getIndustryAssemblyLines() {
  return getOnce(
    "industryAssemblyLines",
    () => {
      for (const record of records<IndustryAssemblyLinesRecord>("industryAssemblyLines.json")) {
        industryAssemblyLineById.set(record._key, record);
      }
      return industryAssemblyLineById;
    },
  );
}

export function getIndustryInstallationTypes() {
  return getOnce(
    "industryInstallationTypes",
    () => {
      for (const record of records<IndustryInstallationTypesRecord>(
        "industryInstallationTypes.json",
      )) {
        industryInstallationTypeById.set(record._key, record);
      }
      return industryInstallationTypeById;
    },
  );
}

export function getIndustryModifierSources() {
  return getOnce(
    "industryModifierSources",
    () => {
      for (const record of records<IndustryModifierSourcesRecord>("industryModifierSources.json")) {
        industryModifierSourceByTypeId.set(record._key, record);
      }
      return industryModifierSourceByTypeId;
    },
  );
}

export function getIndustryTargetFilters() {
  return getOnce(
    "industryTargetFilters",
    () => {
      for (const record of records<IndustryTargetFiltersRecord>("industryTargetFilters.json")) {
        industryTargetFilterById.set(record._key, record);
      }
      return industryTargetFilterById;
    },
  );
}

export function getTypeBonuses() {
  return getOnce(
    "typeBonuses",
    () => {
      for (const record of records<TypeBonusRecord>("typeBonus.json")) {
        typeBonusById.set(record._key, record);
      }
      return typeBonusById;
    },
  );
}

export function getSdeBuildNumber() {
  return getOnce(
    "metadata",
    () => {
      const metadata = records<{ buildNumber?: unknown }>("_sde.json")[0];
      sdeBuildNumber =
        typeof metadata.buildNumber === "number" ? String(metadata.buildNumber) : "unknown";
      return sdeBuildNumber;
    },
  );
}
