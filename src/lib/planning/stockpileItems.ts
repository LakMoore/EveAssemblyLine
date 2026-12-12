/** Validated minimum and maximum quantities for one stockpile item. */
export interface StockpileQuantityRange {
  minQuantity: number;
  maxQuantity: number;
}

/**
 * Keeps stockpile bounds ordered when one side crosses the other.
 *
 * @param range - Current minimum and maximum quantities.
 * @param editedBound - Bound changed by the user.
 * @param quantity - New value for the edited bound.
 * @returns Updated bounds with the opposite value adjusted when necessary.
 */
export function adjustStockpileQuantityRange(
  range: StockpileQuantityRange,
  editedBound: keyof StockpileQuantityRange,
  quantity: number,
): StockpileQuantityRange {
  if (editedBound === "minQuantity") {
    return {
      minQuantity: quantity,
      maxQuantity: Math.max(range.maxQuantity, quantity),
    };
  }
  return {
    minQuantity: Math.min(range.minQuantity, quantity),
    maxQuantity: quantity,
  };
}

/** Reads current range data or migrates a legacy single quantity to equal bounds. */
export function normalizeStockpileQuantityRange(value: unknown): StockpileQuantityRange | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const hasRange = Object.hasOwn(item, "minQuantity") || Object.hasOwn(item, "maxQuantity");
  const minQuantity = hasRange ? item.minQuantity : item.quantity;
  const maxQuantity = hasRange ? item.maxQuantity : item.quantity;
  if (
    !Number.isSafeInteger(minQuantity)
    || Number(minQuantity) < 1
    || !Number.isSafeInteger(maxQuantity)
    || Number(maxQuantity) < Number(minQuantity)
  ) {
    return null;
  }
  return { minQuantity: Number(minQuantity), maxQuantity: Number(maxQuantity) };
}

/** Removes a legacy quantity field while returning a normalized stockpile item range. */
export function normalizeStockpileItemQuantities<T extends object>(
  value: T,
): (Omit<T, "quantity" | "minQuantity" | "maxQuantity"> & StockpileQuantityRange) | null {
  const quantityRange = normalizeStockpileQuantityRange(value);
  if (!quantityRange) return null;
  const item = value as T & Record<string, unknown>;
  const {
    quantity: _legacyQuantity,
    minQuantity: _minQuantity,
    maxQuantity: _maxQuantity,
    ...remainingFields
  } = item;
  return { ...remainingFields, ...quantityRange };
}

/**
 * Returns the gross target that produces the smallest stock-unit multiple needed to reach min.
 *
 * @param minQuantity - Minimum desired stock quantity.
 * @param maxQuantity - Maximum desired stock quantity; the range also defines the stock unit.
 * @param availableQuantity - Eligible quantity already allocated to this stockpile item.
 * @returns Target quantity for the simulator to compare against allocated supply.
 */
export function stockpileTargetQuantity(
  minQuantity: number,
  maxQuantity: number,
  availableQuantity: number,
): number {
  if (
    !Number.isSafeInteger(minQuantity)
    || minQuantity < 1
    || !Number.isSafeInteger(maxQuantity)
    || maxQuantity < minQuantity
    || !Number.isSafeInteger(availableQuantity)
    || availableQuantity < 0
  ) {
    throw new Error("Stockpile quantities must be valid nonnegative safe integers.");
  }
  if (availableQuantity >= minQuantity) return minQuantity;
  const stockUnit = maxQuantity - minQuantity || 1;
  const refillQuantity = Math.ceil((minQuantity - availableQuantity) / stockUnit) * stockUnit;
  return availableQuantity + refillQuantity;
}
