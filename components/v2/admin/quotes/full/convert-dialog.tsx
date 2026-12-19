"use client";

/**
 * Convert to job (from the old detail page, unchanged rules): link one of the
 * client's properties or create one from the service address (needs a
 * client), create the job now with a date or only mark it won.
 * A quote with no client picks an existing client or creates one here, with
 * an optional portal invitation (2026-12-19), instead of being blocked.
 * `POST /api/admin/quotes/[id]/convert-to-job`. Fields freeze while it runs.
 */
import * as React from "react";
import { EButton, EEyebrow } from "@/components/v2/ui/primitives";
import { EField, EInput, EModal, ESelect, ESwitch } from "@/components/v2/admin/estate-kit";
import { EAddressInput } from "@/components/v2/admin/onboarding/address-input";

const RECURRING: Record<string, { label: string; blurb: string }> = {
  weekly: { label: "Weekly", blurb: "We'll create the first visit and save a weekly recurring schedule on the property." },
  fortnightly: { label: "Fortnightly", blurb: "We'll create the first visit and save a fortnightly recurring schedule on the property." },
  monthly: { label: "Monthly", blurb: "We'll create the first visit and save a monthly recurring schedule on the property." },
};

export type ConvertQuoteFacts = {
  id: string;
  clientId: string | null;
  serviceType: string;
  frequency: string | null;
  prefillAddress: string;
  prefillSuburb: string;
  /** The enquiry's contact details, used to fill in a new client. */
  lead?: { name: string; email: string; phone?: string | null } | null;
};
type PropertyRow = { id: string; name: string; suburb?: string | null };
type ClientRow = { id: string; name: string; email?: string | null; isActive?: boolean };
type ClientChoice = "new" | "existing";
type NewClientDraft = { name: string; email: string; phone: string; portalInvite: boolean };

function newIdempotencyKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A new client needs a name; an email is optional unless it gets a portal invitation. */
export function newClientProblem(draft: NewClientDraft): string | null {
  if (!draft.name.trim()) return "Enter the client's name.";
  const email = draft.email.trim();
  if (email && !EMAIL_PATTERN.test(email)) return "Enter a valid email, or leave it empty.";
  if (draft.portalInvite && !email) return "A portal invitation needs an email.";
  return null;
}

