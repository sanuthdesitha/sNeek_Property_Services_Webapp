"use client";

/**
 * Rooms and beds › "Sofa bed made up for guests" (2026-12-16): the one bed
 * line from What's here, shown only where the property has a sofa bed. The
 * forms ask to make it up only when this is Yes; it is never assumed.
 */
import { useState } from "react";
import { toast } from "@/hooks/use-toast";
import { EAlert, ECard } from "@/components/v2/ui/primitives";
import { saveAmenityAnswers, type AmenitiesRemote } from "./use-amenities";
import { YesNo } from "@/components/v2/ui/yes-no";

const KEY = "sofaBedMadeUp";

export function SofaBedCard({ propertyId, remote, sofaBedCount }: { propertyId: string; remote: AmenitiesRemote; sofaBedCount: number }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (sofaBedCount <= 0) return null;

  const answer = remote.data?.answers.find((row) => row.key === KEY)?.answer ?? null;

  async function choose(value: boolean) {
    if (value === answer) return;
    setSaving(true);
    setError(null);
    const result = await saveAmenityAnswers(propertyId, { [KEY]: value });
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    remote.replace(result.overview);
    toast({ title: value ? "Cleaners will make up the sofa bed" : "Cleaners leave the sofa bed folded" });
  }

  return (
    <ECard className="flex min-w-0 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[0.9375rem] font-[600]">Sofa bed made up for guests</h2>
          <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
            {answer === null
              ? "Not answered: the form does not ask cleaners to make it up."
              : answer
                ? "Yes: the form asks cleaners to make it up and photograph it."
                : "No: cleaners leave it folded. Spare pillows and blanket are still checked."}
          </p>
        </div>
        {remote.data ? (
          <YesNo label="Sofa bed made up for guests" value={answer} disabled={saving} onChange={choose} />
        ) : (
          <span role="status" className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">{remote.error ?? "Loading…"}</span>
        )}
      </div>
      {error ? <EAlert tone="danger" title="Not saved">{error}</EAlert> : null}
    </ECard>
  );
}
