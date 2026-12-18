"use client";

// "No photo taken" exemption roster — which cleaners may waive an upload
// requirement with a coded reason (unavoidable circumstances only). Lives in
// the Accountability tab beside the other cleaner-submission gates.

import { CameraOff } from "lucide-react";
import { CleanerRosterSection } from "./cleaner-roster-section";

export function NoPhotoSection({ initial, readOnly }: { initial: string[]; readOnly: boolean }) {
  return (
    <CleanerRosterSection
      settingKey="noPhotoExemptCleanerIds"
      initial={initial}
      readOnly={readOnly}
      icon={<CameraOff className="h-3.5 w-3.5" />}
      title='"No photo taken" exemption'
      description="Exempted cleaners get an 'I couldn't take a photo' option on photo fields. It requires a coded reason, is meant for unavoidable circumstances only, appears on the report, and automatically deducts QA points per missed field. Photos remain the expectation."
      saveLabel="Save exemptions"
      savedMessage="Exemption list saved"
    />
  );
}
