/**
 * A CLIENT'S OWN MAINTENANCE WORKERS (security review 2026-12-14).
 *
 * Owner decision: "Clients see only their own workers; new ones wait for
 * office approval."
 *
 *   OWN — a MaintenanceWorker is a client's when someone acting for that client
 *         added it: `createdBy` is one of the client's logins, or a VA login on
 *         one of the client's teams. There is no client column on the worker;
 *         the creator is the only link, so the office's own trades (created by
 *         staff) are never in a client's directory. A client still hands an
 *         item to the office ("route to admin") for anyone else.
 *
 *   WAITING — a portal login a client asks for is created switched off and
 *         marked waiting (lib/auth/signup-approval.ts, source
 *         CLIENT_MAINTENANCE_WORKER). An administrator approves it in People by
 *         switching it on, which sends the set-password invitation
 *         (lib/auth/approval-follow-up.ts). Until then it cannot sign in and
 *         cannot be assigned work.
 *
 * Before this, GET /api/maintenance/workers returned every active worker in the
 * business to any signed-in user, and a client-created login was active at once.
 */
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { awaitingApprovalKey, readAwaitingApprovals } from "@/lib/auth/signup-approval";

export const WORKER_WAITING_FOR_APPROVAL_MESSAGE =
  "This maintenance person is waiting for office approval and cannot be assigned yet.";
export const WORKER_NOT_YOURS_MESSAGE = "Choose one of your own maintenance people, or send the item to the office.";
export const WORKER_LOGIN_SWITCHED_OFF_MESSAGE =
  "This maintenance person's login is switched off. Switch it on in People before assigning work.";

/** Prisma filter: the workers this client's people added. */
export function clientWorkerScopeWhere(clientId: string): Prisma.MaintenanceWorkerWhereInput {
  return {
    OR: [
      { createdBy: { clientId } },
      { createdBy: { vaTeam: { clientId } } },
    ],
  };
}

/**
 * Portal-login state of a worker, as a client sees it.
 *   NO_LOGIN            — a contact record only.
 *   ACTIVE              — has a login that is switched on.
 *   WAITING_FOR_OFFICE  — has a login waiting for office approval.
 *   SWITCHED_OFF        — has a login the office switched off.
 */
export type WorkerLoginState = "NO_LOGIN" | "ACTIVE" | "WAITING_FOR_OFFICE" | "SWITCHED_OFF";

export function workerLoginState(
  worker: { userId: string | null; user: { isActive: boolean } | null },
  waitingUserIds: ReadonlySet<string>,
): WorkerLoginState {
  if (!worker.userId || !worker.user) return "NO_LOGIN";
  if (waitingUserIds.has(worker.userId)) return "WAITING_FOR_OFFICE";
  return worker.user.isActive ? "ACTIVE" : "SWITCHED_OFF";
}

/** What a client may pick: not a login waiting for approval or switched off. */
export function workerAssignable(state: WorkerLoginState): boolean {
  return state === "NO_LOGIN" || state === "ACTIVE";
}

export type ClientDirectoryWorker = {
  id: string;
  name: string;
  trade: string | null;
  company: string | null;
  isPermanent: boolean;
  loginState: WorkerLoginState;
  assignable: boolean;
};

/** The client's own active workers, safe projection (no contact details). */
export async function listClientWorkers(clientId: string): Promise<ClientDirectoryWorker[]> {
  const workers = await db.maintenanceWorker.findMany({
    where: { isActive: true, ...clientWorkerScopeWhere(clientId) },
    orderBy: [{ isPermanent: "desc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      trade: true,
      company: true,
      isPermanent: true,
      userId: true,
      user: { select: { isActive: true } },
    },
  });
  const waiting = await readAwaitingApprovals(workers.map((w) => w.userId).filter((id): id is string => Boolean(id)));
  const waitingIds = new Set(waiting.keys());
  return workers.map((worker) => {
    const loginState = workerLoginState(worker, waitingIds);
    return {
      id: worker.id,
      name: worker.name,
      trade: worker.trade,
      company: worker.company,
      isPermanent: worker.isPermanent,
      loginState,
      assignable: workerAssignable(loginState),
    };
  });
}

export type WorkerAssignRefusal = { status: 403 | 404 | 409; message: string };

/**
 * Whether `workerId` may be assigned an item. For a client (`clientId` set) the
 * worker must also be one of theirs. Null means allowed.
 */
export async function workerAssignRefusal(workerId: string, clientId: string | null): Promise<WorkerAssignRefusal | null> {
  const worker = await db.maintenanceWorker.findFirst({
    where: { id: workerId, ...(clientId ? clientWorkerScopeWhere(clientId) : {}) },
    select: { id: true, isActive: true, userId: true, user: { select: { isActive: true } } },
  });
  if (!worker) return clientId ? { status: 403, message: WORKER_NOT_YOURS_MESSAGE } : { status: 404, message: "Maintenance worker not found." };
  if (!worker.isActive) return { status: 409, message: "This maintenance person is no longer active." };
  const waiting = worker.userId ? await readAwaitingApprovals([worker.userId]) : new Map();
  const state = workerLoginState(worker, new Set(waiting.keys()));
  if (state === "WAITING_FOR_OFFICE") return { status: 409, message: WORKER_WAITING_FOR_APPROVAL_MESSAGE };
  // A client may not hand work to a login the office switched off; the office
  // keeps its existing choice (a switched-off login can still be a contact).
  if (state === "SWITCHED_OFF" && clientId) return { status: 409, message: WORKER_LOGIN_SWITCHED_OFF_MESSAGE };
  return null;
}

type WorkerApprovalReader = Pick<Prisma.TransactionClient, "maintenanceWorker" | "appSetting">;

/**
 * Inside the assignment transaction, for EVERY caller (client, office, bulk):
 * a worker whose login waits for office approval cannot be given work yet.
 */
export async function assertWorkerNotWaitingForApproval(tx: WorkerApprovalReader, workerId: string): Promise<void> {
  const worker = await tx.maintenanceWorker.findUnique({ where: { id: workerId }, select: { userId: true } });
  if (!worker?.userId) return;
  const waiting = await tx.appSetting.findUnique({ where: { key: awaitingApprovalKey(worker.userId) }, select: { key: true } });
  if (waiting) throw new Error(WORKER_WAITING_FOR_APPROVAL_MESSAGE);
}
