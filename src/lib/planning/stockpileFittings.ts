import { savedFittingSchema, type SavedFitting } from "@/lib/fittings/model";
import type { ClientStockpileItem, PlanStockpileItem } from "./types";
import { reconcilePasteListItems, type PasteListMode } from "@/lib/reference/pasteListOperations";
import { normalizeStockpileQuantityRange } from "./stockpileItems";

/** By-value fitting contents remain usable even after the library entry is deleted. */
export const stockpileFittingSnapshotSchema = savedFittingSchema.pick({
  id: true,
  shipTypeId: true,
  items: true,
});

/** Immutable numeric contents stored alongside the fitting's stockpile quantity. */
export type StockpileFittingSnapshot = ReturnType<typeof stockpileFittingSnapshotSchema.parse>;

/** Reconciles type paste results without retaining fitting demand when replacing the whole list. */
export function reconcileStockpilePaste(
  current: ClientStockpileItem[],
  result: Array<{
    typeId: number;
    name: string;
    quantity?: number;
    minQuantity?: number;
    maxQuantity?: number;
    category?: string;
  }>,
  mode: PasteListMode,
): ClientStockpileItem[] {
  return [
    ...(mode === "replace" ? [] : current.filter((item) => item.fitting)),
    ...reconcilePasteListItems(
      current.filter((item) => !item.fitting),
      result,
      (item) => {
        const quantityRange = normalizeStockpileQuantityRange(item) ?? {
          minQuantity: 1,
          maxQuantity: 1,
        };
        return {
          name: item.name,
          categoryName: item.category ?? "Unknown",
          typeId: item.typeId,
          ...quantityRange,
          me: 0,
          te: 0,
          fromCompression: false,
          isIncluded: true,
        };
      },
    ),
  ];
}

/** Adds one fitting, incrementing its existing row without refreshing its saved snapshot. */
export function addStockpileFitting(
  items: ClientStockpileItem[],
  fitting: SavedFitting,
): ClientStockpileItem[] {
  const existing = items.find((item) => item.fitting?.id === fitting.id);
  if (existing) {
    const minQuantity = checkedQuantity(existing.minQuantity + 1);
    const maxQuantity = checkedQuantity(existing.maxQuantity + 1);
    return items.map((item) => (item === existing ? { ...item, minQuantity, maxQuantity } : item));
  }
  return [
    {
      name: fitting.name,
      typeId: fitting.shipTypeId,
      categoryName: "Fitting",
      minQuantity: 1,
      maxQuantity: 1,
      me: 0,
      te: 0,
      fromCompression: false,
      isIncluded: true,
      fitting: {
        id: fitting.id,
        shipTypeId: fitting.shipTypeId,
        items: fitting.items.map((item) => ({ ...item })),
      },
    },
    ...items,
  ];
}

/** Rejects unsafe multiplication/addition rather than sending rounded quantities to the simulator. */
function checkedQuantity(quantity: number): number {
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw new Error("Stockpile quantities must be positive safe integers.");
  }
  return quantity;
}

/** Expands included fitting snapshots to hull and item demand at the simulator boundary. */
export function expandStockpileItems(items: readonly ClientStockpileItem[]): PlanStockpileItem[] {
  const expanded: PlanStockpileItem[] = [];
  for (const item of items) {
    if (item.isIncluded === false) continue;
    const quantityRange = normalizeStockpileQuantityRange(item);
    if (!quantityRange) {
      throw new Error(`Invalid stockpile quantity range for ${item.name}.`);
    }
    if (!item.fitting) {
      expanded.push({
        typeId: item.typeId,
        ...quantityRange,
        me: item.me,
        te: item.te,
        fromCompression: item.fromCompression,
      });
      continue;
    }
    const snapshot = stockpileFittingSnapshotSchema.safeParse(item.fitting);
    if (!snapshot.success) throw new Error(`Invalid saved fitting contents for ${item.name}.`);
    const totals = new Map<number, { minQuantity: number; maxQuantity: number }>([
      [
        snapshot.data.shipTypeId,
        {
          minQuantity: checkedQuantity(quantityRange.minQuantity),
          maxQuantity: checkedQuantity(quantityRange.maxQuantity),
        },
      ],
    ]);
    for (const component of snapshot.data.items) {
      const current = totals.get(component.type_id) ?? { minQuantity: 0, maxQuantity: 0 };
      totals.set(
        component.type_id,
        {
          minQuantity: checkedQuantity(
            current.minQuantity + checkedQuantity(component.quantity * quantityRange.minQuantity),
          ),
          maxQuantity: checkedQuantity(
            current.maxQuantity + checkedQuantity(component.quantity * quantityRange.maxQuantity),
          ),
        },
      );
    }
    for (const [typeId, quantityRange] of totals) {
      expanded.push({ typeId, ...quantityRange, me: 0, te: 0, fromCompression: false });
    }
  }
  return expanded;
}
