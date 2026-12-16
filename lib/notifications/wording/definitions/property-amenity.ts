/** Wording for property.amenity_suggestion: "Property details wrong?" from a cleaner (2026-12-16). */
import { editable, inbox, line } from "./build";

export const PROPERTY_AMENITY_WORDING = editable("property.amenity_suggestion", [
  inbox(
    "suggested",
    "Suggested (to the office)",
    "Property details: {{amenityLabel}} at {{propertyName}}",
    "{{cleanerName}} says {{amenityLabel}} at {{propertyName}} should be {{suggestedAnswer}} (job {{jobNumber}}).{{cleanerNoteSentence}} Accept or decline it in The property › What's here; nothing changes until you do.",
    { required: ["amenityLabel"], note: "Inbox only, to the office (ADMIN, and OPS_MANAGER with the Jobs pack). Never email, SMS or push." },
  ),
  line("cleaner-note", "Cleaner note sentence", "INBOX", " Note: \"{{note}}\".", "Added when the cleaner wrote a note."),
]);
