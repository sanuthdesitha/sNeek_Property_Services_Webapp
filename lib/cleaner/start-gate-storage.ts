/**
 * The pre-start ticks ("I have verified the property code", "I am using the
 * correct laundry bag") survive a reload before clock-in (walk finding F8).
 *
 * Kept in the TAB's session storage under the job's draft identity, which is
 * already specific to this cleaner (the actual actor while impersonating) and
 * this job, so a tick never carries to another job or person. Cleared once the
 * job starts. The server's start gate stays authoritative: this only restores
 * what the cleaner ticked on this screen.
 */
export type StartGateTicks = { propertyCodeConfirmed: boolean; laundryBagConfirmed: boolean };

type SessionStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const PREFIX = "sneek:start-gate:v1:";

export function startGateStorageKey(draftIdentity: string): string {
  return `${PREFIX}${draftIdentity}`;
}

export function readStartGateTicks(store: SessionStore | null, draftIdentity: string): StartGateTicks {
  const none: StartGateTicks = { propertyCodeConfirmed: false, laundryBagConfirmed: false };
  if (!store || !draftIdentity) return none;
  try {
    const raw = store.getItem(startGateStorageKey(draftIdentity));
    if (!raw) return none;
    const parsed = JSON.parse(raw) as Partial<StartGateTicks> | null;
    return {
      propertyCodeConfirmed: parsed?.propertyCodeConfirmed === true,
      laundryBagConfirmed: parsed?.laundryBagConfirmed === true,
    };
  } catch {
    return none;
  }
}

export function writeStartGateTicks(store: SessionStore | null, draftIdentity: string, ticks: StartGateTicks): void {
  if (!store || !draftIdentity) return;
  try {
    if (!ticks.propertyCodeConfirmed && !ticks.laundryBagConfirmed) {
      store.removeItem(startGateStorageKey(draftIdentity));
      return;
    }
    store.setItem(startGateStorageKey(draftIdentity), JSON.stringify(ticks));
  } catch {
    // Storage blocked or full: the ticks simply do not survive a reload.
  }
}

export function clearStartGateTicks(store: SessionStore | null, draftIdentity: string): void {
  if (!store || !draftIdentity) return;
  try {
    store.removeItem(startGateStorageKey(draftIdentity));
  } catch {
    // Nothing to clear.
  }
}

export function browserSessionStore(): SessionStore | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}
