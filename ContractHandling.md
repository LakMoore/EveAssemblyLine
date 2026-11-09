# Public Contract Handling

## Status and Scope

This document is the planning source of truth for discovering, persisting, indexing, and valuing public EVE item-exchange contracts for build/buy planning. It precedes the contract-acquisition work in `BuildBuyDecisionPlan.md`; update that plan when the contract DTO and pricing rules are ready to integrate.

The initial regions are:

| Hub   | Region    | Region ID |
| ----- | --------- | --------: |
| Jita  | The Forge |  10000002 |
| Amarr | Domain    |  10000043 |

Keep the configured region set data-driven. Adding more hubs or regions, including a future all-region mode, must not require changes to the scan algorithm.

The contract store contains currently open public `item_exchange` contracts and the included item details needed to search their contents. Public contract listing and item-detail calls are server-side. The deterministic `/api/plan/simulate` endpoint remains offline and consumes a validated, replayable contract snapshot supplied by a separate refresh stage.

## ESI Surface and Scale

The relevant public ESI endpoints are:

- `GET /contracts/public/{region_id}/?page={page}` returns paginated contract listing rows for a region. It does not accept a blueprint or item type filter.
- `GET /contracts/public/items/{contract_id}/` returns item rows for one contract ID. It is not a region-wide or item-type search endpoint.

There is no ESI reverse lookup from type ID to contract IDs. To build a complete region/type index, fetch every public listing page and obtain item details for new or changed `item_exchange` contracts. ESI public endpoints do not require a character token; never read or forward a browser token for these requests.

An observed The Forge sample on 2026-11-08 returned 1,000 listing rows on page 1, with `X-Pages: 35` and a 340,358-byte response. One sampled item-exchange contract returned one item row in 177 bytes. These are measurements from a single observation, not constants or guarantees; production code must use response headers and validate payloads.

The first regional population can require tens of thousands of detail requests. Process pages with bounded concurrency, respect ESI cache, rate-limit, retry, and error-limit headers, and persist resumable progress. Do not attempt to complete the scan inside a user-facing request.

## Refresh Lifecycle

The durable refresh interval is one hour per region, measured from the last **complete published** update. App startup checks whether a configured region is due and requests a durable refresh. The check and lease must be global in Firestore, not process-local: App Hosting can cold-start, stop, or overlap instances, and `minInstances` is zero.

A startup hook may check and enqueue work, but must not depend on a request handler remaining alive to finish a full crawl. Use a durable worker/task mechanism for the scan. Use a per-region lease with owner, expiry, and heartbeat/checkpoint data so overlapping startups do not start duplicate scans. An expired lease must be recoverable after a worker crash. The development and production environments are expected to share Firestore; development should prime the initial store before production's first run. If a region has no published generation, production still needs to recover by initiating the same full scan rather than treating an empty store as a completed result.

Refresh only advances `lastCompleteAt` after all listing pages and all required details for that pass have succeeded and the new generation is published. A failed, rate-limited, or partial scan keeps the previous complete generation active, reports the last attempt and error, and resumes or retries safely. Never represent a partial scan as proof that a contract or item type is unavailable.

For each region, record at least:

- active and staging generation IDs;
- last attempt, last complete publication, pass start, and pass completion times;
- lease owner, lease expiry, and heartbeat;
- listing page cursor, initial/current page count, and pages processed;
- listing rows seen, unique item-exchange contracts seen, detail requests completed/failed;
- ESI rate-limit/retry state and last sanitized error;
- source freshness boundary and scan status (`idle`, `running`, `complete`, `partial`, `failed`, `stale`).

ESI pagination is not a transactionally consistent snapshot. Contracts may be accepted, withdrawn, expire, or be listed while pages are being read. Deduplicate by contract ID, compare `X-Pages` across pages, detect count/cursor inconsistencies, and retry affected pages or the pass before publication. Record that a complete pass is a best-effort regional observation, not an atomic ESI snapshot. Only remove contracts absent from a complete, validated pass.

## Persistent Store and Indexes

Firestore is the durable source of truth across application restarts. The existing generic ESI cache may accelerate reads, but its process-local default and TTL-based endpoint entries are not the contract database.

Use versioned, region-scoped records. A practical shape is:

