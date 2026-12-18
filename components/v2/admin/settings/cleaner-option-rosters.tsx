"use client";

// Two per-cleaner options that used to be editable only in the classic
// settings page (Core settings): "Select all" on checklists and clocking out
// before the job form is finished. Same settings keys as before.

import { CheckSquare, Clock } from "lucide-react";
import { CleanerRosterSection } from "./cleaner-roster-section";

export function SelectAllRosterSection({ initial, readOnly }: { initial: string[]; readOnly: boolean }) {
  return (
    <CleanerRosterSection
      settingKey="selectAllAllowedCleanerIds"
      initial={initial}
      readOnly={readOnly}
      icon={<CheckSquare className="h-3.5 w-3.5" />}
      title="Select all on checklists"
      description="These cleaners see a Select all button on checklist sections of the job form, which ticks every checkbox in that section at once. Other cleaners tick each item."
      saveLabel="Save select all list"
      savedMessage="Select all list saved"
    />
  );
}

export function ClockOutWithoutFormRosterSection({ initial, readOnly }: { initial: string[]; readOnly: boolean }) {
  return (
    <CleanerRosterSection
      settingKey="clockOutWithoutFormAllowedCleanerIds"
      initial={initial}
      readOnly={readOnly}
      icon={<Clock className="h-3.5 w-3.5" />}
      title="Clock out before finishing the form"
      description="These cleaners see Clock out (finish form later) at Wrap up. It stops their clock and leaves the job waiting for the form, which they submit afterwards. Other cleaners must submit the form to clock out."
      saveLabel="Save clock-out list"
      savedMessage="Clock-out list saved"
    />
  );
}
