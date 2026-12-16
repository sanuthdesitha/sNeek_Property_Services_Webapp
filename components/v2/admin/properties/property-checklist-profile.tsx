"use client";

/**
 * ESTATE per-property checklist profile + form defaults — v2-native port of
 * the v1 PropertyChecklistBuilder + "Property Form Defaults" card (Forms tab
 * of app/admin/properties/[id]). Same endpoints:
 *   GET  /api/admin/properties/:id/checklist-profile           → editor state
 *   PUT  /api/admin/properties/:id/checklist-profile           { selections, features? }
 *   POST /api/admin/properties/:id/checklist-profile           { jobTypes[] } (approve → generate forms)
 *   POST /api/admin/properties/:id/checklist-profile/preview   { selections, jobType }
 *   GET/PATCH /api/admin/properties/:id/form-overrides         per-job-type template defaults
 * Estate token scope only; no components/ui/* dependency.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { EBadge, EButton, ECard, ECardBody, ECardHeader, ECardTitle } from "@/components/v2/ui/primitives";
import { EConfirmButton, EInput, ESelect, ETextarea } from "@/components/v2/admin/estate-kit";
import { TaskImageUpload } from "@/components/v2/admin/forms/management/estate-checklists-workspace";

type JobTypeValue = string;

interface FeatureDef {
  key: string;
  label: string;
  group: string;
  /** What turning the switch on does (lib/checklists/features.ts). */
  hint?: string;
}

interface LibraryItem {
  id: string;
  key: string;
  label: string;
  instructions: string | null;
  fieldType: string;
  jobTypes: JobTypeValue[];
  appliesWhen: unknown;
}

interface LibraryModule {
  id: string;
  key: string;
  title: string;
  category: string;
  items: LibraryItem[];
}

interface ItemSelection {
  enabled: boolean;
  rotationEveryNCleans?: 3 | 4;
  instructions?: string;
  jobTypes?: JobTypeValue[];
  requiresPhoto?: boolean;
}

interface ModuleSelection {
  enabled: boolean;
  items: Record<string, ItemSelection>;
}

interface CustomItem {
  id: string;
  moduleKey?: string;
  label: string;
  instructions?: string;
  jobTypes?: JobTypeValue[];
  requiresPhoto?: boolean;
  imageUrl?: string;
}

interface Selections {
  modules: Record<string, ModuleSelection>;
  customItems: CustomItem[];
}

interface PreviewField {
  id: string;
  label: string;
  type: string;
  instructions?: string;
}

interface PreviewSection {
  id: string;
  title: string;
  description?: string;
  fields: PreviewField[];
}

interface BuilderData {
  propertyId: string;
  propertyName: string;
  features: Record<string, boolean>;
  featureDefs: FeatureDef[];
  jobTypes: JobTypeValue[];
  library: LibraryModule[];
  selections: Selections;
  /** The full standard set for this property (buildDefaultSelections). */
  standardSelections?: Selections;
  /** Current catalog version — compared against syncedLibraryVersion for the stale badge. */
  catalogVersion?: string;
  /** Catalog version this property was last synced from (null = never synced). */
  syncedLibraryVersion?: string | null;
  profile: { status: string; approvedAt: string | null; generatedTemplateIds: Record<string, string> } | null;
}

