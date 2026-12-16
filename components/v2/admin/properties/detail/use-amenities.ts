"use client";

/**
 * Reads The property › What's here (GET /api/admin/properties/:id/amenities)
 * for the sections that use it: What's here, Rooms and beds, Forms and
 * checklist, Overview's Setup list and the section list's counts. A read is
 * aborted when the property changes or a newer read starts; a failed reload
 * keeps the last good answer on screen. A save's response replaces the data.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { AmenityOverview } from "@/lib/properties/amenities-server";

export type AmenitiesRemote = {
  data: AmenityOverview | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
  /** Put a fresher overview (from a save's response) on screen. */
  replace: (next: AmenityOverview) => void;
};

function isOverview(body: unknown): body is AmenityOverview {
  return Boolean(body) && Array.isArray((body as AmenityOverview).answers) && Array.isArray((body as AmenityOverview).forms);
}

export function useAmenities(propertyId: string): AmenitiesRemote {
  const [data, setData] = useState<AmenityOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const propertyRef = useRef(propertyId);

  useEffect(() => {
    // A different property never shows the previous one's answers.
    if (propertyRef.current !== propertyId) {
      propertyRef.current = propertyId;
      setData(null);
    }
    const controller = new AbortController();
    setLoading(true);
    fetch(`/api/admin/properties/${encodeURIComponent(propertyId)}/amenities`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as unknown;
        if (controller.signal.aborted) return;
        if (!response.ok || !isOverview(body)) {
          throw new Error((body as { error?: string } | null)?.error ?? `Could not load what's here (${response.status}).`);
        }
        setData(body);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : "Could not load what's here.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [propertyId, revision]);

  const reload = useCallback(() => setRevision((value) => value + 1), []);
  const replace = useCallback((next: AmenityOverview) => {
    setData(next);
    setError(null);
  }, []);
  return { data, loading, error, reload, replace };
}

/**
 * Lines not answered and suggestions waiting, for the section list and Setup.
 * The sofa bed line is left out only where the property has no sofa bed.
 */
export function amenityAttention(data: AmenityOverview | null) {
  if (!data) return { unanswered: null as number | null, waiting: null as number | null };
  return {
    unanswered: data.answers.filter((row) => row.answer === null && (row.key !== "sofaBedMadeUp" || data.sofaBedCount !== 0)).length,
    waiting: data.suggestions.filter((row) => row.status === "PENDING").length,
  };
}

/** PUT answers; returns the fresh overview or the reason it failed. */
export async function saveAmenityAnswers(propertyId: string, answers: Record<string, boolean>): Promise<{ ok: true; overview: AmenityOverview; changed: string[] } | { ok: false; error: string }> {
  try {
    const response = await fetch(`/api/admin/properties/${encodeURIComponent(propertyId)}/amenities`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers }),
    });
    const body = (await response.json().catch(() => null)) as { overview?: unknown; changed?: string[]; error?: string } | null;
    if (!response.ok || !isOverview(body?.overview)) return { ok: false, error: body?.error ?? `Could not save (${response.status}). Your answers are kept.` };
    return { ok: true, overview: body!.overview as AmenityOverview, changed: body?.changed ?? [] };
  } catch {
    return { ok: false, error: "Could not reach the server. Your answers are kept; try again." };
  }
}