- A region metadata/active-generation record containing the publication pointer, refresh status, freshness, and scan metadata.
- One contract document per `(regionId, generationId, contractId)`, containing validated listing fields, expiry, total contract price, normalized included item rows, and source metadata.
- A compact, sharded known-contract manifest containing contract IDs and expiry (and generation as needed), so refresh can compare listing IDs without one Firestore read per contract document.
- A sharded `ContractByItemId` index for `(regionId, itemTypeId)`, containing references to relevant contract/package records and normalized quantities/attributes.
- Optionally, a sharded `LowestContractPriceByItemAndRegion` index sorted by normalized unit price, retaining the exact total price, divisor, contract ID, expiry, and package capacity rather than only a lossy price.

Firestore documents have a size limit; do not put a whole region's IDs, contracts, or type index in one document. Use bounded chunks with explicit format versions. Keep documents well below the limit and keep each write batch within Firestore limits. Use existing cache/Firestore abstractions where appropriate, but do not perform a Firestore document lookup for every listing ID simply to determine whether it is known. A manifest read or indexed region/generation query is preferable. Build both in-memory lookup maps and persisted index shards from validated data.

Indexes are generation-scoped. Build the new contracts and indexes in staging while readers continue to use the old active generation. After the whole pass and all index shards validate, atomically switch the small active-generation pointer. From the reader's perspective, absent, expired, or withdrawn contracts disappear at publication. Delete old-generation contracts, manifests, and indexes after the pointer switch, in bounded cleanup batches; cleanup failure must not make the active generation incomplete. This is safer than deleting the old generation before the replacement is committed.

Minimize Firestore operations by writing only new/changed contract documents, batching writes, chunking manifests/indexes, and reusing immutable contract details when a known contract remains unchanged. Listing metadata still needs reconciliation each pass. Contract details should be fetched again when a contract is new, its relevant listing data changes, its prior detail is malformed/missing, or the stored data version is obsolete. Do not silently drop malformed records; retain/report them and prevent publication if they make the generation incomplete.

Any new Firestore record shape requires an idempotent one-way migration under `scripts/`, included in the build/deployment process before runtime uses the new shape. No runtime legacy fallback reads.

## Contract Price and Package Semantics

An item-exchange contract is accepted as one package at its full asking price. A package may contain multiple item types. For a lookup targeting one item type, attribute the **entire contract price** to that target type and treat all other included types as freebies for that candidate valuation. This intentionally allows detection of apparently mispriced bundles. Do not divide price across all types or infer market values for the extras.

For target type `T` in contract `C`, calculate a target-unit divisor from the included rows of that type:

- Ordinary stackable item: `targetItemCount(T) = sum(quantity)` for included rows of type `T`.
- Blueprint copy: `targetRunCount(T) = sum(quantity * runsPerCopy)` across included BPC rows of type `T`. Preserve each copy's runs, ME, and TE; the run-count divisor is for per-run price comparison, not a replacement for copy feasibility.
- Blueprint original: count BPO copies, not runs; `runs = -1` means unlimited blueprint capability, not a negative or infinite price divisor.
- Singleton/item-ID records: preserve the item ID and actual item count semantics from the validated ESI payload. Do not treat item IDs as type IDs.

Then `targetUnitPrice = contractTotalPrice / targetUnitCount`. Keep full precision in the index and snapshot; round only for display. If the target divisor is absent or invalid, the candidate is not priceable. The exact normalization of ESI singleton quantities and any blueprint rows with differing ME/TE/runs must be validated against real response fixtures before implementation.

For a single-type contract, this assigns the full price to that type. For a mixed contract, the whole price is attributed independently when considering each target type, with the other items treated as freebies. This is a candidate valuation, not permission to accept the package multiple times. A contract has one global capacity and may be selected at most once in a plan. If the plan selects it for one target type, charge the full package price once; its additional included items may contribute physical surplus at zero additional cash cost, but must not also select/charge the same contract as another candidate. Do not claim speculative resale value for freebies.

Keep the exact package contents and price alongside each per-target quote. A low per-run quote can still require paying for the entire package, so decisions must compare equivalent physical requirements and include the actual whole-contract cash outlay. Candidate sorting by normalized unit price is an index optimization only, not a guarantee that a package is affordable or the globally cheapest feasible combination.

For every package, validate contract type/state/expiry, included-vs-not-included items, target type IDs, item counts, BPC/BPO identity, BPC runs, ME/TE, and total price. Initially only current, priced `item_exchange` contracts with fully understood target rows are eligible. Mixed packages are eligible under the pricing rule above; unknown or malformed rows remain non-allocatable and visible as diagnostics.