function prettyJobType(jobType: string) {
  return jobType
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

const CHECKBOX_CLASS =
  "h-4 w-4 shrink-0 accent-[hsl(var(--e-primary))] rounded border-[hsl(var(--e-border-strong))]";

/* ── Checklist profile builder (amenities → sections → preview → approve) ── */
export function PropertyChecklistProfile({
  propertyId,
  apiBase: apiBaseOverride,
  mode = "property",
  onOpenWhatsHere,
  onSaved,
}: {
  propertyId: string;
  /**
   * Override the endpoint base. The onboarding wizard points this at
   * /api/admin/onboarding/surveys/[id]/checklist — that route mirrors the
   * property checklist-profile response shape (GET editor state, PUT
   * { selections, features? }, POST <base>/preview) so one builder drives both.
   */
  apiBase?: string;
  /**
   * "survey" hides the approve action: survey checklists are materialised into
   * real form templates when the onboarding survey itself is approved.
   */
  mode?: "property" | "survey";
  /**
   * Property mode (2026-12-16): amenities live in The property › What's here,
   * so this editor shows a link there and never sends features.
   */
  onOpenWhatsHere?: () => void;
  /** Called after a draft save or approval, so other sections re-read. */
  onSaved?: () => void;
}) {
  const apiBase = apiBaseOverride ?? `/api/admin/properties/${propertyId}/checklist-profile`;
  const isSurvey = mode === "survey";
  const [data, setData] = useState<BuilderData | null>(null);
  const [selections, setSelections] = useState<Selections>({ modules: {}, customItems: [] });
  const [features, setFeatures] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [approving, setApproving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [dirty, setDirty] = useState(false);
  // Per-item "Advanced" disclosures, keyed by `${moduleKey}:${itemKey}`.
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({});
  const [previewJobType, setPreviewJobType] = useState<JobTypeValue>("AIRBNB_TURNOVER");
  const [preview, setPreview] = useState<{ sections: PreviewSection[] } | null>(null);
  const [approveJobTypes, setApproveJobTypes] = useState<JobTypeValue[]>([]);
  const [newItemLabel, setNewItemLabel] = useState("");
  const [newItemInstructions, setNewItemInstructions] = useState("");
  const [newItemModule, setNewItemModule] = useState<string>("custom");
  const [newItemRequiresPhoto, setNewItemRequiresPhoto] = useState(false);
  const [newItemImageUrl, setNewItemImageUrl] = useState<string | undefined>(undefined);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(apiBase, { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not load checklist.");
      setData(body);
      setSelections(body.selections ?? { modules: {}, customItems: [] });
      setFeatures(body.features ?? {});
      // Survey mode: the wizard's Cleaning Types step is the source of truth
      // for which job types the checklist targets.
      const surveyJobTypes: string[] = Array.isArray(body.selectedJobTypes) ? body.selectedJobTypes : [];
      const firstJobTypes: string[] =
        isSurvey && surveyJobTypes.length > 0
          ? surveyJobTypes
          : Object.keys(body.profile?.generatedTemplateIds ?? {}).length > 0
            ? Object.keys(body.profile.generatedTemplateIds)
            : ["AIRBNB_TURNOVER"];
      setApproveJobTypes(firstJobTypes.filter((jt) => body.jobTypes.includes(jt)));
      setPreviewJobType(
        firstJobTypes[0] && body.jobTypes.includes(firstJobTypes[0]) ? firstJobTypes[0] : "AIRBNB_TURNOVER",
      );
      setDirty(false);
    } catch (err: any) {
      toast({ title: "Could not load checklist", description: err.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [apiBase, isSurvey]);

  useEffect(() => {
    void load();
  }, [load]);

  // Debounced live preview from the SAME server composer approval uses.
  useEffect(() => {
    if (!data) return;
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(async () => {
      try {
        const res = await fetch(`${apiBase}/preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ selections, jobType: previewJobType }),
        });
        const body = await res.json();
        if (res.ok) setPreview(body.schema);
      } catch {
        /* preview is best-effort */
      }
    }, 350);
    return () => {
      if (previewTimer.current) clearTimeout(previewTimer.current);
    };
  }, [data, selections, previewJobType, apiBase]);

  const setItemEnabled = (moduleKey: string, itemKey: string, enabled: boolean) => {
    setSelections((prev) => {
      const checklistModule = prev.modules[moduleKey] ?? { enabled: false, items: {} };
      // Ticking any item implies the module is on for this property. Unticking an
      // item leaves the module on (other items may still be selected).
      return {
        ...prev,
        modules: {
          ...prev.modules,
          [moduleKey]: {
            ...checklistModule,
            enabled: enabled ? true : checklistModule.enabled,
            items: { ...checklistModule.items, [itemKey]: { ...checklistModule.items[itemKey], enabled } },
          },
        },
      };
    });
    setDirty(true);
  };

  // Module header checkbox — turn every item in the module on/off at once (and
  // set the module-enabled flag to match).
  const setModuleAllItems = (moduleKey: string, checklistModule: LibraryModule, enabled: boolean) => {
    setSelections((prev) => {
      const current = prev.modules[moduleKey] ?? { enabled: false, items: {} };
      const items: Record<string, ItemSelection> = { ...current.items };
      for (const item of checklistModule.items) {
        items[item.key] = { ...items[item.key], enabled };
      }
      return {
        ...prev,
        modules: { ...prev.modules, [moduleKey]: { ...current, enabled, items } },
      };
    });
    setDirty(true);
  };

  const setItemDetails = (moduleKey: string, itemKey: string, patch: Partial<ItemSelection>) => {
    setSelections((prev) => {
      const checklistModule = prev.modules[moduleKey] ?? { enabled: true, items: {} };
      return { ...prev, modules: { ...prev.modules, [moduleKey]: { ...checklistModule,
        items: { ...checklistModule.items, [itemKey]: { ...(checklistModule.items[itemKey] ?? { enabled: true }), ...patch } } } } };
    });
    setDirty(true);
  };

  const setItemRequiresPhoto = (moduleKey: string, itemKey: string, requiresPhoto: boolean) => {
    setSelections((prev) => {
      const checklistModule = prev.modules[moduleKey] ?? { enabled: true, items: {} };
      const current = checklistModule.items[itemKey] ?? { enabled: true };
      return {
        ...prev,
        modules: {
          ...prev.modules,
          [moduleKey]: {
            ...checklistModule,
            items: { ...checklistModule.items, [itemKey]: { ...current, requiresPhoto } },
          },
        },
      };
    });
    setDirty(true);
  };

  const toggleItemJobType = (
    moduleKey: string,
    itemKey: string,
    libraryJobTypes: JobTypeValue[],
    jobType: JobTypeValue,
  ) => {
    setSelections((prev) => {
      const checklistModule = prev.modules[moduleKey] ?? { enabled: true, items: {} };
      const current = checklistModule.items[itemKey] ?? { enabled: true };
      // Effective job types = explicit override, else library default (empty = all).
      const allJobTypes = data?.jobTypes ?? [];
      const effective = current.jobTypes ?? (libraryJobTypes.length > 0 ? libraryJobTypes : allJobTypes);
      const next = effective.includes(jobType)
        ? effective.filter((jt) => jt !== jobType)
        : [...effective, jobType];
      return {
        ...prev,
        modules: {
          ...prev.modules,
          [moduleKey]: {
            ...checklistModule,
            items: { ...checklistModule.items, [itemKey]: { ...current, jobTypes: next } },
          },
        },
      };
    });
    setDirty(true);
  };

  const toggleFeature = (key: string) => {
    setFeatures((prev) => ({ ...prev, [key]: !prev[key] }));
    setDirty(true);
  };

  const addCustomItem = () => {
    const label = newItemLabel.trim();
    if (!label) return;
    setSelections((prev) => ({
      ...prev,
      customItems: [
        ...prev.customItems,
        {
          id: `c${Date.now().toString(36)}`,
          moduleKey: newItemModule === "custom" ? undefined : newItemModule,
          label,
          instructions: newItemInstructions.trim() || undefined,
          ...(newItemRequiresPhoto ? { requiresPhoto: true } : {}),
          ...(newItemImageUrl ? { imageUrl: newItemImageUrl } : {}),
        },
      ],
    }));
    setNewItemLabel("");
    setNewItemInstructions("");
    setNewItemRequiresPhoto(false);
    setNewItemImageUrl(undefined);
    setDirty(true);
  };

  const removeCustomItem = (id: string) => {
    setSelections((prev) => ({ ...prev, customItems: prev.customItems.filter((c) => c.id !== id) }));
    setDirty(true);
  };

  const save = async (silent = false) => {
    setSaving(true);
    try {
      const res = await fetch(apiBase, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        // Property mode never sends features: What's here owns them, and sending the
        // copy loaded with this editor would undo answers saved there since.
        body: JSON.stringify(isSurvey ? { selections, features } : { selections }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not save.");
      setDirty(false);
      onSaved?.();
      if (!silent) toast({ title: "Checklist draft saved" });
      return true;
    } catch (err: any) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const approve = async () => {
    if (approveJobTypes.length === 0) {
      toast({ title: "Pick at least one job type to generate the form for.", variant: "destructive" });
      return;
    }
    setApproving(true);
    try {
      const saved = await save(true);
      if (!saved) return;
      const res = await fetch(apiBase, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobTypes: approveJobTypes }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not approve.");
      toast({
        title: "Checklist approved",
        description: `Generated ${Object.keys(body.generated ?? {}).length} property-specific form(s). They are now this property's forms.`,
      });
      await load();
      onSaved?.();
    } catch (err: any) {
      toast({ title: "Approve failed", description: err.message, variant: "destructive" });
    } finally {
      setApproving(false);
    }
  };

  const syncFromStandard = async () => {
    setSyncing(true);
    try {
      const res = await fetch(`${apiBase}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not update from standard.");
      toast({
        title: "Updated from standard",
        description:
          body.newStandardItemCount > 0
            ? `${body.newStandardItemCount} new standard item(s) added. Review and approve to regenerate the form.`
            : "This property is now in sync with the standard checklist.",
      });
      await load();
    } catch (err: any) {
      toast({ title: "Update failed", description: err.message, variant: "destructive" });
    } finally {
      setSyncing(false);
    }
  };

  // Stale = the property was synced from an older catalog version (or never
  // synced while a saved profile exists). N = standard items not yet present in
  // the current per-property selection map.
  const newStandardCount = useMemo(() => {
    const standard = data?.standardSelections;
    if (!standard) return 0;
    let count = 0;
    for (const [moduleKey, moduleSel] of Object.entries(standard.modules)) {
      const cur = selections.modules[moduleKey];
      for (const itemKey of Object.keys(moduleSel.items)) {
        if (!cur || !(itemKey in cur.items)) count += 1;
      }
    }
    return count;
  }, [data, selections]);

  const isStale = useMemo(() => {
    if (!data?.catalogVersion) return false;
    // Only meaningful once a profile exists (a brand-new property is seeded from
    // the current standard, so it's implicitly current).
    if (!data.profile) return false;
    return (data.syncedLibraryVersion ?? null) !== data.catalogVersion;
  }, [data]);

  const enabledCounts = useMemo(() => {
    if (!data) return { modules: 0, items: 0 };
    let modules = 0;
    let items = 0;
    for (const checklistModule of data.library) {
      const sel = selections.modules[checklistModule.key];
      if (!sel?.enabled) continue;
      modules += 1;
      for (const item of checklistModule.items) {
        if (sel.items[item.key]?.enabled) items += 1;
      }
    }
    items += selections.customItems.length;
    return { modules, items };
  }, [data, selections]);

  if (loading) {
    return (
      <ECard>
        <ECardBody className="py-10 text-center text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">
          Loading property checklist…
        </ECardBody>
      </ECard>
    );
  }
  if (!data) return null;

  const featureGroups = Array.from(new Set(data.featureDefs.map((f) => f.group)));
  const approved = data.profile?.status === "APPROVED" && !dirty;

  return (
    <div className="space-y-4">
      {/* ── Status + approve ── */}
      <ECard>
        <ECardHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-2">
          <div className="min-w-0">
            <ECardTitle className="flex items-center gap-2 text-[0.95rem]">
              <ClipboardCheck className="h-4 w-4 text-[hsl(var(--e-gold-ink))]" />
              Property checklist
              {approved ? (
                <EBadge tone="success" soft>Approved</EBadge>
              ) : (
                <EBadge tone="neutral" soft>{dirty ? "Unsaved changes" : data.profile?.status ?? "Not set up"}</EBadge>
              )}
            </ECardTitle>
            <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
              {enabledCounts.modules} sections · {enabledCounts.items} tasks selected. Toggle amenities and items,
              preview the exact cleaner form,{" "}
              {isSurvey
                ? "then save — forms are generated when the onboarding survey is approved."
                : "then approve to generate this property's own form."}
            </p>
            {!isSurvey && isStale ? (
              <button
                type="button"
                onClick={() => void syncFromStandard()}
                disabled={syncing}
                className="mt-2 inline-flex items-center gap-1.5 rounded-[var(--e-radius-pill)] border border-[hsl(var(--e-border-gold)/0.6)] bg-[hsl(var(--e-gold-soft))] px-2.5 py-1 text-[0.6875rem] font-[550] text-[hsl(var(--e-gold-ink))] transition-colors hover:bg-[hsl(var(--e-gold-soft)/0.7)] disabled:opacity-60"
              >
                <RefreshCw className={`h-3 w-3 ${syncing ? "animate-spin" : ""}`} />
                {newStandardCount > 0
                  ? `Standard checklist updated — ${newStandardCount} new item${newStandardCount === 1 ? "" : "s"} available. Update from standard.`
                  : "Standard checklist updated. Update from standard."}
              </button>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!isSurvey ? (
              <EButton
                size="sm"
                variant="outline"
                onClick={() => void syncFromStandard()}
                disabled={syncing}
                title="Re-sync this property with the current standard checklist (adds new standard items, keeps your per-property choices)."
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
                {syncing ? "Updating…" : "Update from standard"}
              </EButton>
            ) : null}
            <EButton size="sm" variant="outline" onClick={() => void save()} disabled={saving || !dirty}>
              <Save className="h-3.5 w-3.5" /> {saving ? "Saving…" : "Save draft"}
            </EButton>
            {!isSurvey ? (
              <EButton size="sm" variant="gold" onClick={() => void approve()} disabled={approving}>
                <CheckCircle2 className="h-3.5 w-3.5" />
                {approving ? "Approving…" : "Approve & generate form"}
              </EButton>
            ) : null}
          </div>
        </ECardHeader>
        <ECardBody className="pt-0">
          <p className="mb-1.5 text-[0.75rem] font-[550] tracking-[0.04em] text-[hsl(var(--e-text-secondary))]">
            {isSurvey ? "Job types for this checklist" : "Generate for job types"}
          </p>
          <div className="flex flex-wrap gap-2">
            {data.jobTypes.map((jobType) => {
              const active = approveJobTypes.includes(jobType);
              return (
                <button
                  key={jobType}
                  type="button"
                  onClick={() =>
                    setApproveJobTypes((prev) =>
                      prev.includes(jobType) ? prev.filter((jt) => jt !== jobType) : [...prev, jobType],
                    )
                  }
                  className={`rounded-[var(--e-radius-pill)] border px-2.5 py-1 text-[0.75rem] transition-colors duration-[160ms] ${
                    active
                      ? "border-[hsl(var(--e-primary))] bg-[hsl(var(--e-primary))] text-[hsl(var(--e-primary-foreground))]"
                      : "border-[hsl(var(--e-border-strong))] text-[hsl(var(--e-muted-foreground))] hover:border-[hsl(var(--e-border-gold)/0.6)]"
                  }`}
                >
                  {prettyJobType(jobType)}
                </button>
              );
            })}
          </div>
        </ECardBody>
      </ECard>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* ── Left: amenities + modules + custom items ── */}
        <div className="space-y-4">
          {!isSurvey ? (
            <ECard>
              <ECardBody className="flex flex-wrap items-center justify-between gap-3 py-3">
                <p className="min-w-0 flex-1 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
                  Balcony, garden, BBQ, pool and the other amenities that switch tasks on or off are set in The property › What&apos;s here.
                </p>
                {onOpenWhatsHere ? (
                  <EButton size="sm" variant="outline" onClick={onOpenWhatsHere}>Open What&apos;s here</EButton>
                ) : null}
              </ECardBody>
            </ECard>
          ) : (
          <ECard>
            <ECardHeader className="pb-2">
              <ECardTitle className="flex items-center gap-2 text-[0.875rem]">
                <Sparkles className="h-4 w-4 text-[hsl(var(--e-gold-ink))]" /> Amenities at this property
              </ECardTitle>
              <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                These switch matching checklist sections/items on or off automatically (you can still override below).
              </p>
            </ECardHeader>
            <ECardBody className="space-y-3 pt-0">
              {featureGroups.map((group) => (
                <div key={group}>
                  <p className="mb-1.5 text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-[hsl(var(--e-gold-ink))]">
                    {group.toLowerCase()}
                  </p>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
                    {data.featureDefs
                      .filter((f) => f.group === group)
                      .map((feature) => (
                        <label
                          key={feature.key}
                          className={`flex gap-2 text-[0.8125rem] ${feature.hint ? "col-span-2 items-start sm:col-span-3" : "items-center"}`}
                        >
                          <input
                            type="checkbox"
                            className={CHECKBOX_CLASS}
                            checked={features[feature.key] === true}
                            onChange={() => toggleFeature(feature.key)}
                            aria-describedby={feature.hint ? `feature-hint-${feature.key}` : undefined}
                          />
                          <span className="min-w-0">
                            <span className={feature.hint ? "font-[600]" : undefined}>{feature.label}</span>
                            {feature.hint ? (
                              <span id={`feature-hint-${feature.key}`} className="block text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                                {feature.hint}
                              </span>
                            ) : null}
                          </span>
                        </label>
                      ))}
                  </div>
                </div>
              ))}
            </ECardBody>
          </ECard>
          )}

          <ECard>
            <ECardHeader className="pb-2">
              <ECardTitle className="text-[0.875rem]">Checklist tasks for this property</ECardTitle>
              <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                Tick the tasks this property needs. Use the section checkbox to select a whole section. Photo
                requirements and per-service targeting live under each task&apos;s Advanced options.
              </p>
            </ECardHeader>
            <ECardBody className="space-y-4 pt-0">
              {data.library.map((checklistModule) => {
                const moduleSel = selections.modules[checklistModule.key] ?? { enabled: false, items: {} };
                const onCount = checklistModule.items.filter((item) => moduleSel.items[item.key]?.enabled).length;
                const allOn = checklistModule.items.length > 0 && onCount === checklistModule.items.length;
                const someOn = onCount > 0 && !allOn;
                return (
                  <div key={checklistModule.key}>
                    <label className="flex items-center gap-2 border-b border-[hsl(var(--e-border))] pb-1.5">
                      <input
                        type="checkbox"
                        className={CHECKBOX_CLASS}
                        checked={allOn}
                        ref={(el) => {
                          if (el) el.indeterminate = someOn;
                        }}
                        onChange={(e) => setModuleAllItems(checklistModule.key, checklistModule, e.target.checked)}
                      />
                      <span className="text-[0.8125rem] font-[600] tracking-[0.01em]">{checklistModule.title}</span>
                      <span className="ml-auto text-[0.6875rem] text-[hsl(var(--e-text-faint))]">
                        {onCount}/{checklistModule.items.length}
                      </span>
                    </label>
                    <div className="mt-1 space-y-0.5">
                      {checklistModule.items.map((item) => {
                        const itemSel = moduleSel.items[item.key] ?? { enabled: false };
                        const itemId = `${checklistModule.key}:${item.key}`;
                        const advOpen = expandedItems[itemId] === true;
                        const effectiveJobTypes =
                          itemSel.jobTypes ?? (item.jobTypes.length > 0 ? item.jobTypes : data.jobTypes);
                        return (
                          <div
                            key={item.key}
                            className="rounded-[var(--e-radius)] px-1.5 py-1 hover:bg-[hsl(var(--e-primary-soft)/0.35)]"
                          >
                            <div className="flex items-center gap-2">
                              <label className="flex flex-1 items-start gap-2">
                                <input
                                  type="checkbox"
                                  className={`${CHECKBOX_CLASS} mt-0.5`}
                                  checked={itemSel.enabled === true}
                                  onChange={(e) => setItemEnabled(checklistModule.key, item.key, e.target.checked)}
                                />
                                <span className="text-[0.8125rem] leading-snug">
                                  {item.label}
                                  {itemSel.requiresPhoto ? (
                                    <span className="ml-1.5 inline-flex items-center gap-0.5 align-middle text-[0.625rem] text-[hsl(var(--e-gold-ink))]">
                                      <Camera className="h-3 w-3" /> photo
                                    </span>
                                  ) : null}
                                </span>
                              </label>
                              {itemSel.enabled ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedItems((prev) => ({ ...prev, [itemId]: !advOpen }))
                                  }
                                  className="flex shrink-0 items-center gap-0.5 rounded-[var(--e-radius-pill)] px-1.5 py-0.5 text-[0.625rem] text-[hsl(var(--e-muted-foreground))] hover:text-[hsl(var(--e-foreground))]"
                                >
                                  {advOpen ? (
                                    <ChevronDown className="h-3 w-3" />
                                  ) : (
                                    <ChevronRight className="h-3 w-3" />
                                  )}
                                  Advanced
                                </button>
                              ) : null}
                            </div>
                            {itemSel.enabled && advOpen ? (
                              <div className="ml-6 mt-1.5 space-y-1.5 border-l border-[hsl(var(--e-border))] pl-3">
                                <label className="flex w-fit items-center gap-1.5 text-[0.6875rem] text-[hsl(var(--e-muted-foreground))]">
                                  <input
                                    type="checkbox"
                                    className={CHECKBOX_CLASS}
                                    checked={itemSel.requiresPhoto === true}
                                    onChange={(e) =>
                                      setItemRequiresPhoto(checklistModule.key, item.key, e.target.checked)
                                    }
                                  />
                                  <Camera className="h-3 w-3" /> Photo required
                                </label>
                                <label className="block text-xs">Property-specific instructions
                                  <textarea className="block w-full rounded border p-2" maxLength={2000}
                                    value={itemSel.instructions ?? ""} placeholder={item.instructions ?? "Use library instructions"}
                                    onChange={(e) => setItemDetails(checklistModule.key, item.key, { instructions: e.target.value })} />
                                </label>
                                {(item as any).frequency === "ROTATIONAL" ? (
                                  <label className="block text-xs">Repeat after completed cleans
                                    <select value={itemSel.rotationEveryNCleans ?? (item as any).rotationEveryNCleans ?? 4}
                                      onChange={(e) => setItemDetails(checklistModule.key, item.key, { rotationEveryNCleans: Number(e.target.value) as 3 | 4 })}>
                                      <option value={3}>Every 3 completed cleans</option><option value={4}>Every 4 completed cleans</option>
                                    </select>
                                  </label>
                                ) : null}
                                <div>
                                  <p className="mb-1 text-[0.625rem] uppercase tracking-[0.1em] text-[hsl(var(--e-text-faint))]">
                                    Included in services
                                  </p>
                                  <div className="flex flex-wrap gap-1">
                                    {(approveJobTypes.length > 0 ? approveJobTypes : data.jobTypes).map(
                                      (jobType) => {
                                        const on = effectiveJobTypes.includes(jobType);
                                        return (
                                          <button
                                            key={jobType}
                                            type="button"
                                            onClick={() =>
                                              toggleItemJobType(checklistModule.key, item.key, item.jobTypes, jobType)
                                            }
                                            className={`rounded-[var(--e-radius-pill)] border px-1.5 py-0.5 text-[0.625rem] ${
                                              on
                                                ? "border-[hsl(var(--e-border-gold)/0.6)] bg-[hsl(var(--e-gold-soft))] text-[hsl(var(--e-gold-ink))]"
                                                : "border-[hsl(var(--e-border))] text-[hsl(var(--e-text-faint))] line-through"
                                            }`}
                                            title={`${on ? "Included in" : "Excluded from"} ${prettyJobType(jobType)}`}
                                          >
                                            {prettyJobType(jobType)}
                                          </button>
                                        );
                                      },
                                    )}
                                  </div>
                                </div>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </ECardBody>
          </ECard>

          <ECard>
            <ECardHeader className="pb-2">
              <ECardTitle className="text-[0.875rem]">Custom tasks for this property</ECardTitle>
            </ECardHeader>
            <ECardBody className="space-y-3 pt-0">
              {selections.customItems.length > 0 ? (
                <div className="space-y-1.5">
                  {selections.customItems.map((custom) => (
                    <div
                      key={custom.id}
                      className="flex items-start justify-between gap-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] px-2.5 py-1.5"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {custom.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={custom.imageUrl}
                            alt="Reference"
                            className="h-9 w-9 shrink-0 rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-border))] object-cover"
                          />
                        ) : null}
                        <div className="min-w-0">
                          <p className="text-[0.8125rem]">{custom.label}</p>
                          <p className="flex items-center gap-1.5 text-[0.6875rem] text-[hsl(var(--e-text-faint))]">
                            {custom.moduleKey ? `In ${custom.moduleKey}` : "Property-specific section"}
                            {custom.requiresPhoto ? (
                              <span className="inline-flex items-center gap-0.5 text-[hsl(var(--e-gold-ink))]">
                                <Camera className="h-3 w-3" /> photo
                              </span>
                            ) : null}
                          </p>
                        </div>
                      </div>
                      {/* Low tier: one custom task, re-addable from the
                          "Add task" control on this same card. */}
                      <EConfirmButton ariaLabel="Remove task" confirmLabel="Remove?" onConfirm={() => removeCustomItem(custom.id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </EConfirmButton>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">No custom tasks yet.</p>
              )}
              <div className="space-y-2 rounded-[var(--e-radius)] border border-dashed border-[hsl(var(--e-border-strong))] p-3">
                <EInput
                  placeholder="Task label, e.g. Water the balcony plants"
                  value={newItemLabel}
                  onChange={(event) => setNewItemLabel(event.target.value)}
                />
                <ETextarea
                  placeholder="How-to instructions (optional)"
                  rows={2}
                  value={newItemInstructions}
                  onChange={(event) => setNewItemInstructions(event.target.value)}
                />
                <div className="flex items-center gap-2">
                  <ESelect
                    className="h-9 w-56"
                    value={newItemModule}
                    onChange={(event) => setNewItemModule(event.target.value)}
                  >
                    <option value="custom">Property-specific section</option>
                    {data.library.map((checklistModule) => (
                      <option key={checklistModule.key} value={checklistModule.key}>
                        {checklistModule.title}
                      </option>
                    ))}
                  </ESelect>
                  <EButton size="sm" variant="outline" onClick={addCustomItem} disabled={!newItemLabel.trim()}>
                    <Plus className="h-3.5 w-3.5" /> Add task
                  </EButton>
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-1.5 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                    <input
                      type="checkbox"
                      className={CHECKBOX_CLASS}
                      checked={newItemRequiresPhoto}
                      onChange={(e) => setNewItemRequiresPhoto(e.target.checked)}
                    />
                    <Camera className="h-3.5 w-3.5" /> Photo required
                  </label>
                  <TaskImageUpload imageUrl={newItemImageUrl} onChange={setNewItemImageUrl} />
                </div>
              </div>
            </ECardBody>
          </ECard>
        </div>

        {/* ── Right: live cleaner-form preview ── */}
        <ECard className="lg:sticky lg:top-4 lg:self-start">
          <ECardHeader className="flex-row items-center justify-between gap-2 pb-2">
            <div className="min-w-0">
              <ECardTitle className="text-[0.875rem]">Cleaner form preview</ECardTitle>
              <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                Exactly what the cleaner will see for this property.
              </p>
            </div>
            <ESelect
              className="h-9 w-48"
              value={previewJobType}
              onChange={(event) => setPreviewJobType(event.target.value)}
            >
              {data.jobTypes.map((jobType) => (
                <option key={jobType} value={jobType}>
                  {prettyJobType(jobType)}
                </option>
              ))}
            </ESelect>
          </ECardHeader>
          <ECardBody className="pt-0">
            {preview && preview.sections.length > 0 ? (
              <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1">
                {preview.sections.map((section) => (
                  <div
                    key={section.id}
                    className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface-raised))] p-3"
                  >
                    <p className="text-[0.8125rem] font-semibold">{section.title}</p>
                    {section.description ? (
                      <p className="mt-0.5 text-[0.6875rem] text-[hsl(var(--e-muted-foreground))]">
                        {section.description}
                      </p>
                    ) : null}
                    <div className="mt-2 space-y-1.5">
                      {section.fields.map((field) => (
                        <div
                          key={field.id}
                          className="flex items-start gap-2 rounded-[var(--e-radius)] bg-[hsl(var(--e-surface))] px-2.5 py-1.5"
                        >
                          <span className="mt-0.5 inline-block h-3.5 w-3.5 flex-shrink-0 rounded border border-[hsl(var(--e-border-strong))]" />
                          <div className="min-w-0">
                            <p className="text-[0.8125rem] leading-snug">{field.label}</p>
                            {field.instructions ? (
                              <p className="mt-0.5 line-clamp-2 text-[0.6875rem] text-[hsl(var(--e-muted-foreground))]">
                                {field.instructions}
                              </p>
                            ) : null}
                          </div>
                          {field.type !== "checkbox" ? (
                            <span className="ml-auto flex-shrink-0 rounded-[var(--e-radius-pill)] border border-[hsl(var(--e-border))] px-1.5 py-0.5 text-[0.625rem] text-[hsl(var(--e-muted-foreground))]">
                              {field.type}
                            </span>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="py-8 text-center text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
                Nothing selected for {prettyJobType(previewJobType)} yet — toggle sections on the left.
              </p>
            )}
          </ECardBody>
        </ECard>
      </div>
    </div>
  );
}

/* ── Per-property form template defaults (overrides) ───────────────────── */
type TemplateOption = { id: string; name: string; version: number };

export function PropertyFormOverrides({ propertyId }: { propertyId: string }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [jobTypes, setJobTypes] = useState<string[]>([]);
  const [optionsByJobType, setOptionsByJobType] = useState<Record<string, TemplateOption[]>>({});
  const [globalDefaults, setGlobalDefaults] = useState<Record<string, string>>({});
  const [overrides, setOverrides] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/properties/${propertyId}/form-overrides`, { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not load property form defaults.");
      setJobTypes(Array.isArray(body.jobTypes) ? body.jobTypes : []);
      setOptionsByJobType(
        body.templatesByJobType && typeof body.templatesByJobType === "object" ? body.templatesByJobType : {},
      );
      setGlobalDefaults(body.globalDefaults && typeof body.globalDefaults === "object" ? body.globalDefaults : {});
      setOverrides(body.overrides && typeof body.overrides === "object" ? body.overrides : {});
    } catch (err: any) {
      toast({
        title: "Could not load form defaults",
        description: err.message ?? "Please refresh and try again.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [propertyId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/properties/${propertyId}/form-overrides`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ overrides }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not save form defaults.");
      toast({ title: "Form defaults updated" });
      await load();
    } catch (err: any) {
      toast({ title: "Save failed", description: err.message ?? "Could not save form defaults.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <ECard>
      <ECardHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-2">
        <div className="min-w-0">
          <ECardTitle className="text-[0.95rem]">Property form defaults</ECardTitle>
          <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
            Set a default form template for each job type at this property. Leave on global to use the latest active
            template.
          </p>
        </div>
        <EButton size="sm" variant="gold" onClick={() => void save()} disabled={saving || loading}>
          <Save className="h-3.5 w-3.5" /> {saving ? "Saving…" : "Save defaults"}
        </EButton>
      </ECardHeader>
      <ECardBody className="pt-0">
        {loading ? (
          <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">Loading template defaults…</p>
        ) : (
          <div className="space-y-3">
            {jobTypes.map((jobType) => {
              const options = optionsByJobType[jobType] ?? [];
              const selectedValue = overrides[jobType] ?? "__global__";
              const globalId = globalDefaults[jobType];
              const globalTemplate = options.find((option) => option.id === globalId);
              return (
                <div
                  key={jobType}
                  className="grid gap-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3 md:grid-cols-[230px,1fr]"
                >
                  <div>
                    <p className="text-[0.8125rem] font-[550]">{prettyJobType(jobType)}</p>
                    <p className="text-[0.6875rem] text-[hsl(var(--e-text-faint))]">
                      {globalTemplate
                        ? `Global default: ${globalTemplate.name} (v${globalTemplate.version})`
                        : "Global default: none available"}
                    </p>
                  </div>
                  <ESelect
                    value={selectedValue}
                    onChange={(e) => {
                      const nextValue = e.target.value;
                      setOverrides((prev) => {
                        const next = { ...prev };
                        if (nextValue === "__global__") {
                          delete next[jobType];
                        } else {
                          next[jobType] = nextValue;
                        }
                        return next;
                      });
                    }}
                  >
                    <option value="__global__">Use global latest active template</option>
                    {options.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name} (v{option.version})
                      </option>
                    ))}
                  </ESelect>
                </div>
              );
            })}
          </div>
        )}
      </ECardBody>
    </ECard>
  );
}
