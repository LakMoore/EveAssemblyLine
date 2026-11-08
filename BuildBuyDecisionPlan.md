# Build/Buy Opportunity Detection: Implementation Handoff

## Purpose

Extend AssemblyLine's deterministic industry simulator to detect market opportunities where buying
a requested product or intermediate is preferable to building it. Apply qualifying decisions
automatically, produce a consistent revised plan, and explain each decision and its savings.

This is a build-first opportunity detector, not a global economic optimizer. Completing a useful,
explainable plan promptly is more important than finding an ISK-exact optimum. Preserve exact
quantities, inventory conservation and blueprint feasibility; allow approximation in economic
comparisons. Do not add a combinatorial search or MILP prerequisite.

Read `AGENTS.md`, `.github/copilot-instructions.md` and `CurrentPlan.md` before implementation.
This document specifies planned behavior, not already-shipped functionality.

## Confirmed User Requirements

- Start from manufacturing/reacting everything that can be built; purchase unavoidable raw inputs.
- Include final requested products as well as intermediate products in opportunity detection.
- Apply recommendations immediately, not through a separate approval workflow.
- Support a preferred market and Sell, Buy or Split valuation. Default to Jita Sell.
- Support a percentage saving threshold and minimum absolute ISK saving.
- Always prefer eligible owned finished goods and inputs during fulfillment. Do not purchase stock
  that is already available and eligible for this plan.
- Use market-valued inputs in economic comparisons. Owned inventory lowers additional cash needed,
  not the economic build/buy comparison. Report economic cost and additional cash separately.
- No eligible product market price means build, with an explanatory warning where appropriate.
- No available required BPC means buy the output if an eligible market purchase exists.
- If neither product nor required blueprint can be purchased/acquired, surface the unresolved
  requirement for the user. Never invent a blueprint, recipe, price or feasible job.
- BPO acquisition is a separate capital expense, not a cost charged to one build/buy comparison.
- Show BPO break-even run count when a meaningful estimate can be calculated.
- Keep one aggregate installation cost per job and whole-ISK presentation. Do not restore
  scheduled/unscheduled financial columns or per-install cost rows.

## Market Price Eligibility

### Inputs and Scope

For each type and selected market, collect a validated snapshot of:

- Eligible sell-order prices and remaining quantities at that market.
- Highest applicable buy price using the existing station/range rules.
- Average daily traded volume and its history coverage/window.
- Fetch time, expiry, source status and source scope for orders and history independently.

Let `Q` be the aggregated quantity that must be acquired after eligible owned and already-committed
supply has been accounted for. Evaluate market eligibility against this quantity, not one job row's
quantity. Multiple branches must not independently claim the same sell depth or daily-volume budget.

Immediate Sell pricing is eligible only if applicable sell depth covers `Q`. A single cheap order
is not evidence that the whole quantity can be purchased at its price. Consume asks in ascending
price order to calculate the total acquisition value for `Q`; use its weighted unit value in the
comparison. Report cheapest ask separately if useful, but do not use it for an unsupported quantity.

Buy pricing is eligible only if an applicable buy quote exists and average daily traded volume
covers `Q`. This is a liquidity heuristic for placing a buy order, not a guarantee of execution or
delivery time. Do not interpret standing buy-order volume as available supply to the purchaser.

### Pricing Mode Decision Table

| Selected Mode | Sell Eligible | Buy Eligible | Effective Quote / Action                                                        |
| ------------- | ------------- | ------------ | ------------------------------------------------------------------------------- |
| Sell          | Yes           | Either       | Sell acquisition value                                                          |
| Sell          | No            | Either       | Build; do not fall back to Buy                                                  |
| Buy           | Either        | Yes          | Buy valuation                                                                   |
| Buy           | Either        | No           | Build; do not fall back to Sell                                                 |
| Split         | Yes           | Yes          | Midpoint of the quantity-aware Sell unit value and highest applicable Buy price |
| Split         | No            | Yes          | Buy valuation; report fallback                                                  |
| Split         | Yes           | No           | Sell acquisition value; report fallback                                         |
| Split         | No            | No           | Build; report missing market eligibility                                        |

Insufficient sell depth is treated like an unavailable Sell quote. Insufficient daily volume, missing
history or missing bid is treated like an unavailable Buy quote. Prices remain null when unavailable;
never substitute zero. For `Q = 0`, use owned/committed supply and create no acquisition decision.

