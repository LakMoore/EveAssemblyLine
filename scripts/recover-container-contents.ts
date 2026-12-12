import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** Holds the item fields needed to aggregate inventory by type. */
type SnapshotAsset = {
  typeId: number;
  quantity: number;
  locationId?: number;
  containerId?: number;
};

/** Defines the snapshot, item-name mapping, container, and optional output paths. */
type ScriptOptions = {
  snapshotPath: string;
  containerId: number;
  namesPath: string;
  outputPath?: string;
};

/** Parses the required arguments for one retained simulator snapshot and container. */
function parseArguments(arguments_: string[]): ScriptOptions {
  const values = new Map<string, string>();
  for (let index = 0; index < arguments_.length; index += 2) {
    const key = arguments_[index];
    const value = arguments_[index + 1];
    if (!key.startsWith("--") || !value || value.startsWith("--")) {
      throw new Error(
        "Usage: npm exec tsx scripts/recover-container-contents.ts -- --snapshot <file> --container-id <id> [--names-file <file>] [--out <file>]",
      );
    }
    if (values.has(key)) throw new Error(`Argument ${key} was provided more than once.`);
    values.set(key, value);
  }

  const snapshotPath = values.get("--snapshot");
  const containerIdValue = values.get("--container-id");
  const namesPathValue = values.get("--names-file");
  const unknownArguments = [...values.keys()].filter(
    (key) => !["--snapshot", "--container-id", "--out", "--names-file"].includes(key),
  );
  if (unknownArguments.length > 0) {
    throw new Error(`Unknown argument: ${unknownArguments.join(", ")}`);
  }
  if (!snapshotPath || !containerIdValue || !/^[1-9]\d*$/.test(containerIdValue)) {
    throw new Error(
      "Usage: npm exec tsx scripts/recover-container-contents.ts -- --snapshot <file> --container-id <id> [--names-file <file>] [--out <file>]",
    );
  }

  const containerId = Number(containerIdValue);
  if (!Number.isSafeInteger(containerId)) throw new Error("Container ID must be a safe integer.");
  const outputPathValue = values.get("--out");

  return {
    snapshotPath: resolve(snapshotPath),
    containerId,
    namesPath: resolve(
      namesPathValue ?? resolve(dirname(resolve(snapshotPath)), "type-names.json"),
    ),
    ...(outputPathValue ? { outputPath: resolve(outputPathValue) } : {}),
  };
}

/** Reads and validates either a retained simulator request or a browser-cache export. */
async function readContainerAssets(
  snapshotPath: string,
  containerId: number,
): Promise<SnapshotAsset[]> {
  const snapshotText = await readFile(snapshotPath, "utf8");
  const snapshot: unknown = JSON.parse(snapshotText);
  if (!isRecord(snapshot)) {
    throw new Error("The selected file is not a supported snapshot.");
  }

  let assets: unknown[];
  let locationField: "locationId" | "containerId";
  if (typeof snapshot.rawRequestBody === "string") {
    const request: unknown = JSON.parse(snapshot.rawRequestBody);
    if (!isRecord(request) || !Array.isArray(request.assets)) {
      throw new Error("The retained request does not contain an assets array.");
    }
    assets = request.assets;
    locationField = "locationId";
  }
  else if (Array.isArray(snapshot.assets)) {
    if (!isRecord(snapshot.container) || snapshot.container.itemId !== containerId) {
      throw new Error(`The browser-cache export does not identify container ID ${containerId}.`);
    }
    assets = snapshot.assets;
    locationField = "containerId";
  }
  else {
    throw new Error("The file contains neither a retained request nor a browser-cache asset list.");
  }

  return assets.filter((asset: unknown): asset is SnapshotAsset => {
    if (!isRecord(asset)) return false;
    if (
      typeof asset.typeId !== "number"
      || !Number.isSafeInteger(asset.typeId)
      || typeof asset.quantity !== "number"
      || !Number.isSafeInteger(asset.quantity)
      || asset.quantity < 0
      || (
        asset[locationField] !== undefined
        && (typeof asset[locationField] !== "number" || !Number.isSafeInteger(asset[locationField]))
      )
    ) {
      throw new Error("The snapshot contains an invalid asset record.");
    }
    return asset[locationField] === containerId;
  });
}

/** Reads the published English type names exported from the authenticated app session. */
async function readTypeNames(namesPath: string, typeIds: number[]): Promise<Map<number, string>> {
  const namesJson: unknown = JSON.parse(await readFile(namesPath, "utf8"));
  const names = new Map<number, string>();
  if (!isRecord(namesJson)) throw new Error("The type-names file must contain a JSON object.");
  for (const [typeIdText, name] of Object.entries(namesJson)) {
    const typeId = Number(typeIdText);
    if (
      !/^[1-9]\d*$/.test(typeIdText)
      || !Number.isSafeInteger(typeId)
      || typeof name !== "string"
      || name.trim().length === 0
    ) {
      throw new Error(`The type-names file contains an invalid entry for ${typeIdText}.`);
    }
    names.set(typeId, name.trim());
  }

  const missingTypeIds = typeIds.filter((typeId) => !names.has(typeId));
  if (missingTypeIds.length > 0) {
    throw new Error(`SDE names are missing for type IDs: ${missingTypeIds.join(", ")}`);
  }
  return names;
}

/** Narrows JSON objects before inspecting retained or API response fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Aggregates direct contents by type and formats them as an EVE Multibuy list. */
async function createMultibuyList(
  assets: SnapshotAsset[],
  namesPath: string,
): Promise<{ text: string; typeCount: number; totalQuantity: number }> {
  const quantities = new Map<number, number>();
  for (const asset of assets) {
    const quantity = quantities.get(asset.typeId) ?? 0;
    const total = quantity + asset.quantity;
    if (!Number.isSafeInteger(total)) {
      throw new Error(`Quantity overflow while aggregating type ${asset.typeId}.`);
    }
    quantities.set(asset.typeId, total);
  }

  const names = await readTypeNames(namesPath, [...quantities.keys()]);
  const entries = [...quantities]
    .map(([typeId, quantity]) => {
      const name = names.get(typeId);
      if (!name) throw new Error(`SDE name is missing for type ID ${typeId}.`);
      return { name, quantity };
    })
    .sort((left, right) => left.name.localeCompare(right.name, "en"));
  return {
    text: entries.map(({ name, quantity }) => `${name}\t${quantity}`).join("\n"),
    typeCount: entries.length,
    totalQuantity: entries.reduce((total, entry) => total + entry.quantity, 0),
  };
}

/** Extracts a selected container's snapshot contents and writes or prints Multibuy text. */
async function main(): Promise<void> {
  const options = parseArguments(process.argv.slice(2));
  const assets = await readContainerAssets(options.snapshotPath, options.containerId);
  if (assets.length === 0) {
    throw new Error(`No direct contents for container ID ${options.containerId} in this snapshot.`);
  }

  const result = await createMultibuyList(assets, options.namesPath);
  if (options.outputPath) {
    await mkdir(dirname(options.outputPath), { recursive: true });
    await writeFile(options.outputPath, `${result.text}\n`, "utf8");
    process.stderr.write(
      `Wrote ${result.typeCount} item types from ${assets.length} asset rows `
        + `(${result.totalQuantity} total units) to ${options.outputPath}\n`,
    );
    return;
  }
  process.stdout.write(`${result.text}\n`);
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : "Snapshot extraction failed."}\n`,
  );
  process.exitCode = 1;
});
