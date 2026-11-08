"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ListTree } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import TypeIdentity from "@/components/TypeIdentity/TypeIdentity";
import type { SimulationJobCostSummary, SimulationResultV2 } from "@/lib/planning/simulator/types";
import { marketHubs } from "@/lib/reference/marketHubs";

const iskFormatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const pageSize = 50;
const countFormatter = new Intl.NumberFormat("en-US");

/** Formats absent financial data distinctly from a genuine zero ISK charge. */
function isk(value: number | null | undefined): string {
  return value === undefined || value === null
    ? "Unavailable"
    : `${iskFormatter.format(value)} ISK`;
}

/** Formats a count with singular or plural work units. */
function countWithUnit(value: number, singular: string, plural = `${singular}s`): string {
  return `${countFormatter.format(value)} ${value === 1 ? singular : plural}`;
}

/** Keeps a stable visible discriminator without letting long simulator IDs widen table rows. */
function compactJobId(jobId: string): string {
  return jobId.length > 12 ? `${jobId.slice(0, 6)}...${jobId.slice(-6)}` : jobId;
}

/** One report row with its original simulator job identity and exact install breakdowns. */
interface FinancialJob {
  id: string;
  activity: string;
  locationId: number;
  typeId: number;
  name: string;
  workCount: string;
  cost?: SimulationJobCostSummary;
}

/** Projects existing job lists for reporting without re-grouping or re-calculating money. */
function financialJobs(result: SimulationResultV2): FinancialJob[] {
  return [
    ...[...result.lists.manufacturingJobs, ...result.lists.reactionJobs].map((job) => ({
      id: job.jobId,
      activity: job.activity,
      locationId: job.locationId,
      typeId: job.productTypeId,
      name: job.productName,
      workCount: countWithUnit(job.requiredRuns, "run"),
      cost: job.installCost,
    })),
    ...result.lists.inventionJobs.map((job) => ({
      id: job.jobId,
      activity: "invention",
      locationId: job.locationId,
      typeId: job.outputBlueprintTypeId,
      name: `Blueprint ${job.outputBlueprintTypeId}`,
      workCount: `${countWithUnit(job.attempts, "attempt")} (${countWithUnit(job.requiredOutputRuns, "output run")})`,
      cost: job.installCost,
    })),
    ...result.lists.reprocessingJobs.flatMap((group) =>
      group.jobs.map((job) => ({
        id: job.jobId,
        activity: "reprocessing",
        locationId: job.locationId,
        typeId: job.sourceTypeId,
        name: job.sourceTypeName,
        workCount: countWithUnit(job.portionCount, "portion"),
        cost: job.installCost,
      })),
    ),
  ];
}