### Explicit Initial Assumptions

- Equality is sufficient: sell depth and daily volume must be at least `Q`.
- Start with the existing seven-day average daily volume helper. Missing days count toward the
  seven-day denominator as zero, but absent/stale history remains an observable data limitation.
- ESI market history is regional, not station-specific. Label regional volume as a proxy for hub
  liquidity; do not claim to have measured station daily turnover.
- Use fresh snapshots for automatic economic switches. A refresh failure is not proof that no
  market exists: retain build-first behavior and report the data error distinctly.
- Preserve the global PLEX market override and existing buy-order coverage rules.
- Sell estimates exclude logistics and additional market fees in the first release. Buy and Split
  values are indicative unless a later explicit policy includes broker fees and waiting costs.
- Persist requested mode, effective mode and fallback reason separately.

These defaults should be configurable later without changing the decision schema.

## Blueprint Acquisition and Build Feasibility

Resolve blueprint access as part of each candidate build route:

1. Use eligible owned BPOs, reaction formulas and sufficient BPC runs.
2. If copying is possible, include any prerequisite BPO acquisition as capital expenditure and
   copying job costs in the operating route. A copy activity alone does not make a BPO available.
3. If invention is possible, include source blueprint access, copying where required, datacores,
   decryptors, invention attempts and job fees. Reuse the simulator's current probability policy;
   charge attempts, not just expected successful copies.
4. For externally sourced BPCs, use eligible public contract quotes or explicit manual prices.
5. Allow a user to explicitly declare a blueprint unavailable, overriding inferred availability.

Public-contract lookup is a prerequisite for reliable automatic evaluation of contract-only BPC
routes, but should not block a staged implementation using explicit manual quotes. Use public ESI
contract endpoints server-side outside simulation. Inspect contract items and validate BPC/BPO
identity, runs, ME/TE, quantity, contract state and expiry. A contract listing alone is insufficient.

Cache contract candidates by region/type; inspect details only for plausible candidates. Initially
accept clearly priced blueprint-only packages. Mixed bundles need explicit allocation or a manual
quote; do not silently assign the entire bundle price to one copy or ignore its other contents.
Track contract capacity so the same BPC or package cannot satisfy two independent demands.

Manual quotes specify blueprint type, copy count, runs per copy, ME/TE where known, total price,
availability and provenance. Unknown price and unavailable are different states.

| Product Market | Build Route                      | Outcome                                                                          |
| -------------- | -------------------------------- | -------------------------------------------------------------------------------- |
| Eligible       | Feasible and priced              | Compare build and buy                                                            |
| Eligible       | Blueprint explicitly unavailable | Buy only; no savings comparison against an invented build price                  |
| Eligible       | Build cost incomplete            | Keep feasible build-first route pending data, with incomplete comparison warning |
| Ineligible     | Feasible                         | Build, regardless of economic preference                                         |
| Ineligible     | Required blueprint unavailable   | Build required but blocked; retain unresolved demand and warning                 |
| Ineligible     | No production recipe             | Unresolved purchase requirement; no fabricated manufacturing job                 |

User build/buy restrictions and explicit overrides are hard constraints. If a forced action is
infeasible, report the conflict instead of silently violating the restriction. A missing market quote
must never override a buy-only restriction, nor an unavailable blueprint a build-only restriction.

## Cost Models to Record

Retain comparable alternatives for a type, quantity, destination and facility:

1. **Buy output:** acquisition value under the effective eligible market pricing mode.
2. **Build from purchased immediate inputs:** quantity-aware input values plus the production fee
   and required copying/invention/BPC acquisition operating costs.
3. **Build recursively:** terminal/raw input values plus all required upstream operating job and
   blueprint-copy costs, using the build-first route.
4. **Selected mixed route:** costs of the finally selected child routes plus this job's own fees.

An unavailable input quote makes the immediate-input comparison incomplete, but does not invalidate a
fully priced recursive route for that input. Do not substitute ESI adjusted prices for market values.
Adjusted prices remain the installation-fee EIV basis only.

Maintain two parallel measures:

- **Economic operating cost:** owned materials retain their market/opportunity value for comparisons.
- **Additional cash budget:** eligible owned stock and reusable owned blueprints require no new
  purchase expenditure. Still include future job fees, consumables and required external BPCs.

