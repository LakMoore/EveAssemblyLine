"use client";

import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { marketHubs, type MarketHubId } from "@/lib/reference/marketHubs";

/** Financial assumptions for the next simulator run; no account or clone state is inferred. */
export default function PlannerValuationSettings({
  marketId,
  cloneState,
  disabled,
  onMarketChange,
  onCloneChange,
}: {
  marketId: MarketHubId;
  cloneState: "omega" | "alpha" | "unknown";
  disabled: boolean;
  onMarketChange: (value: MarketHubId) => void;
  onCloneChange: (value: "omega" | "alpha" | "unknown") => void;
}) {
  return (
    <FieldGroup className="grid gap-4 sm:grid-cols-2">
      <Field>
        <FieldLabel htmlFor="valuation-market">Price market</FieldLabel>
        <Select
          value={marketId}
          disabled={disabled}
          onValueChange={(value) => {
            const hub = marketHubs.find((entry) => entry.id === value);
            if (hub) onMarketChange(hub.id);
          }}
        >
          <SelectTrigger id="valuation-market" className="w-full">
            <SelectValue>{marketHubs.find((hub) => hub.id === marketId)?.name}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {marketHubs.map((hub) => (
                <SelectItem key={hub.id} value={hub.id}>
                  {hub.name}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      <Field>
        <FieldLabel htmlFor="valuation-clone">Clone tax assumption</FieldLabel>
        <Select
          value={cloneState}
          disabled={disabled}
          onValueChange={(value) => {
            if (value === "omega" || value === "alpha" || value === "unknown") onCloneChange(value);
          }}
        >
          <SelectTrigger id="valuation-clone" className="w-full">
            <SelectValue>
              {cloneState === "omega" ? "Omega" : cloneState === "alpha" ? "Alpha" : "Unknown"}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="omega">Omega</SelectItem>
              <SelectItem value="alpha">Alpha</SelectItem>
              <SelectItem value="unknown">Unknown</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
    </FieldGroup>
  );
}