/** Displays normalized financial totals, job charges and bounded item-price tables. */
export default function SimulationValuationReport({
  result,
  locationNamesById,
}: {
  result: SimulationResultV2;
  locationNamesById: ReadonlyMap<number, string>;
}) {
  const [selectedJob, setSelectedJob] = useState<FinancialJob | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [jobPage, setJobPage] = useState(0);
  const reportRef = useRef<HTMLDivElement>(null);
  const valuation = result.valuation;
  const [observedAt, setObservedAt] = useState(
    () => Date.parse(result.valuation?.snapshot.capturedAt ?? "") || 0,
  );
  useEffect(() => {
    const scrollRegions = reportRef.current?.querySelectorAll<HTMLDivElement>(
      '[data-slot="table-container"]',
    );
    scrollRegions?.forEach((scrollRegion, index) => {
      scrollRegion.tabIndex = 0;
      scrollRegion.setAttribute("role", "region");
      scrollRegion.setAttribute(
        "aria-label",
        index === 0 ? "Job installation cost table" : "Item price table",
      );
    });
    const updateObservedAt = () => {
      setObservedAt(Date.now());
    };
    const initialTimer = setTimeout(updateObservedAt, 0);
    const timer = setInterval(updateObservedAt, 15_000);
    return () => {
      clearTimeout(initialTimer);
      clearInterval(timer);
    };
  }, [valuation]);
  if (!valuation) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>Financial data unavailable</EmptyTitle>
          <EmptyDescription>
            {result.metadata.valuationError
              ?? "This saved simulation does not contain financial inputs. Simulate again to refresh cost details."}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const jobs = financialJobs(result);
  const names = new Map(jobs.map((job) => [job.typeId, job.name]));
  for (const bucket of result.lists.planItems) {
    for (const item of bucket.items) names.set(item.typeId, item.typeName);
  }
  const normalizedQuery = query.trim().toLowerCase();
  const prices = valuation.snapshot.quotes.filter((quote) =>
    `${names.get(quote.typeId) ?? ""} ${quote.typeId}`.toLowerCase().includes(normalizedQuery),
  );
  const lastPage = Math.max(0, Math.ceil(prices.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const lastJobPage = Math.max(0, Math.ceil(jobs.length / pageSize) - 1);
  const currentJobPage = Math.min(jobPage, lastJobPage);
  const source = valuation.snapshot;
  const costDetailsUnavailable =
    selectedJob !== null && (!selectedJob.cost || !Object.hasOwn(selectedJob.cost, "basisValue"));
  const hub = marketHubs.find((entry) => entry.regionId === source.market.regionId);
  const quoteIssues = source.quotes.filter(
    (quote) =>
      !Number.isFinite(Date.parse(quote.expiresAt))
      || Date.parse(quote.expiresAt) <= observedAt
      || quote.status === "error"
      || quote.status === "rate_limited"
      || quote.minSell === null
      || quote.maxBuy === null,
  ).length;
  const sourceStatus = (expiresAt: string, status: string) =>
    !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= observedAt
      ? "stale"
      : status;
  return (
    <div ref={reportRef} className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <h3>Installation estimate: {isk(valuation.totalInstallCost)}</h3>
        <Badge variant="secondary">{source.cloneState} assumption</Badge>
      </div>
      {result.metadata.valuationError && (
        <Alert variant="destructive">
          <AlertTitle>Financial Refresh Failed</AlertTitle>
          <AlertDescription>{result.metadata.valuationError}</AlertDescription>
        </Alert>
      )}
      {(valuation.incompleteJobCount > 0 || quoteIssues > 0) && (
        <Alert>
          <AlertTitle>Incomplete financial coverage</AlertTitle>
          <AlertDescription>
            {valuation.incompleteJobCount} jobs have missing cost inputs. {quoteIssues} item quotes
            are expired or unavailable.
          </AlertDescription>
        </Alert>
      )}
      <p className="text-sm text-muted-foreground">
        Prices: {hub?.name ?? source.market.regionId}
        {source.market.stationId ? " hub sells and covering buys" : " regional orders"}. Adjusted
        {sourceStatus(source.priceSource.expiresAt, source.priceSource.status)},{" "}
        {new Date(source.priceSource.fetchedAt).toLocaleString()}. System indices:{" "}
        {sourceStatus(source.indexSource.expiresAt, source.indexSource.status)},{" "}
        {new Date(source.indexSource.fetchedAt).toLocaleString()}.
      </p>
      <section className="min-w-0" aria-label="Installation costs by job">
        <h3>Job Installation Costs</h3>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Job</TableHead>
              <TableHead>Activity / Location</TableHead>
              <TableHead>Runs / work</TableHead>
              <TableHead>Cost when installed</TableHead>
              <TableHead>
                <span className="sr-only">Details</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {jobs.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5}>No installation costs for this plan.</TableCell>
              </TableRow>
            ) : (
              jobs
                .slice(currentJobPage * pageSize, (currentJobPage + 1) * pageSize)
                .map((job) => (
                  <TableRow key={job.id}>
                    <TableCell>
                      <TypeIdentity
                        typeId={job.typeId}
                        name={job.name}
                        subline={`Job ${compactJobId(job.id)}`}
                      />
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal">
                      {job.activity}
                      <br />
                      {locationNamesById.get(job.locationId) ?? job.locationId}
                    </TableCell>
                    <TableCell className="max-w-56 whitespace-normal">{job.workCount}</TableCell>
                    <TableCell>{isk(job.cost?.total)}</TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Cost details for ${job.name}, ${job.activity}, ${locationNamesById.get(job.locationId) ?? job.locationId}, job ${job.id}`}
                        title="Cost details"
                        onClick={() => {
                          setSelectedJob(job);
                        }}
                      >
                        <ListTree />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
            )}
          </TableBody>
        </Table>
        {lastJobPage > 0 && (
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              variant="outline"
              size="icon"
              aria-label="Previous jobs"
              disabled={currentJobPage === 0}
              onClick={() => {
                setJobPage(currentJobPage - 1);
              }}
            >
              <ChevronLeft />
            </Button>
            <span>
              {currentJobPage + 1} / {lastJobPage + 1}
            </span>
            <Button
              variant="outline"
              size="icon"
              aria-label="Next jobs"
              disabled={currentJobPage === lastJobPage}
              onClick={() => {
                setJobPage(currentJobPage + 1);
              }}
            >
              <ChevronRight />
            </Button>
          </div>
        )}
      </section>
      <section className="flex min-w-0 flex-col gap-3" aria-label="Plan item prices">
        <h3>Item Prices</h3>
        <Field className="max-w-sm">
          <FieldLabel htmlFor="valuation-price-search">Filter items</FieldLabel>
          <Input
            id="valuation-price-search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
          />
        </Field>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Item</TableHead>
              <TableHead>Min Sell</TableHead>
              <TableHead>Max Buy</TableHead>
              <TableHead>Adjusted</TableHead>
              <TableHead>Source / Expiry</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {prices.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5}>
                  {normalizedQuery
                    ? "No items match this filter."
                    : "No item prices are available for this plan."}
                </TableCell>
              </TableRow>
            ) : (
              prices
                .slice(currentPage * pageSize, (currentPage + 1) * pageSize)
                .map((quote) => (
                  <TableRow
                    key={quote.typeId}
                    data-stale={sourceStatus(quote.expiresAt, quote.status) === "stale"}
                  >
                    <TableCell>
                      <TypeIdentity
                        typeId={quote.typeId}
                        name={names.get(quote.typeId) ?? `Type ${quote.typeId}`}
                      />
                    </TableCell>
                    <TableCell>{isk(quote.minSell)}</TableCell>
                    <TableCell>{isk(quote.maxBuy)}</TableCell>
                    <TableCell>{isk(source.prices[String(quote.typeId)])}</TableCell>
                    <TableCell>
                      {quote.regionId === 19000001 ? "Global PLEX / " : ""}
                      {sourceStatus(quote.expiresAt, quote.status)}
                      <br />
                      {new Date(quote.expiresAt).toLocaleString()}
                    </TableCell>
                  </TableRow>
                ))
            )}
          </TableBody>
        </Table>
        {lastPage > 0 && (
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="outline"
              size="icon"
              aria-label="Previous prices"
              disabled={currentPage === 0}
              onClick={() => {
                setPage(currentPage - 1);
              }}
            >
              <ChevronLeft />
            </Button>
            <span>
              {currentPage + 1} / {lastPage + 1}
            </span>
            <Button
              variant="outline"
              size="icon"
              aria-label="Next prices"
              disabled={currentPage === lastPage}
              onClick={() => {
                setPage(currentPage + 1);
              }}
            >
              <ChevronRight />
            </Button>
          </div>
        )}
      </section>
      <Dialog
        open={selectedJob !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedJob(null);
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{selectedJob?.name} Cost Details</DialogTitle>
            <DialogDescription>
              {selectedJob?.activity} at{" "}
              {selectedJob
                ? (locationNamesById.get(selectedJob.locationId) ?? selectedJob.locationId)
                : ""}
              {selectedJob ? ` · Job ${selectedJob.id}` : ""}
            </DialogDescription>
          </DialogHeader>
          {selectedJob?.cost?.missing.length ? (
            <Alert>
              <AlertTitle>Incomplete estimate</AlertTitle>
              <AlertDescription>{selectedJob.cost.missing.join(", ")}</AlertDescription>
            </Alert>
          ) : null}
          <p>Cost when installed: {isk(selectedJob?.cost?.total)}</p>
          {costDetailsUnavailable ? (
            <Alert>
              <AlertTitle>Cost details unavailable</AlertTitle>
              <AlertDescription>
                This saved simulation predates the aggregate fee details. Simulate again to refresh
                them.
              </AlertDescription>
            </Alert>
          ) : (
            <dl className="grid grid-cols-2 gap-3 text-sm">
              {Object
                .entries({
                  "Estimated value basis": isk(selectedJob?.cost?.basisValue),
                  "System-index charge": isk(selectedJob?.cost?.systemCharge),
                  "Facility tax": isk(selectedJob?.cost?.facilityCharge),
                  "SCC surcharge": isk(selectedJob?.cost?.sccCharge),
                  "Alpha clone tax": isk(selectedJob?.cost?.alphaCharge),
                })
                .map(([label, value]) => (
                  <div key={label} className="contents">
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
            </dl>
          )}
        </DialogContent>
      </Dialog>
      <Alert>
        <AlertTitle>Estimate Assumptions</AlertTitle>
        <AlertDescription>
          <ul>
            {valuation.assumptions.map((assumption) => (
              <li key={assumption}>{assumption}</li>
            ))}
          </ul>
        </AlertDescription>
      </Alert>
    </div>
  );
}