Charge only quantities consumed by the selected route. Do not charge existing active jobs again.
Identify reusable BPO/formula capital purchases once across the plan. Do not count material value
and the upstream job's complete build cost twice. Retain coproduct surplus quantities; use no
speculative resale credit by default.

Keep precision through calculations, round completed job costs to whole ISK, and present currency
without decimals. Small rounding discrepancies must not drive decisions near percentage thresholds.

## Build-First Opportunity Selection

### Evaluate First; Allocate Only the Selected Route

1. Discover the full bounded dependency graph and preserve root demand provenance.
2. Create an immutable build-first baseline, including eligible inventory and blueprint feasibility.
3. Calculate candidate child-route values bottom-up. Do not reserve assets or create durable jobs
   when merely evaluating alternatives.
4. Select from final requested products downward. Default to build; switch a branch to buy only if
   its quote is eligible, policy allows it and savings meet the user's thresholds.
5. A bought parent stops expansion beneath that demand. Evaluated child work was never committed,
   so it is not waste and needs no rollback. Shared children remain where another selected parent
   or direct stockpile demand still requires them.
6. Aggregate surviving requirements, resolve shared market/blueprint capacity, then run the normal
   allocator, copying/invention derivation, schedules, reprocessing, buying and hauling afresh.
7. Recompute material and job totals from the final selected route. Record both baseline and final
   results, their comparable costs and the reasons for each switch.

Do not implement this as deleting completed React/Manufacture rows and inserting Buy rows. That
would leave invalid upstream demand, purchases, reservations, copying and hauling in the ledgers.
The selected action must control whether production demand is expanded before job creation.

### Practical Algorithm, Not Global Optimization

Use bottom-up candidate costing and a top-down branch cut with deterministic ordering. Aggregate
shared demand and perform one focused reconciliation of active branches after the first cut. If
quantity changes materially invalidate a quote or threshold, recalculate the affected branch.

Prefer completion and stable recommendations over searching combinations. Put a small explicit
limit on reconciliation work; retain a feasible build-first route and diagnostic if the limit is
reached. Never relax quantity, inventory, contract-capacity or blueprint-access invariants to meet
that time limit. Economic estimates may be approximate; physical feasibility may not.

Switch from build when:

$$
C_{build} - C_{buy} \geq \max(S_{minimum}, p \times C_{build})
$$

Both costs must cover the same quantity and comparable operating scope. Apply the formula to the
selected child-route build cost; retain the pure build-first cost for explanation and baseline
savings. Require positive savings so zero thresholds do not cause arbitrary tie switches. Prefer
build on ties. Keep user thresholds distinct from numerical tolerance.

Initially use canonical root/demand ordering where shared capacities create competing opportunities.
Record this approximation rather than claiming the plan is globally optimal.

## BPO Capital Expense and Break-Even Runs

Display a separate capital-expense list and total for newly needed BPOs and reusable formulas.
Exclude BPO purchase price from recurring operating build/buy comparisons. Owned BPOs have no new
capital expenditure. Missing BPO price makes capital/break-even reporting incomplete, not zero.

For a BPO with `U` output units per manufacturing run:

$$
P_{run} = U \times P_{output,sell} - C_{materials,run} - C_{jobs,run} - C_{BPC,run}
$$

$$
N_{break-even} = \left\lceil \frac{C_{BPO}}{P_{run}} \right\rceil
$$

Use actual SDE output-per-run, not the assumption that one run makes one item. `C_jobs,run` includes
all production/reaction/copy/invention fees needed by the selected route, allocated consistently
without double-counting shared work. `C_BPC,run` includes only externally purchased BPC acquisition;
copying/invention fees are already in `C_jobs,run`, and their consumable inputs belong in material
costs. Direct manufacture from this BPO normally has no external BPC acquisition cost.

Use current output Sell valuation for revenue regardless of the user's input valuation preference.
For planned output volumes, use quantity-aware sell depth when available and label the resulting
per-unit revenue proxy. If required revenue/operating data is missing or profit is nonpositive,
report break-even as unknown or not achievable, not a negative/infinite numeric run count.

This is a current-price operating estimate, not a profit guarantee. Disclose excluded sales tax,
broker fees, logistics and future price movements until those are explicitly modeled. Also show
break-even output quantity `N_break-even * U`; optionally show calendar time when scheduling exists.

## Visualisation and Decision Reporting