export function ConvertDialog({ open, quote, initialDate, onClose, onDone }: { open: boolean; quote: ConvertQuoteFacts; initialDate: string; onClose: () => void; onDone: (jobId: string | null, warning: string | null) => Promise<void> }) {
  const [properties, setProperties] = React.useState<PropertyRow[] | null>(null);
  const [mode, setMode] = React.useState<"existing" | "new">("existing");
  const [propertyId, setPropertyId] = React.useState("");
  const [address, setAddress] = React.useState(quote.prefillAddress);
  const [suburb, setSuburb] = React.useState(quote.prefillSuburb);
  const [name, setName] = React.useState("");
  const [geo, setGeo] = React.useState<{ lat: number; lng: number } | null>(null);
  const [createJob, setCreateJob] = React.useState(true);
  const [date, setDate] = React.useState(initialDate);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const needsClient = !quote.clientId;
  const [clientChoice, setClientChoice] = React.useState<ClientChoice>("new");
  const [newClient, setNewClient] = React.useState<NewClientDraft>({
    name: quote.lead?.name ?? "",
    email: quote.lead?.email ?? "",
    phone: quote.lead?.phone ?? "",
    portalInvite: false,
  });
  const [clients, setClients] = React.useState<ClientRow[] | null>(null);
  const [clientsFailed, setClientsFailed] = React.useState(false);
  const [existingClientId, setExistingClientId] = React.useState("");
  // Kept across retries so a repeated convert reuses the client it created.
  const idempotencyKey = React.useRef(newIdempotencyKey());
  // Properties are listed for this client: the quote's own, or the one chosen here.
  const listClientId = quote.clientId ?? (needsClient && clientChoice === "existing" ? existingClientId || null : null);

  React.useEffect(() => {
    if (open) setDate((current) => current || initialDate);
  }, [open, initialDate]);

  React.useEffect(() => {
    if (!needsClient) return;
    // A different client means a different property list.
    setProperties(null);
    setPropertyId("");
  }, [needsClient, listClientId]);

  React.useEffect(() => {
    if (!open || !needsClient || clientChoice !== "existing" || clients) return;
    const controller = new AbortController();
    setClientsFailed(false);
    fetch("/api/admin/clients", { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const rows: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!res.ok || !Array.isArray(rows)) { setClientsFailed(true); return; }
        setClients((rows as ClientRow[]).filter((row) => row.isActive !== false));
      })
      .catch(() => {
        if (!controller.signal.aborted) setClientsFailed(true);
      });
    return () => controller.abort();
  }, [open, needsClient, clientChoice, clients]);

  React.useEffect(() => {
    if (!open || properties) return;
    // A new client has no properties yet: the property comes from the address.
    if (needsClient && (clientChoice === "new" || !listClientId)) {
      setProperties([]);
      setMode("new");
      return;
    }
    const controller = new AbortController();
    const url = listClientId ? `/api/admin/properties?clientId=${encodeURIComponent(listClientId)}` : "/api/admin/properties";
    fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const rows: unknown = await res.json().catch(() => []);
        if (controller.signal.aborted) return;
        const list = (Array.isArray(rows) ? rows : Array.isArray((rows as { properties?: unknown })?.properties) ? (rows as { properties: unknown[] }).properties : []) as PropertyRow[];
        setProperties(list);
        if (list.length === 0) setMode("new");
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setProperties([]);
        setMode("new");
      });
    return () => controller.abort();
  }, [open, properties, listClientId, needsClient, clientChoice]);

  const recurring = RECURRING[quote.frequency ?? "one_off"];
  const clientProblem = !needsClient
    ? null
    : clientChoice === "new"
      ? newClientProblem(newClient)
      : existingClientId ? null : "Choose the client.";
  const propertyReady = mode === "existing" ? Boolean(propertyId) : Boolean(address.trim() && suburb.trim());
  const blocked = busy || Boolean(clientProblem) || !propertyReady || (createJob && !date);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = { createJob };
      if (needsClient && clientChoice === "existing") payload.existingClientId = existingClientId;
      if (needsClient && clientChoice === "new") {
        payload.newClient = {
          name: newClient.name.trim(),
          ...(newClient.email.trim() ? { email: newClient.email.trim() } : {}),
          ...(newClient.phone.trim() ? { phone: newClient.phone.trim() } : {}),
          portalInvite: newClient.portalInvite,
          idempotencyKey: idempotencyKey.current,
        };
      }
      if (mode === "existing") payload.propertyId = propertyId;
      else payload.newProperty = { address: address.trim(), suburb: suburb.trim(), ...(name.trim() ? { name: name.trim() } : {}), ...(geo ? { latitude: geo.lat, longitude: geo.lng } : {}) };
      if (createJob) payload.scheduledDate = `${date}T00:00:00.000Z`;
      const res = await fetch(`/api/admin/quotes/${quote.id}/convert-to-job`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const body = (await res.json().catch(() => ({}))) as { error?: string; job?: { id?: string } | null; client?: { warning?: string } | null };
      if (!res.ok) throw new Error(body.error ?? "Failed to convert quote.");
      await onDone(createJob ? body.job?.id ?? null : null, body.client?.warning ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to convert quote.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <EModal open={open} onClose={() => (busy ? undefined : onClose())} eyebrow="Quotes" title="Convert to job">
      <fieldset disabled={busy} className="space-y-4">
        <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
          {createJob
            ? `Creates a ${quote.serviceType.replace(/_/g, " ").toLowerCase()} job from this quote and marks the quote as converted.`
            : "Links (or creates) the property and marks this quote converted, with no job yet, so you can schedule the first visit later."}
        </p>
        {recurring ? (
          <div className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border-gold)/0.4)] bg-[hsl(var(--e-gold-soft))] p-3">
            <EEyebrow>{recurring.label} service</EEyebrow>
            <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-text-secondary))]">{recurring.blurb}</p>
          </div>
        ) : (
          <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">One-off service: a single job will be created.</p>
        )}
        {needsClient ? (
          <ClientSection
            choice={clientChoice}
            onChoice={setClientChoice}
            draft={newClient}
            onDraft={setNewClient}
            clients={clients}
            clientsFailed={clientsFailed}
            onRetryClients={() => { setClients(null); setClientsFailed(false); }}
            existingClientId={existingClientId}
            onExistingClient={setExistingClientId}
            problem={clientProblem}
          />
        ) : null}
        <div className="flex flex-wrap gap-2" role="group" aria-label="Property">
          <EButton type="button" size="sm" variant={mode === "existing" ? "gold" : "outline"} aria-pressed={mode === "existing"} onClick={() => setMode("existing")} disabled={!properties || properties.length === 0}>Link existing</EButton>
          <EButton type="button" size="sm" variant={mode === "new" ? "gold" : "outline"} aria-pressed={mode === "new"} onClick={() => setMode("new")}>Create from address</EButton>
        </div>
        {mode === "existing" ? (
          <EField label="Existing property">
            <ESelect value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
              <option value="">{properties === null ? "Loading properties…" : properties.length === 0 ? "No properties for this client" : "Select property…"}</option>
              {(properties ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}{p.suburb ? ` — ${p.suburb}` : ""}</option>)}
            </ESelect>
          </EField>
        ) : (
          <div className="space-y-3">
            {!quote.prefillAddress ? <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">No address is on file for this quote. Enter the service address to continue.</p> : null}
            <EField label="Service address">
              <EAddressInput value={address} placeholder="Start typing an address…" onChange={setAddress} onSelect={(r) => { setAddress(r.formattedAddress); if (r.suburb) setSuburb(r.suburb); setGeo(Number.isFinite(r.lat) && Number.isFinite(r.lng) ? { lat: r.lat, lng: r.lng } : null); }} />
            </EField>
            <EField label="Suburb"><EInput value={suburb} onChange={(e) => setSuburb(e.target.value)} placeholder="Bondi" /></EField>
            <EField label="Property name (optional)"><EInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Defaults to the address" /></EField>
          </div>
        )}
        <ESwitch checked={createJob} onCheckedChange={setCreateJob} label="Create a job now" />
        {createJob ? <EField label="Scheduled date"><EInput type="date" value={date} onChange={(e) => setDate(e.target.value)} /></EField> : null}
        {error ? <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{error}</p> : null}
        <div className="flex justify-end gap-2 border-t border-[hsl(var(--e-border))] pt-4">
          <EButton variant="outline" size="sm" onClick={onClose}>Cancel</EButton>
          <EButton variant="gold" size="sm" onClick={() => void submit()} disabled={blocked}>{busy ? "Converting…" : createJob ? "Create job" : "Mark won without a job"}</EButton>
        </div>
      </fieldset>
    </EModal>
  );
}

