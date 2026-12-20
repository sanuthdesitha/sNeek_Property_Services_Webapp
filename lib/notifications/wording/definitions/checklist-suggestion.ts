/** Wording for property.checklist_suggestion: a cleaner's checklist suggestion (2026-12-20). */
import { editable, inbox, line } from "./build";

export const CHECKLIST_SUGGESTION_WORDING = editable("property.checklist_suggestion", [
  inbox(
    "suggested",
    "Suggested (to the office)",
    "Checklist suggestion for {{propertyName}}",
    "{{cleanerName}} suggests {{suggestion}} at {{propertyName}} (job {{jobNumber}}).{{cleanerNoteSentence}} Use or dismiss it in The property › Forms › Checklist; nothing changes until you do.",
    { required: ["suggestion"], note: "Inbox only, to the office (ADMIN, and OPS_MANAGER with the Jobs pack). Never email, SMS or push." },
  ),
  line("cleaner-note", "Cleaner note sentence", "INBOX", " Note: \"{{note}}\".", "Added when the cleaner wrote a note."),
]);
