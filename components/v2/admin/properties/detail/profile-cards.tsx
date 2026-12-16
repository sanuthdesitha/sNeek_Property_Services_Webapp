"use client";

/**
 * The property's "Details", "Rooms and beds" and "Cleaning standard and pay"
 * cards: the old Profile form split into sections with their own Edit. Each
 * sends only its own keys (same PATCH, same field rules as before). Rooms
 * and beds also holds the sofa bed answer from What's here (2026-12-16).
 */
import { EField, EInput } from "@/components/v2/admin/estate-kit";
import { EAddressInput } from "@/components/v2/admin/onboarding/address-input";
import { EPill } from "@/components/v2/ui/pill";
import { formatCurrency } from "@/lib/utils";
import { PropertyCoverImage } from "../property-cover-image";
import { KeyValues, Muted, SectionCard } from "./section-card";
import { optionalNumber, type PropertyRecord } from "./property-record";
import type { SaveResult } from "./use-property-record";

type Save = (patch: Record<string, unknown>) => Promise<SaveResult>;

type DetailsDraft = {
  name: string; address: string; suburb: string; state: string; postcode: string;
  latitude: number | null; longitude: number | null; placeId: string | null; imageUrl: string;
};

type RoomsDraft = { bedrooms: string; bathrooms: string; sofaBedCount: string; checkin: string; checkout: string };

/** A whole number of rooms, or null when the box is empty or not a whole number. */
export function roomCount(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

export function DetailsCard({ property, save }: { property: PropertyRecord; save: Save }) {
  const hasPin = property.latitude !== null && property.latitude !== undefined && property.longitude !== null && property.longitude !== undefined;
  return (
    <SectionCard<DetailsDraft>
      title="Details"
      className="flex-1"
      view={
        <div className="flex flex-wrap items-start gap-3">
          {property.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={property.imageUrl} alt="Cover photo" className="h-[72px] w-[96px] rounded-[6px] border border-[hsl(var(--e-border))] object-cover" />
          ) : (
            <span aria-label="No cover photo" className="h-[72px] w-[96px] rounded-[6px] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface-sunken))]" />
          )}
          <div className="min-w-0 flex-1">
            <KeyValues
              rows={[
                ["Name", property.name],
                ["Address", <>{[property.address, property.suburb, property.state, property.postcode].filter(Boolean).join(", ")} {hasPin ? <EPill tone="ok">Map pin set</EPill> : <EPill tone="warn">No map pin</EPill>}</>],
              ]}
            />
          </div>
        </div>
      }
      initialDraft={() => ({
        name: property.name ?? "", address: property.address ?? "", suburb: property.suburb ?? "", state: property.state ?? "NSW", postcode: property.postcode ?? "",
        latitude: property.latitude ?? null, longitude: property.longitude ?? null, placeId: property.placeId ?? null,
        imageUrl: property.imageUrl ?? "",
      })}
      form={(draft, setDraft) => (
        <>
          <div className="grid gap-3 md:grid-cols-2">
            <EField label="Property name"><EInput value={draft.name} onChange={(e) => setDraft({ name: e.target.value })} /></EField>
            <EField label="Suburb"><EInput value={draft.suburb} onChange={(e) => setDraft({ suburb: e.target.value })} /></EField>
          </div>
          <EField label="Address">
            <EAddressInput
              value={draft.address}
              placeholder="Start typing an address…"
              onChange={(text) => setDraft({ address: text })}
              onSelect={(r) => setDraft({ address: r.formattedAddress, suburb: r.suburb ?? draft.suburb, state: r.state ?? draft.state, postcode: r.postcode ?? draft.postcode, latitude: r.lat, longitude: r.lng, placeId: r.placeId })}
            />
          </EField>
          <div className="grid gap-3 sm:grid-cols-2">
            <EField label="State"><EInput maxLength={3} value={draft.state} onChange={(e) => setDraft({ state: e.target.value.toUpperCase() })} /></EField>
            <EField label="Postcode"><EInput inputMode="numeric" maxLength={4} value={draft.postcode} onChange={(e) => setDraft({ postcode: e.target.value })} /></EField>
          </div>
          <EField label="Cover photo"><PropertyCoverImage value={draft.imageUrl} onChange={(url) => setDraft({ imageUrl: url })} /></EField>
        </>
      )}
      onSave={(draft) =>
        save({
          name: draft.name,
          address: draft.address,
          suburb: draft.suburb,
          state: draft.state || "NSW",
          postcode: draft.postcode || undefined,
          latitude: draft.latitude ?? undefined,
          longitude: draft.longitude ?? undefined,
          placeId: draft.placeId ?? undefined,
          imageUrl: draft.imageUrl.trim() || null,
        })
      }
    />
  );
}

/**
 * Rooms and beds: the counts the form repeats sections by, and the guest
 * times. A box left empty or not a whole number is refused, never saved as 0.
 */