function ClientSection({
  choice,
  onChoice,
  draft,
  onDraft,
  clients,
  clientsFailed,
  onRetryClients,
  existingClientId,
  onExistingClient,
  problem,
}: {
  choice: ClientChoice;
  onChoice: (choice: ClientChoice) => void;
  draft: NewClientDraft;
  onDraft: (draft: NewClientDraft) => void;
  clients: ClientRow[] | null;
  clientsFailed: boolean;
  onRetryClients: () => void;
  existingClientId: string;
  onExistingClient: (id: string) => void;
  problem: string | null;
}) {
  const update = (patch: Partial<NewClientDraft>) => onDraft({ ...draft, ...patch });
  return (
    <section aria-labelledby="convert-client-heading" className="space-y-3 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3">
      <h3 id="convert-client-heading" className="text-[0.8125rem] font-[600]">Client</h3>
      <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">This quote has no client yet. The property and job need one.</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Client">
        <EButton type="button" size="sm" variant={choice === "new" ? "gold" : "outline"} aria-pressed={choice === "new"} onClick={() => onChoice("new")}>New client</EButton>
        <EButton type="button" size="sm" variant={choice === "existing" ? "gold" : "outline"} aria-pressed={choice === "existing"} onClick={() => onChoice("existing")}>Existing client</EButton>
      </div>
      {choice === "new" ? (
        <div className="space-y-3">
          <EField label="Client name"><EInput value={draft.name} onChange={(e) => update({ name: e.target.value })} autoComplete="off" /></EField>
          <EField label="Email (optional)"><EInput type="email" value={draft.email} onChange={(e) => update({ email: e.target.value })} autoComplete="off" /></EField>
          <EField label="Phone (optional)"><EInput type="tel" value={draft.phone} onChange={(e) => update({ phone: e.target.value })} autoComplete="off" /></EField>
          <ESwitch checked={draft.portalInvite} onCheckedChange={(checked) => update({ portalInvite: checked })} label="Send a client portal invitation" />
        </div>
      ) : clientsFailed ? (
        <p role="alert" className="text-[0.75rem] text-[hsl(var(--e-danger))]">
          Clients could not be loaded. <button type="button" className="underline" onClick={onRetryClients}>Try again</button>
        </p>
      ) : (
        <EField label="Existing client">
          <ESelect value={existingClientId} onChange={(e) => onExistingClient(e.target.value)}>
            <option value="">{clients === null ? "Loading clients…" : clients.length === 0 ? "No clients yet" : "Select client…"}</option>
            {(clients ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}{c.email ? ` — ${c.email}` : ""}</option>)}
          </ESelect>
        </EField>
      )}
      {problem ? <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{problem}</p> : null}
    </section>
  );
}
