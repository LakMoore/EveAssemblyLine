import assert from "node:assert/strict";
import test from "node:test";
import {
  adjustStockpileQuantityRange,
  normalizeStockpileItemQuantities,
  normalizeStockpileQuantityRange,
  stockpileTargetQuantity,
} from "./stockpileItems";

void test("keeps stockpile bounds ordered when either bound crosses the other", () => {
  assert.deepEqual(
    adjustStockpileQuantityRange({ minQuantity: 5, maxQuantity: 8 }, "minQuantity", 4),
    { minQuantity: 4, maxQuantity: 8 },
  );
  assert.deepEqual(
    adjustStockpileQuantityRange({ minQuantity: 5, maxQuantity: 8 }, "minQuantity", 10),
    { minQuantity: 10, maxQuantity: 10 },
  );
  assert.deepEqual(
    adjustStockpileQuantityRange({ minQuantity: 5, maxQuantity: 8 }, "maxQuantity", 10),
    { minQuantity: 5, maxQuantity: 10 },
  );
  assert.deepEqual(
    adjustStockpileQuantityRange({ minQuantity: 5, maxQuantity: 8 }, "maxQuantity", 3),
    { minQuantity: 3, maxQuantity: 3 },
  );
});

void test("migrates a legacy stockpile quantity to equal bounds", () => {
  assert.deepEqual(
    normalizeStockpileQuantityRange({ quantity: 8 }),
    {
      minQuantity: 8,
      maxQuantity: 8,
    },
  );
  assert.deepEqual(
    normalizeStockpileItemQuantities({ typeId: 34, quantity: 8, name: "Tritanium" }),
    { typeId: 34, name: "Tritanium", minQuantity: 8, maxQuantity: 8 },
  );
});

void test("rejects incomplete or inverted stockpile ranges", () => {
  assert.equal(normalizeStockpileQuantityRange({ minQuantity: 10 }), null);
  assert.equal(normalizeStockpileQuantityRange({ minQuantity: 13, maxQuantity: 12 }), null);
  assert.equal(normalizeStockpileQuantityRange({ quantity: 0 }), null);
});

void test("refills to the maximum attainable total using stock-unit multiples", () => {
  assert.equal(stockpileTargetQuantity(6, 8, 0), 8);
  assert.equal(stockpileTargetQuantity(6, 8, 1) - 1, 6);
  assert.equal(stockpileTargetQuantity(10, 12, 0), 12);
  assert.equal(stockpileTargetQuantity(10, 12, 7) - 7, 4);
  assert.equal(stockpileTargetQuantity(10, 12, 9) - 9, 2);
  assert.equal(stockpileTargetQuantity(10, 12, 10), 10);
  assert.equal(stockpileTargetQuantity(10, 12, 11), 10);
  assert.equal(stockpileTargetQuantity(10, 10, 7) - 7, 3);
});
