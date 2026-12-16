/**
 * The property page's sections (2026-12-16 redesign): seven headings, each
 * with its own sections, in place of the seven tabs. Plain module: the server
 * page reads it to open the requested section.
 *
 * Old `?tab=` ids keep working:
 *   profile   → overview     inventory → stock      checklist → forms
 *   jobs      → history      care      → memory     (access, stock, billing keep their ids)
 */
export type PropertyTab =
  | "overview"
  | "details" | "rooms" | "here" | "access"
  | "services" | "forms" | "standard" | "reminders" | "setup"
  | "coming" | "ical" | "recurring" | "history"
  | "stock" | "laundry"
  | "memory" | "devices" | "deep"
  | "billing" | "client"
  | "docs";

export type PropertySectionGroup = { label: string | null; sections: readonly PropertyTab[] };

export const PROPERTY_SECTION_GROUPS: readonly PropertySectionGroup[] = [
  { label: null, sections: ["overview"] },
  { label: "The property", sections: ["details", "rooms", "here", "access"] },
  { label: "Cleaning setup", sections: ["services", "forms", "standard", "reminders", "setup"] },
  { label: "Jobs and bookings", sections: ["coming", "ical", "recurring", "history"] },
  { label: "Stock and laundry", sections: ["stock", "laundry"] },
  { label: "Care and devices", sections: ["memory", "devices", "deep"] },
  { label: "Money and client", sections: ["billing", "client"] },
  { label: "Files", sections: ["docs"] },
];

export const PROPERTY_TABS: readonly PropertyTab[] = PROPERTY_SECTION_GROUPS.flatMap((group) => group.sections);

export const PROPERTY_TAB_LABEL: Record<PropertyTab, string> = {
  overview: "Overview",
  details: "Details",
  rooms: "Rooms and beds",
  here: "What's here",
  access: "Access guide",
  services: "Services",
  forms: "Forms and checklist",
  standard: "Standard and pay",
  reminders: "Reminders for cleaners",
  setup: "Setup guide",
  coming: "Coming up",
  ical: "Calendar sync",
  recurring: "Repeating jobs",
  history: "History and issues",
  stock: "Stock levels",
  laundry: "Laundry",
  memory: "Property memory",
  devices: "Devices",
  deep: "Deep-clean planning",
  billing: "Billing rates",
  client: "Client",
  docs: "Documents and notes",
};

const LEGACY_TABS: Record<string, PropertyTab> = {
  profile: "overview",
  inventory: "stock",
  checklist: "forms",
  jobs: "history",
  care: "memory",
};

/** The section a `?tab=` value opens; unknown or missing values open Overview. */
export function resolvePropertyTab(value: string | null | undefined): PropertyTab {
  if (!value) return "overview";
  if ((PROPERTY_TABS as readonly string[]).includes(value)) return value as PropertyTab;
  return LEGACY_TABS[value] ?? "overview";
}

/** The heading a section sits under (null for Overview). */
export function propertySectionGroup(tab: PropertyTab): string | null {
  return PROPERTY_SECTION_GROUPS.find((group) => group.sections.includes(tab))?.label ?? null;
}
