"use client";

/**
 * Route surface with two native modes: "Drive" (live en-route control + GPS
 * heartbeat, DrivingMode) and "Timeline" (the full ordered day with navigation
 * deep links, RouteTimeline). Both hit the same cleaner route/driving endpoints.
 */
import * as React from "react";
import { ListOrdered } from "lucide-react";
import { EChip } from "@/components/v2/cleaner/fields";
import { DrivingMode } from "@/components/v2/cleaner/driving-mode";
import {
  RouteTimeline,
  TRAVEL_MODE_META,
  type RouteStop,
  type TravelMode,
} from "@/components/v2/cleaner/route-timeline";

export function RouteDriving({
  preferredJobId,
  initialDate,
  initialStops,
  userId,
  preferredTransport = "DRIVING",
  autoStartJobId,
}: {
  preferredJobId?: string;
  /** Start driving to this job on arrival (the job's "Start driving" was pressed). */
  autoStartJobId?: string;
  initialDate: string;
  initialStops: RouteStop[];
  /** Cleaner id — namespaces the saved per-day stop order (localStorage). */
  userId?: string;
  /** The cleaner's transport mode — drives the "On the way" surface + seeds the
   *  timeline's mode selector. Defaults to driving. */
  preferredTransport?: TravelMode;
}) {
  const [mode, setMode] = React.useState<"drive" | "timeline">("drive");
  const ModeIcon = TRAVEL_MODE_META[preferredTransport].Icon;
  return (
    <div className="space-y-5">
      <div className="flex gap-2">
        <EChip active={mode === "drive"} onClick={() => setMode("drive")}>
          <span className="inline-flex items-center gap-1.5">
            <ModeIcon className="h-3.5 w-3.5" /> On the way
          </span>
        </EChip>
        <EChip active={mode === "timeline"} onClick={() => setMode("timeline")}>
          <span className="inline-flex items-center gap-1.5">
            <ListOrdered className="h-3.5 w-3.5" /> Timeline
          </span>
        </EChip>
      </div>
      {mode === "drive" ? (
        <DrivingMode preferredJobId={preferredJobId} autoStartJobId={autoStartJobId} initialStops={initialStops} userId={userId} mode={preferredTransport} />
      ) : (
        <RouteTimeline
          initialDate={initialDate}
          initialStops={initialStops}
          userId={userId}
          preferredTransport={preferredTransport}
        />
      )}
    </div>
  );
}
