/** Wording for job.qa_fix_reminder: the QA 48-hour clock (pilot "QA fix reminders", 2026-11-28). */
import { editable, inbox } from "./build";

const NOTE = "Inbox only (never email, SMS or a device push). Sent once per issue. The text must not name a live hour count: a retry must queue the same words.";

export const QA_FIX_REMINDER_WORDING = editable("job.qa_fix_reminder", [
  inbox(
    "reminder-cleaner",
    "36 hours: fix still open (to the cleaner)",
    "QA fix still open: {{propertyName}}",
    "The QA issue \"{{categoryLabel}}\" at {{propertyName}} ({{jobNumber}}) has been open for 36 hours. Fixes are due within 48 hours of the inspection. {{description}}",
    { required: ["propertyName", "categoryLabel"], note: NOTE },
  ),
  inbox(
    "reminder-office",
    "36 hours: fix still open (to the office)",
    "QA fix open 36 h: {{propertyName}}",
    "The QA issue \"{{categoryLabel}}\" at {{propertyName}} ({{jobNumber}}, {{cleanerName}}) has been open for 36 hours. It is overdue at 48 hours. The fix closes only when it is recorded in Quality.",
    { required: ["propertyName", "categoryLabel"], note: NOTE },
  ),
  inbox(
    "overdue-cleaner",
    "48 hours: fix overdue (to the cleaner)",
    "QA fix overdue: {{propertyName}}",
    "The QA issue \"{{categoryLabel}}\" at {{propertyName}} ({{jobNumber}}) is now more than 48 hours old and still open. The office has been told. {{description}}",
    { required: ["propertyName", "categoryLabel"], note: NOTE },
  ),
  inbox(
    "overdue-office",
    "48 hours: fix overdue (to the office)",
    "QA fix overdue (48 h): {{propertyName}}",
    "The QA issue \"{{categoryLabel}}\" at {{propertyName}} ({{jobNumber}}, {{cleanerName}}) is more than 48 hours old and still open.",
    { required: ["propertyName", "categoryLabel"], note: NOTE },
  ),
]);