Add a Decisions view with an expandable dependency tree and references for shared graph nodes.
Use existing shadcn components and project wrappers, not a new primitive library or CSS modules.

Each visible decision should show:

- Type, quantity, requested destination, production facility and stable decision ID.
- Selected action: use owned, build, buy opportunity, buy only or blocked.
- Buy, immediate-input build, recursive baseline build and selected mixed-route values.
- Economic operating cost, additional cash budget, savings amount and saving percentage.
- Requested/effective price mode, Sell depth, daily volume, eligibility and fallback reason.
- Percentage/ISK thresholds, user override, blueprint acquisition source and data freshness.
- Upstream branches suppressed by a purchase, with shared branches retained elsewhere distinguished.

The detail view explains the decision from recorded inputs; no UI cost arithmetic or independent
branch decisions. Allow a user override to rerun the plan automatically. Flag unavailable blueprints
and products forced to build by market eligibility visibly, with matching warnings.

### Savings Without Double-Counting

Global savings are the build-first baseline's complete comparable economic operating cost minus
the selected plan's complete economic operating cost. Compute cash-budget change independently.

Do not sum all nested local savings to obtain global savings. Keep the local counterfactual delta
for each decision, and separately attribute realized savings to selected, non-overlapping purchase
cuts. Suppressed descendant opportunities contribute no realized savings. Shared baseline costs
must be allocated consistently or displayed as a separate reconciliation amount, never silently
counted twice. Forced buy-only cases with unavailable build costs have no numeric savings estimate.

## Feedback in Existing Reports

- **Buy:** show finished/intermediate purchases introduced by opportunities, selected pricing mode,
  quantity and decision reason; flag Buy-only because of blueprint unavailability.
- **React / Manufacture:** show only surviving work. Link jobs to their decisions and rejected Buy
  alternative; summarize removed baseline work in Decisions rather than leaving phantom job rows.
- **Copy / Invent:** retain only blueprint-copy work needed by surviving build branches.
- **Plan:** identify market-supplied intermediates and retain complete demand/supply provenance.
- **Haul:** derive routes from the revised supplies and destinations; never haul hypothetical work.
- **Costs:** selected operating costs, additional cash, capital expenditure, baseline comparison and
  BPO break-even estimates. Preserve the existing job details button and run/work counts.
- **Warnings:** missing/insufficient market liquidity, missing/stale history, Split fallbacks,
  unknown blueprint quotes, explicit unavailable BPCs, infeasible build/buy restrictions and
  unresolved neither-buy-nor-build requirements. Deduplicate by type/location/decision reason.

## Contracts and Integration Points

Current anchors to read before editing:

- `src/lib/planning/simulator/dependencyGraph.ts`: bounded static recipe discovery.
- `src/lib/planning/simulator/industrySimulation.ts`: production demand, allocation-job creation,
  copying/invention and blueprint requirements. Gate expansion here using selected actions.
- `src/lib/planning/simulator/sourceLots.ts` and `allocator.ts`: shared eligible stock conservation.
- `src/lib/planning/simulator/buying.ts`: final purchase settlement, not the economic decision stage.
- `src/lib/planning/simulator/valuation.ts` and `jobCosts.ts`: EIV and aggregate job fee calculations.
- `src/lib/planning/simulator/valuationSnapshot.ts`: currently contains only quote extrema, not
  sell depth, daily volume, contract availability or build/buy policy. Extend/version deliberately.
- `src/lib/esi/valuation.ts`: compact order-book reduction and independent public refresh.
- `src/lib/esi/marketHistory.ts`: existing seven-day metrics, PLEX override and market-scope helpers.
- `src/lib/client/simulationValuation.ts`: current post-discovery financial refresh and final rerun.
- `src/lib/planning/simulator/simulate.ts`: authoritative simulation phase ordering.
- `src/lib/planning/simulator/schema.ts`, `types.ts`, `etag.ts`: validation, output and cache identity.
- `src/components/SimulationValuationReport.tsx` and `SimulationResults.tsx`: current report reuse.

Automatic choices require quotes before quantity expansion commits production. Extend the current
discovery/refresh workflow: discover the full candidate dependencies, refresh bounded financial
snapshots, evaluate choices, then simulate the selected graph. Refreshing only the existing final
lists can miss alternative-route inputs and blueprint quotes.

