/** Versioned industry tax policy, separate from player-configured service taxes. */
export const industryTaxPolicy = {
  version: "viridian-scc-2024-02-01",
  sccRate: 0.04,
  npcFacilityRate: 0.0025,
  alphaRate: 0.0025,
} as const;

/** Auditable estimate for one install; unknown charges are never represented as zero. */
export interface JobInstallCost {
  status: "estimated" | "incomplete";
  basisValue: number | null;
  systemIndex: number | null;
  costMultiplier: number | null;
  facilityTaxRate: number | null;
  alphaTaxRate: number | null;
  systemCharge: number | null;
  facilityCharge: number | null;
  sccCharge: number | null;
  alphaCharge: number | null;
  total: number | null;
  missing: string[];
}

/** Inputs expressed as fractional rates, not display percentages. */
export interface JobCostInputs {
  basisValue?: number | null;
  systemIndex?: number | null;
  costMultiplier?: number | null;
  facilityTaxRate?: number | null;
  alphaTaxRate?: number | null;
}

/** Rounds displayed ISK estimates to cents, retaining full precision until the final charge. */
export function roundIsk(value: number): number {
  return Math.round(value);
}

/** Calculates Viridian industry charges; bonuses affect only the system-index component. */
export function calculateJobInstallCost(inputs: JobCostInputs): JobInstallCost {
  const basisValue = nonNegativeValue(inputs.basisValue);
  const systemIndex = nonNegativeValue(inputs.systemIndex);
  const costMultiplier = nonNegativeValue(inputs.costMultiplier);
  const facilityTaxRate = nonNegativeValue(inputs.facilityTaxRate);
  const alphaTaxRate = nonNegativeValue(inputs.alphaTaxRate);
  const missing = Object
    .entries({ basisValue, systemIndex, costMultiplier, facilityTaxRate, alphaTaxRate })
    .flatMap(([name, value]) => (value === null ? [name] : []));
  const systemCharge =
    basisValue === null || systemIndex === null || costMultiplier === null
      ? null
      : basisValue * systemIndex * costMultiplier;
  const facilityCharge =
    basisValue === null || facilityTaxRate === null ? null : basisValue * facilityTaxRate;
  const sccCharge = basisValue === null ? null : basisValue * industryTaxPolicy.sccRate;
  const alphaCharge =
    basisValue === null || alphaTaxRate === null ? null : basisValue * alphaTaxRate;
  const total =
    systemCharge === null || facilityCharge === null || sccCharge === null || alphaCharge === null
      ? null
      : systemCharge + facilityCharge + sccCharge + alphaCharge;
  return {
    status: total === null ? "incomplete" : "estimated",
    basisValue,
    systemIndex,
    costMultiplier,
    facilityTaxRate,
    alphaTaxRate,
    systemCharge,
    facilityCharge,
    sccCharge,
    alphaCharge,
    total,
    missing,
  };
}

/** Narrows optional financial inputs without treating invalid numbers as usable prices. */
function nonNegativeValue(value: number | null | undefined): number | null {
  return value === undefined || value === null || !Number.isFinite(value) || value < 0
    ? null
    : value;
}
