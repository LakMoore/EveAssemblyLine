export type PasteListMode = "add" | "replace" | "subtract";

export type PasteListQuantityItem = {
  typeId: number;
  quantity?: number;
  minQuantity?: number;
  maxQuantity?: number;
};

function quantityRange(item: PasteListQuantityItem) {
  const quantity = item.quantity ?? 0;
  return {
    minQuantity: item.minQuantity ?? quantity,
    maxQuantity: item.maxQuantity ?? quantity,
  };
}

/** Reconciles result rows with existing rows without reusing duplicate type metadata. */
export function reconcilePasteListItems<
  T extends PasteListQuantityItem,
  R extends PasteListQuantityItem,
>(currentItems: T[], resultItems: R[], createItem: (item: R) => T): T[] {
  const existingItemsByTypeId = new Map<number, T[]>();
  for (const item of currentItems) {
    const matchingItems = existingItemsByTypeId.get(item.typeId) ?? [];
    matchingItems.push(item);
    existingItemsByTypeId.set(item.typeId, matchingItems);
  }

  return resultItems.map((item) => {
    const existing = existingItemsByTypeId.get(item.typeId)?.shift();
    if (!existing) return createItem(item);
    if (
      existing.minQuantity !== undefined
      || existing.maxQuantity !== undefined
      || item.minQuantity !== undefined
      || item.maxQuantity !== undefined
    ) {
      const existingRange = quantityRange(existing);
      const importedMin = item.minQuantity ?? item.quantity;
      const importedMax = item.maxQuantity ?? item.quantity;
      return {
        ...existing,
        minQuantity: importedMin ?? existingRange.minQuantity,
        maxQuantity: importedMax ?? existingRange.maxQuantity,
        ...(existing.quantity === undefined ? {} : { quantity: undefined }),
      };
    }
    return { ...existing, quantity: item.quantity ?? existing.quantity };
  });
}

/** Applies a paste mode while preserving existing rows that are reduced to zero. */
export function applyPasteListMode<T extends PasteListQuantityItem>(
  currentItems: T[],
  importedItems: T[],
  mode: PasteListMode,
): T[] {
  if (mode === "replace") return importedItems;

  const merged = currentItems.map((item) => ({ ...item }));
  for (const item of importedItems) {
    const existingIndex = merged.findIndex((entry) => entry.typeId === item.typeId);
    if (existingIndex === -1) {
      if (mode === "add") merged.push(item);
      continue;
    }

    const existing = merged[existingIndex];
    const currentRange = quantityRange(existing);
    const importedRange = quantityRange(item);
    if (
      existing.minQuantity !== undefined
      || existing.maxQuantity !== undefined
      || item.minQuantity !== undefined
      || item.maxQuantity !== undefined
    ) {
      const minQuantity =
        mode === "subtract"
          ? Math.max(0, currentRange.minQuantity - importedRange.minQuantity)
          : currentRange.minQuantity + importedRange.minQuantity;
      const maxQuantity =
        mode === "subtract"
          ? Math.max(0, currentRange.maxQuantity - importedRange.maxQuantity)
          : currentRange.maxQuantity + importedRange.maxQuantity;
      merged[existingIndex] = {
        ...existing,
        minQuantity,
        maxQuantity,
        ...(existing.quantity === undefined ? {} : { quantity: undefined }),
      };
    }
    else {
      const currentQuantity = existing.quantity ?? 0;
      const importedQuantity = item.quantity ?? 0;
      merged[existingIndex] = {
        ...existing,
        quantity:
          mode === "subtract"
            ? Math.max(0, currentQuantity - importedQuantity)
            : currentQuantity + importedQuantity,
      };
    }
  }
  return merged;
}