export function RoomsCard({ property, save }: { property: PropertyRecord; save: Save }) {
  return (
    <SectionCard<RoomsDraft>
      title="Rooms and beds"
      view={
        <KeyValues
          rows={[
            ["Bedrooms", <>{property.bedrooms} <Muted>Bedroom section × {property.bedrooms}</Muted></>],
            ["Bathrooms", <>{property.bathrooms} <Muted>Bathroom section × {property.bathrooms}</Muted></>],
            ["Sofa beds", property.sofaBedCount > 0 ? <>{property.sofaBedCount} <Muted>spare pillows and blanket are asked</Muted></> : <>0 <Muted>no sofa bed questions</Muted></>],
            ["Check-in", property.defaultCheckinTime ?? <Muted>Not set</Muted>],
            ["Checkout", property.defaultCheckoutTime ?? <Muted>Not set</Muted>],
          ]}
        />
      }
      initialDraft={() => ({
        bedrooms: String(property.bedrooms ?? ""), bathrooms: String(property.bathrooms ?? ""), sofaBedCount: String(property.sofaBedCount ?? ""),
        checkin: property.defaultCheckinTime ?? "", checkout: property.defaultCheckoutTime ?? "",
      })}
      form={(draft, setDraft) => (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <EField label="Bedrooms"><EInput type="number" min="0" step="1" inputMode="numeric" value={draft.bedrooms} onChange={(e) => setDraft({ bedrooms: e.target.value })} /></EField>
            <EField label="Bathrooms"><EInput type="number" min="0" step="1" inputMode="numeric" value={draft.bathrooms} onChange={(e) => setDraft({ bathrooms: e.target.value })} /></EField>
            <EField label="Sofa beds"><EInput type="number" min="0" step="1" inputMode="numeric" value={draft.sofaBedCount} onChange={(e) => setDraft({ sofaBedCount: e.target.value })} /></EField>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <EField label="Check-in time"><EInput type="time" value={draft.checkin} onChange={(e) => setDraft({ checkin: e.target.value })} /></EField>
            <EField label="Checkout time"><EInput type="time" value={draft.checkout} onChange={(e) => setDraft({ checkout: e.target.value })} /></EField>
          </div>
        </>
      )}
      onSave={async (draft) => {
        const bedrooms = roomCount(draft.bedrooms);
        const bathrooms = roomCount(draft.bathrooms);
        const sofaBedCount = roomCount(draft.sofaBedCount);
        if (bedrooms === null || bathrooms === null || sofaBedCount === null) {
          return { ok: false, error: "Enter whole numbers for bedrooms, bathrooms and sofa beds (0 for none)." };
        }
        return save({
          bedrooms,
          bathrooms,
          sofaBedCount,
          ...(draft.checkin ? { defaultCheckinTime: draft.checkin } : {}),
          ...(draft.checkout ? { defaultCheckoutTime: draft.checkout } : {}),
        });
      }}
    />
  );
}

type StandardDraft = { assignedCleaningHours: string; cleaningDurationMinutes: string; cleanerServiceRate: string; linenBufferSets: string };

const asText = (value: number | null | undefined) => (typeof value === "number" ? String(value) : "");

export function CleaningStandardCard({ property, save }: { property: PropertyRecord; save: Save }) {
  return (
    <SectionCard<StandardDraft>
      title="Cleaning standard and pay"
      className="flex-1"
      view={
        <KeyValues
          rows={[
            ["Assigned hours", typeof property.assignedCleaningHours === "number" ? <>{property.assignedCleaningHours} h <Muted>prefills new jobs</Muted></> : <Muted>Not set</Muted>],
            ["QA baseline", typeof property.cleaningDurationMinutes === "number" ? `${property.cleaningDurationMinutes} min` : <Muted>Not set</Muted>],
            ["Cleaner rate", typeof property.cleanerServiceRate === "number" ? <>{formatCurrency(property.cleanerServiceRate)} per clean <Muted>overrides hourly</Muted></> : <Muted>Not set (hourly)</Muted>],
            ["Linen buffer", `${property.linenBufferSets ?? 0} sets`],
          ]}
        />
      }
      initialDraft={() => ({
        assignedCleaningHours: asText(property.assignedCleaningHours),
        cleaningDurationMinutes: asText(property.cleaningDurationMinutes),
        cleanerServiceRate: asText(property.cleanerServiceRate),
        linenBufferSets: String(property.linenBufferSets ?? 0),
      })}
      form={(draft, setDraft) => (
        <div className="grid gap-3 md:grid-cols-2">
          <EField label="Assigned cleaning hours" hint="Decimal hours (e.g. 2.75) — new jobs prefill their estimated hours from this">
            <EInput type="number" min="0" step="0.25" placeholder="e.g. 2.75" value={draft.assignedCleaningHours} onChange={(e) => setDraft({ assignedCleaningHours: e.target.value })} />
          </EField>
          <EField label="Clean duration (min)" hint="QA duration baseline (minutes) — optional">
            <EInput type="number" min="0" placeholder="e.g. 120" value={draft.cleaningDurationMinutes} onChange={(e) => setDraft({ cleaningDurationMinutes: e.target.value })} />
          </EField>
          <EField label="Cleaner service rate ($)" hint="Per-clean cleaner rate — overrides hourly maths">
            <EInput type="number" min="0" step="0.01" value={draft.cleanerServiceRate} onChange={(e) => setDraft({ cleanerServiceRate: e.target.value })} />
          </EField>
          <EField label="Linen buffer sets">
            <EInput type="number" min="0" value={draft.linenBufferSets} onChange={(e) => setDraft({ linenBufferSets: e.target.value })} />
          </EField>
        </div>
      )}
      onSave={(draft) =>
        save({
          assignedCleaningHours: optionalNumber(draft.assignedCleaningHours),
          cleaningDurationMinutes: optionalNumber(draft.cleaningDurationMinutes),
          cleanerServiceRate: optionalNumber(draft.cleanerServiceRate),
          linenBufferSets: Number(draft.linenBufferSets || 0),
        })
      }
    />
  );
}