## Refresh and Publication Algorithm

For each due region:

1. Acquire the global region lease and load the active generation plus sharded known-contract manifest.
2. Fetch every page of the public regional listing. Validate the response, `X-Pages`, dates, IDs, contract type, and price; collect all currently open `item_exchange` listing rows and deduplicate by contract ID.
3. Compare listing IDs/metadata against the known manifest and active contract records. Fetch item details for new contracts and records whose stored details need revalidation. Bound concurrency and persist progress checkpoints.
4. Validate and normalize all item rows. Build `ContractByItemId`; build `LowestContractPriceByItemAndRegion` if enabled. A single mixed contract can appear in several item-type candidate lists, but references share the same contract ID/capacity.
5. Write staged contract documents, manifest shards, and index shards in bounded batches. Validate counts, references, uniqueness, expiry, and generation consistency.
6. If any required page/detail/index write fails, do not publish. Retain the active generation and mark the attempt partial/failed.
7. Atomically publish the new generation pointer and `lastCompleteAt`.
8. Remove expired and no-longer-listed contracts from the active logical view at publication, then clean old-generation Firestore documents/index shards asynchronously in bounded batches.
9. Release the lease and expose status to server-side consumers; never expose raw contract listings/items to the browser.

A separate lookup can read the active item index and return a compact, validated quote snapshot to the planning refresh stage. It should include generation, region, fetched/expiry times, scan completeness, whole package price, target divisor/unit price, copy count/runs/ME/TE, and contract ID/capacity. `/api/plan/simulate` accepts this snapshot as input and makes no ESI or Firestore calls.

## Initial Bootstrap and Operations

Development and production currently share Firestore. Run the initial full population during development so the first production startup normally finds a primed store. There is no separate production-only backfill workflow. Still make the ordinary due-refresh path capable of initializing an empty region store, so a missing/deleted/corrupt store is recoverable and never mistaken for a valid empty market.

Do not make application readiness depend on tens of thousands of ESI detail calls. Startup should remain responsive; a due check acquires/enqueues durable work, while readers use the last complete generation (or report that no complete generation exists). Provide an operator-visible status and a safe way to trigger/retry a region refresh during development without exposing arbitrary ESI proxying to clients.

Treat contract data as public market data, not user-owned character state. Do not store or expose character access tokens. Keep raw ESI payloads only as long as needed for validation/debugging; persist the normalized fields required to rebuild the indexes and explain quotes.

## Acceptance Tests

- Complete pagination across multiple pages and correct use of `X-Pages`; changed page counts or listing churn prevent unsafe deletion/publication.
- New contract detail fetched once; known unchanged contract reuses validated item details; changed/missing/malformed details trigger refresh or a failed generation.
- Region lease prevents duplicate workers; lease expiry and checkpoints recover after process termination; concurrent starts publish at most one generation.
- No active pointer switch on a listing/detail/Firestore/index failure; last complete generation remains readable.
- Old contracts that expired or disappeared are removed from every logical index only after a complete pass; cleanup is idempotent and can resume.
- Firestore manifest/index sharding stays within document and batch limits and avoids one lookup read per contract ID.
- `ContractByItemId` returns every contract candidate containing that type, including mixed packages.
- Lowest-price index uses the target divisor while preserving full package price and capacity.
- Ordinary stacks, singleton/item-ID rows, BPC quantity and runs, multiple BPC attribute groups, BPO unlimited runs, and invalid/zero divisors are covered.
- Mixed-package price is fully attributed to the selected target type; freebies do not create resale credit or duplicate charges.
- The same contract indexed under multiple target types cannot satisfy independent selected demands twice; whole package price is charged once.
- Expired contracts and stale index/source data are distinguishable from a complete scan with no matching contract.
- Rate limits, retries, partial failures, stale last-good data, and operator-triggered retry are observable.
- Simulation replay uses only its supplied snapshot and performs no ESI or Firestore access.

## Relationship to BuildBuyDecisionPlan.md

This document supersedes the earlier statement in `BuildBuyDecisionPlan.md` that mixed bundles must be rejected or manually allocated. Mixed packages are candidates under the whole-price-to-target-type rule here, subject to one-time package capacity and full-price accounting. Keep the two documents synchronized when adding blueprint-acquisition DTOs and simulation integration.