Introduce explicit versioned policy, market-liquidity, blueprint-acquisition, alternative-cost,
decision/provenance, capital-expense and savings DTOs. Represent unavailable, unknown and incomplete
states explicitly. Validate external inputs with Zod safeParse. Include all decision inputs in replay
and fingerprint contracts; bump calculation versions when semantics change.

Any new Firestore record shape requires an idempotent transactional one-way migration under
`scripts/`, invoked before the runtime uses the new shape. Do not add runtime legacy-schema fallbacks.

## Memory and Time Efficiency

- Reuse immutable SDE indexes. Never parse files or scan the whole type catalogue inside costing.
- Cache recipe EIV by blueprint/activity/snapshot and fee calculations by exact fee inputs.
- Cache economic candidates by type, quantity, facility, blueprint modifiers, pricing mode, policy
  and snapshot identity. A single type-only unit-cost cache is not enough for quantity-dependent quotes.
- Stream/reduce relevant order pages. Preserve compact price/depth ladders or quantity-tier summaries
  only as needed for requested quantities; never retain full regional books without justification.
- Fetch history once per region/type/expiry window with single-flight and bounded concurrency.
- Use bounded LRU/byte limits for market and contract caches. Preserve independent freshness/status.
- Deduplicate type/location demands before eligibility checks and request data in bounded batches.
- Keep all ESI/contract fetching server-side outside `/api/plan/simulate`; simulation/replay is offline.
- Invalidate and recost only affected graph branches after an override; recompute final allocation
  from fresh scenario state rather than mutating an already committed journal.
- Benchmark a warmed retained replay and cold refresh separately. Aim to preserve the typical
  sub-three-second deterministic simulation target; do not promise a timing without measurement.

## Implementation Sequence

1. Add/version policy, liquidity and decision contracts plus pure market eligibility tests.
2. Extend public financial refresh with quantity-aware Sell depth and regional daily volume.
3. Add blueprint acquisition contracts/manual quote support and external-contract lookup.
4. Add a pure cost evaluator producing the four alternatives without allocator mutations.
5. Add build-first opportunity selection, root-first pruning and shared-capacity reconciliation.
6. Run selected production through fresh allocator/settlement phases; retain baseline for reporting.
7. Add capital/break-even and non-double-counted savings projections.
8. Add Decisions view and feedback in existing reports using current components.
9. Run regression/performance checks and the required UI reviewer; fix valid findings before shipping.

## Acceptance Tests

- Every row of the pricing-mode decision table, including equality boundaries and missing prices.
- Sell depth spanning multiple price levels, insufficient total depth and shared-demand aggregation.
- Buy liquidity with enough/insufficient/missing/stale history; history scope disclosed as regional.
- Split midpoint and both one-sided fallbacks; no fallback for strict Sell or strict Buy selection.
- Eligible owned finished goods/inputs reduce cash and purchase quantity without becoming economically
  free in comparisons. Shared stock and contract supply are never allocated twice.
- Final products are eligible for opportunities, not only intermediates.
- Buying a parent removes only its exclusive child jobs, materials, copying/invention and hauls.
- A shared child or directly requested child remains after another parent's build branch is cut.
- Blueprint-owned, copying, invention, contract, manual quote, unknown and unavailable paths.
- Product unbuyable plus blueprint unavailable yields a clear blocked requirement, not a fake job.
- Hard restrictions, overrides, threshold boundaries, ties and deterministic ordering.
- Raw/input quote missing but recursively buildable; missing EIV is not replaced by a market price.
- Batch/output-per-run and material quantities stay correct even when economic decisions tolerate
  small rounding differences. No threshold decisions on rounded display values.
- Global savings match complete baseline/final scenarios; nested local deltas are not summed twice.
- BPO capital charged once; break-even for multiple output units, zero/negative profit and missing data.
- Identical snapshot/policy replay produces identical selected routes and recorded decision costs.
- Operation-count/performance tests protect memoization, bounded refreshes and scenario allocation.
- Run `npm run lint`, then `npm run format`, relevant tests, `npm run typecheck` and `npm run build`.

## Deferred Extensions

Quantity-executable multi-market purchasing, station-specific volume, user-valued slot time,
logistics/risk costs, procurement deadlines, probability confidence budgets, mixed-contract bundle
valuation, sale-fee-inclusive profit and global optimization are separate enhancements. Do not let
them delay the build-first opportunity feature, and do not imply they are already accounted for.
