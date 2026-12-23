// SCHEDULE FREQUENCIES — reduced during the May 2026 CPU overload.
// To restore tighter cadence after diagnosing the runaway, edit the cron
// expressions below. See docs/ops/vps-triage.md for the bisect playbook.

/**
 * pg-boss worker entry point.
 * Run with: tsx --tsconfig tsconfig.scripts.json workers/boss.ts
 *
 * Safety guarantees added in fix(perf):
 *  - Every handler is wrapped in `safeWork()` so a throwing job does NOT
 *    crash the worker process and does NOT spin pg-boss into a fast retry
 *    loop. Errors are logged with the job name.
 *  - Each handler has a hard timeout (default 10 min). A hung job (e.g.
 *    iCal fetch stuck on a TCP read) is aborted so the next tick can run.
 *  - iCal fetch internally has a 15s per-feed timeout (see lib/ical/sync.ts).
 */

import PgBoss from "pg-boss";
import { toZonedTime } from "date-fns-tz";
import { db } from "@/lib/db";
import { syncAllIcal } from "@/lib/ical/sync";
import { autoApprovePendingClientJobTasks } from "@/lib/job-tasks/service";
import { sendStaleCaseFollowUps } from "@/lib/cases/follow-up";
import { buildLaundryPlanDraft } from "@/lib/laundry/planner";
import { logger } from "@/lib/logger";
import { sendDailyOpsBriefing } from "@/lib/ops/daily-briefing";
import { dispatchJobFollowUp } from "@/lib/ops/follow-up-sequences";
import { dispatchJobReminders } from "@/lib/ops/reminders";
import { sendAdminAttentionSummary } from "@/lib/ops/admin-attention-summary";
import { generateRecurringJobs } from "@/lib/ops/recurring";
import { runSafetyCheckinAlerts } from "@/lib/ops/safety-checkins";
import { runSlaEscalation } from "@/lib/ops/sla";
import { sendStockAlerts } from "@/lib/ops/stock-alerts";
import { dispatchPropertyCare } from "@/lib/property-care/service";
import { dispatchUrgentStockReminders } from "@/lib/inventory/urgent-stock";
import { expireAgentRequests } from "@/lib/agents/action-requests";
import { sweepTestedAsNotices } from "@/lib/auth/tested-as-notice";
import { dispatchTomorrowPrepSummaries } from "@/lib/ops/tomorrow-prep";
import { dispatchScheduledEmailCampaigns } from "@/lib/marketing/email-campaigns";
import { refreshGoogleReviewsCache } from "@/lib/public-site/google-reviews";
import { generateJobReport } from "@/lib/reports/generator";
import { getAppSettings } from "@/lib/settings";
import { dispatchScheduledWorkforcePosts, runCredentialExpiryCheck, runDocumentExpiryCheck, runRecognitionCheck } from "@/lib/workforce/service";
import { dispatchClientPostJobAutomationRule } from "@/lib/notifications/client-automation";
import { runAccountabilityNightly } from "@/lib/accountability/streaks";
// ── The eight that only ever ran on the fallback ───────────────────────────
// Each of these was registered in lib/ops/web-scheduler.ts and NOWHERE ELSE.
// That scheduler stands down the moment a dedicated worker is detected, so on
// every deployment running this file — the preferred setup — none of them have
// ever fired. See the block at the end of main().
import { dispatchCleanerDayReminders } from "@/lib/ops/cleaner-day-reminders";
import { sendPendingPayApprovalReminders } from "@/lib/ops/pending-pay-approval-reminders";
import { sweepStaleEnRouteJobs } from "@/lib/ops/stale-en-route";
import { autoPauseStaleJobs } from "@/lib/ops/auto-pause";
import { dispatchUnfinishedJobPushReminders } from "@/lib/ops/unfinished-reminders";
import { dispatchLaundryDriverNudges } from "@/lib/laundry/reminders";
import { runMissedClockInSweep } from "@/lib/ops/missed-clock-in-sweep";
import { createWorkerGuard } from "@/lib/ops/worker-guard";
import { isBetaSite } from "@/lib/site/beta";

const TZ = "Australia/Sydney";

/**
 * The live scheduling-rule thresholds for a sweep (lib/scheduling-rules). Fails
 * closed: when the rules are unavailable the sweep does not run and the
 * handler records the reason (getRecentWorkerFailures / the job-run history).
 */
async function liveRunTimeRules() {
  const [{ loadSchedulingRuleBook }, { runTimeRulesFrom }] = await Promise.all([
    import("@/lib/scheduling-rules/store"),
    import("@/lib/scheduling-rules/values"),
  ]);
  return runTimeRulesFrom((await loadSchedulingRuleBook()).live.values);
}
const DATABASE_URL = process.env.DATABASE_URL!;

const DEFAULT_HANDLER_TIMEOUT_MS = 10 * 60_000;

/**
 * Env-driven kill switches.
 *
 * `SNEEK_WORKERS_DISABLED=true` — bail out of `main()` immediately. Use
 * this on the web container so the web process never accidentally spawns
 * pg-boss listeners.
 *
 * `SNEEK_DISABLED_JOBS=ical-sync,reminder-dispatch,…` — comma-separated
 * job names to skip when registering schedules. Lets ops disable a
 * suspect job without redeploying code. See docs/ops/vps-triage.md.
 */
const DISABLED_JOBS = new Set(
  (process.env.SNEEK_DISABLED_JOBS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);
// Optional narrow deployment scope. An empty value preserves the full worker;
// the existing disabled list and master switches always take precedence.
const ENABLED_JOBS = new Set(
  (process.env.SNEEK_ENABLED_JOBS || "").split(",").map((name) => name.trim()).filter(Boolean),
);
const registeredJobs = new Set<string>();

function jobEnabled(name: string): boolean {
  if (ENABLED_JOBS.size > 0 && !ENABLED_JOBS.has(name)) return false;
  if (DISABLED_JOBS.has(name)) {
    logger.warn({ jobName: name }, `[boss] Skipping ${name} — disabled via SNEEK_DISABLED_JOBS`);
    return false;
  }
  registeredJobs.add(name);
  return true;
}

/**
 * Recent worker failures — kept in-process so /admin/system/diagnostics can
 * surface them without a separate DB table. Capped at 50 entries.
 */
type WorkerFailure = { jobName: string; at: string; error: string };
const globalRef = globalThis as unknown as { __sneekWorkerFailures?: WorkerFailure[] };
if (!globalRef.__sneekWorkerFailures) globalRef.__sneekWorkerFailures = [];
const failures = globalRef.__sneekWorkerFailures;

export function getRecentWorkerFailures(): WorkerFailure[] {
  return failures.slice(-20).reverse();
}

function recordFailure(jobName: string, err: unknown) {
  const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  failures.push({ jobName, at: new Date().toISOString(), error: message });
  if (failures.length > 50) failures.splice(0, failures.length - 50);
}

/**
 * Per-job runtime history — lets /admin/system/diagnostics surface which
 * job is burning CPU.  Kept in-process (no DB write) so it has zero
 * overhead. Capped at 200 entries; the diagnostics endpoint filters to
 * the last hour and aggregates by job name.
 *
 * NOTE: this lives on `globalThis` so the same process can both run
 * pg-boss and serve the diagnostics route. If workers run in a SEPARATE
 * container from the web app (the recommended topology — see
 * docs/ops/vps-triage.md §10), the diagnostics page on the web container
 * will NOT see worker stats. In that case check the worker container's
 * logs directly.
 */
type JobRun = { name: string; ok: boolean; durationMs: number; error?: string; skipped?: boolean; finishedAt: number };
const RUN_HISTORY_LIMIT = 200;
const globalRunsRef = globalThis as unknown as { __sneekJobRuns?: JobRun[] };
if (!globalRunsRef.__sneekJobRuns) globalRunsRef.__sneekJobRuns = [];
const jobRuns = globalRunsRef.__sneekJobRuns;

function recordJobRun(run: Omit<JobRun, "finishedAt">) {
  jobRuns.push({ ...run, finishedAt: Date.now() });
  if (jobRuns.length > RUN_HISTORY_LIMIT) jobRuns.splice(0, jobRuns.length - RUN_HISTORY_LIMIT);
}

export function getRecentJobRuns(): JobRun[] {
  return jobRuns.slice();
}

/**
 * Wrap a pg-boss handler (lib/ops/worker-guard.ts) so:
 *  - it cannot crash the worker process and is never retried by pg-boss
 *  - it cannot hold the worker longer than `timeoutMs`; the next tick of the
 *    same job is skipped while an earlier run is still going
 *  - failures are logged AND recorded in `recentFailures` for the diagnostics
 *    page, and administrators are told once when a job keeps failing.
 */
const workerGuard = createWorkerGuard({
  log: logger,
  recordRun: (run) => recordJobRun(run),
  recordFailure,
  raiseFailure: async (jobName, count, message) => {
    const { raiseWorkerFailure } = await import("@/lib/notifications/safeguards/alerts");
    return raiseWorkerFailure(jobName, count, message);
  },
  resolveFailure: async (jobName) => {
    const { resolveWorkerFailure } = await import("@/lib/notifications/safeguards/alerts");
    return resolveWorkerFailure(jobName);
  },
});

function safeHandler<T>(
  jobName: string,
  handler: (job?: { data: T }) => Promise<unknown>,
  timeoutMs = DEFAULT_HANDLER_TIMEOUT_MS,
) {
  return workerGuard.safeHandler<T>(jobName, handler, timeoutMs);
}

async function main() {
  // A beta site runs no automation, whatever else is set (brief feature 2).
  if (isBetaSite()) {
    console.warn("[boss] Beta site (SNEEK_SITE_MODE=beta): the automation worker does not run here.");
    process.exit(0);
  }
  // EMERGENCY (May 2026): Workers are OPT-IN by default. The default
  // behaviour on any new deploy is the worker process exits immediately.
  // Set SNEEK_WORKERS_ENABLED=true on the worker container to actually
  // run pg-boss listeners. This guarantees no scheduled job activity
  // until ops explicitly turns it back on. See docs/ops/vps-triage.md §11.
  if (process.env.SNEEK_WORKERS_ENABLED !== "true") {
    console.warn(
      "[boss] Workers DISABLED by default. Set SNEEK_WORKERS_ENABLED=true on the worker container to enable. " +
      "This is the emergency CPU-overload safe default.",
    );
    process.exit(0);
  }

  // Pre-existing master kill-switch. Lets ops force-disable workers
  // even when SNEEK_WORKERS_ENABLED=true (e.g. on the web container so
  // a single image can serve both roles without the web process ever
  // spawning pg-boss listeners by accident).
  if (process.env.SNEEK_WORKERS_DISABLED === "true") {
    logger.warn("[boss] Workers explicitly disabled via SNEEK_WORKERS_DISABLED — exiting.");
    process.exit(0);
  }

  const boss = new PgBoss(DATABASE_URL);

  boss.on("error", (err) => logger.error({ err }, "pg-boss error"));

  await boss.start();
  logger.info("pg-boss started");

  if (jobEnabled("ical-sync")) {
    // Hourly: a same-day booking must reach the schedule well before its
    // turnover. Unchanged feeds answer with a cheap conditional response, each
    // feed has a 15s deadline, and at most four are fetched at a time.
    await boss.schedule("ical-sync", "0 * * * *", {}, { tz: TZ });
    await boss.work("ical-sync", safeHandler("ical-sync", async () => {
      logger.info("Running iCal sync");
      await syncAllIcal();
    }));
  }

  if (jobEnabled("reminder-dispatch")) {
    await boss.schedule("reminder-dispatch", "*/30 * * * *", {}, { tz: TZ });
    await boss.work<{ jobId?: string }>("reminder-dispatch", safeHandler("reminder-dispatch", async () => {
      await dispatchJobReminders({ reminderType: "ALL" });
    }));
  }

  if (jobEnabled("job-task-auto-approve")) {
    await boss.schedule("job-task-auto-approve", "0 * * * *", {}, { tz: TZ });
    await boss.work("job-task-auto-approve", safeHandler("job-task-auto-approve", async () => {
      await autoApprovePendingClientJobTasks(new Date());
    }));
  }

  if (jobEnabled("mobile-notification-dispatch")) {
    await boss.schedule("mobile-notification-dispatch", "* * * * *", {}, { tz: TZ });
    await boss.work("mobile-notification-dispatch", safeHandler("mobile-notification-dispatch", async () => {
      const { dispatchMobileOutbox } = await import("@/lib/notifications/mobile-outbox");
      await dispatchMobileOutbox();
    }));
  }

  if (jobEnabled("submission-followup-dispatch")) {
    await boss.schedule("submission-followup-dispatch", "*/5 * * * *", {}, { tz: TZ });
    await boss.work("submission-followup-dispatch", safeHandler("submission-followup-dispatch", async () => {
      const { processSubmissionFollowups } = await import("@/lib/cleaner/submission-followups");
      await processSubmissionFollowups();
    }));
  }

  if (jobEnabled("qa-report-followup-dispatch")) {
    await boss.schedule("qa-report-followup-dispatch", "*/5 * * * *", {}, { tz: TZ });
    await boss.work("qa-report-followup-dispatch", safeHandler("qa-report-followup-dispatch", async () => {
      const { processQaReportFollowups } = await import("@/lib/qa/report-followups");
      await processQaReportFollowups();
    }));
  }

  if (jobEnabled("notification-intent-dispatch")) {
    await boss.schedule("notification-intent-dispatch", "*/5 * * * *", {}, { tz: TZ });
    await boss.work("notification-intent-dispatch", safeHandler("notification-intent-dispatch", async () => {
      const { dispatchNotificationIntents } = await import("@/lib/notifications/intent-store");
      await dispatchNotificationIntents(new Date());
    }));
  }

  // Sending safeguards (2026-11-15): release messages held over quiet hours
  // once, expire stale holds, keep the event log to 35 days, and the daily
  // inbox line to administrators when something was not sent.
  if (jobEnabled("notification-safeguards")) {
    await boss.schedule("notification-safeguards", "*/10 * * * *", {}, { tz: TZ });
    await boss.work("notification-safeguards", safeHandler("notification-safeguards", async () => {
      const { runSafeguardsMaintenance } = await import("@/lib/notifications/safeguards/maintenance");
      const result = await runSafeguardsMaintenance(new Date());
      if (result.released || result.expired || result.digest) logger.info(result, "[safeguards] maintenance");
    }));
  }

  if (jobEnabled("case-follow-up")) {
    await boss.schedule("case-follow-up", "0 */4 * * *", {}, { tz: TZ });
    await boss.work("case-follow-up", safeHandler("case-follow-up", async () => {
      const result = await sendStaleCaseFollowUps(new Date());
      if (result.alertedCases > 0) {
        logger.warn({ ...result }, "Stale case follow-up alerts sent");
      }
    }));
  }

  if (jobEnabled("weekly-laundry-plan")) {
    await boss.schedule("weekly-laundry-plan", "0 9 * * 1", {}, { tz: TZ });
    await boss.work("weekly-laundry-plan", safeHandler("weekly-laundry-plan", async () => {
      logger.info("Preparing weekly laundry draft");
      const now = toZonedTime(new Date(), TZ);
      const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const draft = await buildLaundryPlanDraft(monday);
      logger.info(
        { count: draft.length },
        "Weekly laundry draft calculated. Manual approval in the admin laundry planner is required before tasks go live."
      );
    }));
  }

  if (jobEnabled("stock-alerts")) {
    await boss.schedule("stock-alerts", "0 */2 * * *", {}, { tz: TZ });
    await boss.work("stock-alerts", safeHandler("stock-alerts", async () => {
      await sendStockAlerts();
    }));
  }

  if (jobEnabled("property-care")) {
    await boss.schedule("property-care", "5 * * * *", {}, { tz: TZ });
    await boss.work("property-care", safeHandler("property-care", async () => { await dispatchPropertyCare(); }));
  }

  // Property devices (2026-11-20): hourly, off the hour. Polls Ring and Minut
  // when their interval (default 6 hours) has passed, evaluates every battery
  // device (hand-entered ones too), keeps charge tasks on the next available
  // clean and tells the cleaners once. Reads providers only.
  if (jobEnabled("property-devices")) {
    await boss.schedule("property-devices", "25 * * * *", {}, { tz: TZ });
    await boss.work("property-devices", safeHandler("property-devices", async () => {
      const { runPropertyDeviceChecks } = await import("@/lib/property-devices/sync");
      const summary = await runPropertyDeviceChecks();
      logger.info({ ...summary }, "[property-devices] done");
    }));
  }

  if (jobEnabled("urgent-stock-reminders")) {
    await boss.schedule("urgent-stock-reminders", "0 * * * *", {}, { tz: TZ });
    await boss.work("urgent-stock-reminders", safeHandler("urgent-stock-reminders", async () => {
      await dispatchUrgentStockReminders();
    }));
  }

  // QA 48-hour clock (pilot "QA fix reminders", 2026-11-28): one inbox
  // reminder at 36 h and one overdue alert at 48 h per open QA fix, to the
  // cleaner and the office. The pilot is decided inside the sweep; off = no reads.
  if (jobEnabled("qa-fix-reminders")) {
    await boss.schedule("qa-fix-reminders", "*/30 * * * *", {}, { tz: TZ });
    await boss.work("qa-fix-reminders", safeHandler("qa-fix-reminders", async () => {
      const { sweepQaFixReminders } = await import("@/lib/quality/fix-reminders");
      const result = await sweepQaFixReminders();
      if (result.notices || result.failed) logger.info(result, "[qa-fix-reminders] done");
      if (result.failed) throw new Error(`${result.failed} QA fix notice(s) could not be queued; the next run retries them`);
    }));
  }

  // Agent requests nobody decided within their time (24 h) become EXPIRED.
  if (jobEnabled("agent-request-expiry")) {
    await boss.schedule("agent-request-expiry", "10 * * * *", {}, { tz: TZ });
    await boss.work("agent-request-expiry", safeHandler("agent-request-expiry", async () => {
      const result = await expireAgentRequests();
      if (result.expired > 0) logger.info(result, "Agent requests expired");
    }));
  }

  // Full-access "Test as" sessions that ended by themselves: tell the person
  // once, in their inbox (owner default, pending owner confirmation).
  if (jobEnabled("test-as-notices")) {
    await boss.schedule("test-as-notices", "*/15 * * * *", {}, { tz: TZ });
    await boss.work("test-as-notices", safeHandler("test-as-notices", async () => {
      const result = await sweepTestedAsNotices();
      if (result.sent > 0) logger.info(result, "Tested-as notices queued");
    }));
  }

  if (jobEnabled("admin-attention-summary")) {
    await boss.schedule("admin-attention-summary", "0 * * * *", {}, { tz: TZ });
    await boss.work("admin-attention-summary", safeHandler("admin-attention-summary", async () => {
      const result = await sendAdminAttentionSummary({ now: new Date() });
      if (result.skipped?.length) return;
      logger.info({ ...result }, "Admin attention summary sent");
    }));
  }

  if (jobEnabled("tomorrow-prep-dispatch")) {
    await boss.schedule("tomorrow-prep-dispatch", "0 */2 * * *", {}, { tz: TZ });
    await boss.work("tomorrow-prep-dispatch", safeHandler("tomorrow-prep-dispatch", async () => {
      const result = await dispatchTomorrowPrepSummaries(new Date());
      if ("skipped" in result) return;
      logger.info({ ...result }, "Tomorrow prep summaries sent");
    }));
  }

  if (jobEnabled("workforce-post-dispatch")) {
    await boss.schedule("workforce-post-dispatch", "0 * * * *", {}, { tz: TZ });
    await boss.work("workforce-post-dispatch", safeHandler("workforce-post-dispatch", async () => {
      const result = await dispatchScheduledWorkforcePosts(new Date());
      if (result.dispatched > 0) {
        logger.info({ ...result }, "Scheduled workforce posts dispatched");
      }
    }));
  }

  if (jobEnabled("email-campaign-dispatch")) {
    await boss.schedule("email-campaign-dispatch", "*/5 * * * *", {}, { tz: TZ });
    await boss.work("email-campaign-dispatch", safeHandler("email-campaign-dispatch", async () => {
      const result = await dispatchScheduledEmailCampaigns(new Date());
      if (result.campaigns > 0) {
        logger.info({ ...result }, "Scheduled email campaigns dispatched");
      }
    }));
  }

  // Marketing engine v1 — multi-channel campaign dispatcher
  if (jobEnabled("marketing-campaign-dispatch")) {
    await boss.schedule("marketing-campaign-dispatch", "*/5 * * * *", {}, { tz: TZ });
    await boss.work("marketing-campaign-dispatch", safeHandler("marketing-campaign-dispatch", async () => {
      const { dispatchDueCampaigns } = await import("@/lib/marketing/campaign-sender");
      const result = await dispatchDueCampaigns(new Date());
      if (result.dispatched > 0) {
        logger.info({ ...result }, "Marketing campaigns dispatched");
      }
    }));
  }

  if (jobEnabled("sla-escalation")) {
    await boss.schedule("sla-escalation", "0 * * * *", {}, { tz: TZ });
    await boss.work("sla-escalation", safeHandler("sla-escalation", async () => {
      const result = await runSlaEscalation(new Date());
      if (result.warned > 0 || result.escalated > 0) {
        logger.warn({ ...result }, "SLA escalation run");
      }
    }));
  }

  if (jobEnabled("safety-checkin-alerts")) {
    await boss.schedule("safety-checkin-alerts", "*/30 * * * *", {}, { tz: TZ });
    await boss.work("safety-checkin-alerts", safeHandler("safety-checkin-alerts", async () => {
      const result = await runSafetyCheckinAlerts(new Date());
      if (result.alerted > 0) {
        logger.warn({ ...result }, "Safety check-in alerts sent");
      }
    }));
  }

  if (jobEnabled("recurring-job-generate")) {
    await boss.schedule("recurring-job-generate", "5 3 * * *", {}, { tz: TZ });
    await boss.work("recurring-job-generate", safeHandler("recurring-job-generate", async () => {
      const settings = await getAppSettings();
      if (!settings.recurringJobs.enabled) return;
      const startDate = new Date().toISOString().slice(0, 10);
      const endDate = new Date(Date.now() + settings.recurringJobs.lookaheadDays * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      const result = await generateRecurringJobs({ startDate, endDate });
      if (result.created > 0) {
        logger.info({ ...result, startDate, endDate }, "Recurring jobs generated");
      }
    }));
  }

  if (jobEnabled("document-expiry-check")) {
    await boss.schedule("document-expiry-check", "0 8 * * 1", {}, { tz: TZ });
    await boss.work("document-expiry-check", safeHandler("document-expiry-check", async () => {
      const result = await runDocumentExpiryCheck(new Date());
      if (result.warned > 0 || result.expired > 0) {
        logger.info({ ...result }, "Staff document expiry check completed");
      }
    }));
  }

  // Owner scheduling queue only: no dated Job, assignment, charge or client notice.
  if (jobEnabled("deep-clean-planning")) {
    await boss.schedule("deep-clean-planning", "15 8 * * *", {}, { tz: TZ });
    await boss.work("deep-clean-planning", safeHandler("deep-clean-planning", async () => {
      const { planDueDeepCleanDrafts } = await import("@/lib/properties/deep-clean-planning");
      const now = new Date();
      let cursor: string | undefined;
      do {
        const result = await planDueDeepCleanDrafts({ now, ...(cursor ? { cursor } : {}) });
        if (result.created || result.invalid || result.errors) logger.info(result, "[deep-clean-planning] owner review queue updated");
        cursor = result.nextCursor ?? undefined;
      } while (cursor);
      // One inbox notice to administrators per proposal that came due (2026-11-16).
      const { remindDueDeepCleanProposals } = await import("@/lib/properties/deep-clean-reminder");
      const reminders = await remindDueDeepCleanProposals({ now });
      if (reminders.sent || reminders.failed) logger.info(reminders, "[deep-clean-planning] due reminders");
      if (reminders.failed) throw new Error(`${reminders.failed} deep-clean due reminder(s) could not be sent`);
    }));
  }

  // Daily auto-invoice generation
  if (jobEnabled("daily-invoice-generation")) {
    await boss.schedule("daily-invoice-generation", "0 8 * * *", {}, { tz: TZ });
    await boss.work("daily-invoice-generation", safeHandler("daily-invoice-generation", async () => {
      const { listUsersDueForInvoicing } = await import("@/lib/finance/cadence");
      const { generateInvoiceForUser } = await import("@/lib/finance/auto-invoice");
      const now = new Date();
      const due = await listUsersDueForInvoicing(now);
      if (due.length === 0) return;
      logger.info({ count: due.length }, "[daily-invoice-generation] users due");
      let generated = 0;
      for (const u of due) {
        try {
          const result = await generateInvoiceForUser(u.userId, { cadence: u.cadence, now });
          if (result.invoiceId) generated++;
        } catch (err) {
          logger.error({ err, userId: u.userId }, "[daily-invoice-generation] failed");
        }
      }
      logger.info({ due: due.length, generated }, "[daily-invoice-generation] complete");
    }));
  }

  // Hourly Xero status and payment pull for client invoices (owner decision
  // 2026-11-11: a payment seen in Xero is recorded automatically). Off the
  // hour so it does not join the :00 cluster. A no-op, logged, when Xero is
  // not connected.
  if (jobEnabled("xero-invoice-sync")) {
    await boss.schedule("xero-invoice-sync", "20 * * * *", {}, { tz: TZ });
    await boss.work("xero-invoice-sync", safeHandler("xero-invoice-sync", async () => {
      const { runScheduledXeroSync } = await import("@/lib/billing/client-invoice-xero-sync");
      await runScheduledXeroSync();
    }));
  }

  // Daily Xero keep-alive (2026-11-15): renews the sign-in so an idle
  // connection never reaches Xero's 60-day unused refresh-token expiry, checks
  // the organisation is still connected, and retries an unsent reconnect
  // notice. Never pushes or reads financial documents.
  if (jobEnabled("xero-token-keepalive")) {
    await boss.schedule("xero-token-keepalive", "47 3 * * *", {}, { tz: TZ });
    await boss.work("xero-token-keepalive", safeHandler("xero-token-keepalive", async () => {
      const { runXeroKeepAlive } = await import("@/lib/xero/keepalive");
      const result = await runXeroKeepAlive();
      logger.info({ ...result }, "[xero-token-keepalive] done");
    }));
  }

  // Monthly Insights email (owner decision 2026-11-11). Checks hourly, off the
  // hour; sends the previous month's summary once the configured day and hour
  // (organisation timezone) is reached. Off by default; a stored marker per
  // month means a restart or a second worker never sends twice.
  if (jobEnabled("insights-monthly-email")) {
    await boss.schedule("insights-monthly-email", "35 * * * *", {}, { tz: TZ });
    await boss.work("insights-monthly-email", safeHandler("insights-monthly-email", async () => {
      const { runMonthlyInsightsEmail } = await import("@/lib/insights/monthly-email");
      const result = await runMonthlyInsightsEmail();
      if (result.status === "sent") logger.info({ month: result.month, outcomes: result.outcomes.length, skipped: result.skippedRecipients.length }, "[insights-monthly-email] sent");
    }));
  }

  if (jobEnabled("recognition-check")) {
    await boss.schedule("recognition-check", "0 9 * * 0", {}, { tz: TZ });
    await boss.work("recognition-check", safeHandler("recognition-check", async () => {
      const result = await runRecognitionCheck(new Date());
      if (result.created > 0) {
        logger.info({ ...result }, "Automatic staff recognitions awarded");
      }
    }));
  }

  // Accountability nightly — quality-streak + monthly-ranking bonus proposals.
  // Offset to 20:30 so it doesn't pile onto the 03:00/07:00/08:00 nightly cluster.
  // All output is PENDING pay-adjustment proposals (manager approves before payroll).
  if (jobEnabled("accountability-nightly")) {
    await boss.schedule("accountability-nightly", "30 20 * * *", {}, { tz: TZ });
    await boss.work("accountability-nightly", safeHandler("accountability-nightly", async () => {
      const result = await runAccountabilityNightly({ now: new Date() });
      if (result.streakProposals > 0 || result.monthlyProposals > 0) {
        logger.info({ ...result }, "Accountability bonus proposals created");
      }
    }));
  }

  // On-demand jobs (pushed by API handlers / other jobs — no cron schedule).
  // Honour SNEEK_DISABLED_JOBS so ops can stop the worker from processing
  // them entirely if a handler is the offender.
  if (jobEnabled("report-generate")) {
    await boss.work<{ jobId: string }>("report-generate", safeHandler<{ jobId: string }>("report-generate", async (job) => {
      if (!job?.data?.jobId) return;
      logger.info({ jobId: job.data.jobId }, "Generating report");
      await generateJobReport(job.data.jobId);
    }));
  }

  if (jobEnabled("post-job-followup")) {
    await boss.work<{ jobId: string; ruleId: string }>("post-job-followup", safeHandler<{ jobId: string; ruleId: string }>("post-job-followup", async (job) => {
      if (!job?.data?.jobId || !job?.data?.ruleId) return;
      await dispatchClientPostJobAutomationRule({ jobId: job.data.jobId, ruleId: job.data.ruleId });
    }));
  }

  if (jobEnabled("daily-ops-briefing")) {
    await boss.schedule("daily-ops-briefing", "0 7 * * *", {}, { tz: TZ });
    await boss.work("daily-ops-briefing", safeHandler("daily-ops-briefing", async () => {
      const result = await sendDailyOpsBriefing(new Date());
      if ((result.sent ?? 0) > 0) {
        logger.info({ ...result }, "Daily ops briefing sent");
      }
    }));
  }

  if (jobEnabled("follow-up-1d")) {
    await boss.work<{ jobId: string }>("follow-up-1d", safeHandler<{ jobId: string }>("follow-up-1d", async (job) => {
      if (!job?.data?.jobId) return;
      await dispatchJobFollowUp(job.data.jobId, "1d");
    }));
  }
  if (jobEnabled("follow-up-3d")) {
    await boss.work<{ jobId: string }>("follow-up-3d", safeHandler<{ jobId: string }>("follow-up-3d", async (job) => {
      if (!job?.data?.jobId) return;
      await dispatchJobFollowUp(job.data.jobId, "3d");
    }));
  }
  if (jobEnabled("follow-up-14d")) {
    await boss.work<{ jobId: string }>("follow-up-14d", safeHandler<{ jobId: string }>("follow-up-14d", async (job) => {
      if (!job?.data?.jobId) return;
      await dispatchJobFollowUp(job.data.jobId, "14d");
    }));
  }

  if (jobEnabled("google-reviews-refresh")) {
    await boss.schedule("google-reviews-refresh", "0 3 * * *", {}, { tz: TZ });
    await boss.work("google-reviews-refresh", safeHandler("google-reviews-refresh", async () => {
      const payload = await refreshGoogleReviewsCache();
      if (payload) {
        logger.info({ updatedAt: payload.updatedAt, reviews: payload.reviews.length }, "Google reviews cache refreshed");
      }
    }));
  }

  // Clean up stale location pings (keep 7 days)
  if (jobEnabled("location-pings-cleanup")) {
    await boss.schedule("location-pings-cleanup", "0 3 * * *", {}, { tz: TZ });
    await boss.work("location-pings-cleanup", safeHandler("location-pings-cleanup", async () => {
      const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const result = await db.cleanerLocationPing.deleteMany({
        where: { timestamp: { lt: cutoff } },
      });
      if (result.count > 0) {
        logger.info({ deleted: result.count }, "Old location pings cleaned up");
      }
      // Maintenance visit breadcrumbs follow the same 7-day retention (they
      // had none and were kept forever; live location 2026-11).
      const maintenance = await db.maintenanceLocationPing.deleteMany({ where: { createdAt: { lt: cutoff } } });
      if (maintenance.count > 0) {
        logger.info({ deleted: maintenance.count }, "Old maintenance location pings cleaned up");
      }
    }));
  }

  // ── THE EIGHT THAT NEVER RAN ─────────────────────────────────────────────
  //
  // Every job below was registered ONLY in lib/ops/web-scheduler.ts. That
  // scheduler exists as a fallback for a web-only container and it stands
  // itself down the moment `isDedicatedWorkerActive()` sees a pg-boss schedule
  // — which is exactly what this file creates. So on any deployment running
  // this worker, and that is the preferred deployment, none of these have
  // fired since the day they were written.
  //
  // The failure was silent in the worst way: the code existed, it was tested,
  // it was documented as shipped, and the only symptom was an absence — a
  // reminder nobody got, a sweep nobody noticed not happening.
  //
  // Crons here match the Sydney hour each job is pinned to in the fallback.
  // The pg-boss server runs on the same clock as the app; where a job is
  // interval-based rather than hour-pinned, the cron approximates its cadence.

  if (jobEnabled("cleaner-day-reminder")) {
    await boss.schedule("cleaner-day-reminder", "*/30 * * * *", {}, { tz: TZ });
    await boss.work("cleaner-day-reminder", safeHandler("cleaner-day-reminder", async () => {
      // The dispatcher gates on 6AM / within-2h and de-dupes internally, so
      // running every half hour fires once per cleaner per job per day.
      await dispatchCleanerDayReminders(new Date(), await liveRunTimeRules());
    }));
  }

  if (jobEnabled("auto-clockout-sweep")) {
    await boss.schedule("auto-clockout-sweep", "*/5 * * * *", {}, { tz: TZ });
    await boss.work("auto-clockout-sweep", safeHandler("auto-clockout-sweep", async () => {
      const { autoClockOutStaleTimeLogsForUser } = await import("@/lib/time/auto-clockout");
      const users = await db.timeLog.findMany({ where: { stoppedAt: null }, distinct: ["userId"], select: { userId: true } });
      for (const user of users) await autoClockOutStaleTimeLogsForUser(user.userId);
    }));
  }

  if (jobEnabled("stale-en-route-sweep")) {
    await boss.schedule("stale-en-route-sweep", "*/30 * * * *", {}, { tz: TZ });
    await boss.work("stale-en-route-sweep", safeHandler("stale-en-route-sweep", async () => {
      await sweepStaleEnRouteJobs(new Date(), await liveRunTimeRules());
    }));
  }

  if (jobEnabled("auto-pause-stale-jobs")) {
    await boss.schedule("auto-pause-stale-jobs", "*/30 * * * *", {}, { tz: TZ });
    await boss.work("auto-pause-stale-jobs", safeHandler("auto-pause-stale-jobs", async () => {
      await autoPauseStaleJobs(new Date(), await liveRunTimeRules());
    }));
  }

  // THE CLOCK-IN FAILSAFE. Ten minutes, because its whole purpose is catching
  // somebody who is already on site and has forgotten — an hourly sweep would
  // find them halfway through the clean.
  if (jobEnabled("missed-clock-in-sweep")) {
    await boss.schedule("missed-clock-in-sweep", "*/10 * * * *", {}, { tz: TZ });
    await boss.work("missed-clock-in-sweep", safeHandler("missed-clock-in-sweep", async () => {
      await runMissedClockInSweep(new Date());
    }));
  }

  if (jobEnabled("pending-pay-approval-reminder")) {
    await boss.schedule("pending-pay-approval-reminder", "0 9 * * *", {}, { tz: TZ });
    await boss.work("pending-pay-approval-reminder", safeHandler("pending-pay-approval-reminder", async () => {
      await sendPendingPayApprovalReminders({ now: new Date() });
    }));
  }

  if (jobEnabled("unfinished-job-push-reminder")) {
    await boss.schedule("unfinished-job-push-reminder", "0 17 * * *", {}, { tz: TZ });
    await boss.work("unfinished-job-push-reminder", safeHandler("unfinished-job-push-reminder", async () => {
      await dispatchUnfinishedJobPushReminders(new Date());
    }));
  }

  if (jobEnabled("laundry-driver-nudge")) {
    await boss.schedule("laundry-driver-nudge", "0 15 * * *", {}, { tz: TZ });
    await boss.work("laundry-driver-nudge", safeHandler("laundry-driver-nudge", async () => {
      await dispatchLaundryDriverNudges(new Date(), await liveRunTimeRules());
    }));
  }

  // VISA, DRIVER LICENCE AND VEHICLE REGO. Weekly, an hour after the document
  // sweep so the two digests do not land together. This is the one the owner
  // asked for — a cleaner knows their own visa expires; the business finding
  // out before it rosters them onto work they may no longer do is the point.
  if (jobEnabled("credential-expiry-check")) {
    await boss.schedule("credential-expiry-check", "0 9 * * 1", {}, { tz: TZ });
    await boss.work("credential-expiry-check", safeHandler("credential-expiry-check", async () => {
      const result = await runCredentialExpiryCheck(new Date());
      if (result.flagged > 0 || result.expired > 0) {
        logger.info({ ...result }, "Credential expiry check completed");
      }
    }));
  }

  // These three use dynamic imports, exactly as the fallback does, to keep the
  // worker's startup cost where it already was.

  if (jobEnabled("timing-rule-reconcile")) {
    await boss.schedule("timing-rule-reconcile", "*/30 * * * *", {}, { tz: TZ });
    await boss.work("timing-rule-reconcile", safeHandler("timing-rule-reconcile", async () => {
      const { runTimingRuleReconcileIfPending } = await import("@/lib/ops/timing-rule-reconcile");
      await runTimingRuleReconcileIfPending(new Date());
    }));
  }

  // Closes out submitted jobs nobody inspected. Without it a clean sits in
  // QA_REVIEW indefinitely, which also holds up the cleaner being paid for it.
  // Queued AI work (Settings, AI connection tests): every minute, leased, polled by the screen.
  if (jobEnabled("ai-tasks")) {
    await boss.schedule("ai-tasks", "* * * * *", {}, { tz: TZ });
    await boss.work("ai-tasks", safeHandler("ai-tasks", async () => { const { processAiTaskQueue } = await import("@/lib/ai/provider/tasks"); await processAiTaskQueue(); }));
  }

  // Photo integrity facts (hashes, camera time) from stored photo bytes; deterministic, no AI.
  if (jobEnabled("media-integrity")) {
    await boss.schedule("media-integrity", "*/5 * * * *", {}, { tz: TZ });
    await boss.work("media-integrity", safeHandler("media-integrity", async () => { const { processPhotoIntegrityQueue } = await import("@/lib/media/photo-integrity-queue"); await processPhotoIntegrityQueue(); }));
  }

  // Background video compression (2026-12-03): every uploaded video is queued
  // (VideoCompression rows) and compressed here one at a time, never inside a
  // request. Single-flight: a tick is skipped while the previous run is still
  // encoding. Each run stops claiming after 50 minutes; each video has its own
  // time limit (6 s per second of video + 5 min), at most three attempts.
  if (jobEnabled("video-compression")) {
    await boss.schedule("video-compression", "* * * * *", {}, { tz: TZ });
    await boss.work("video-compression", safeHandler("video-compression", async () => {
      const { processVideoCompressionQueue } = await import("@/lib/media/video-compression-queue");
      await processVideoCompressionQueue();
    }, 13 * 60 * 60_000));
  }

  // Social post generator (2026-11-17): photo scores (sharp, no AI), posts a
  // person planned for a time (re-checked then; no automatic retries), and
  // reach figures read once a day from the network when it returns them.
  if (jobEnabled("social-photo-score")) {
    await boss.schedule("social-photo-score", "*/10 * * * *", {}, { tz: TZ });
    await boss.work("social-photo-score", safeHandler("social-photo-score", async () => { const { processSocialScoreQueue } = await import("@/lib/marketing/social/score-queue"); await processSocialScoreQueue(); }));
  }
  if (jobEnabled("social-planned-posts")) {
    await boss.schedule("social-planned-posts", "*/5 * * * *", {}, { tz: TZ });
    await boss.work("social-planned-posts", safeHandler("social-planned-posts", async () => { const { processPlannedSocialPosts } = await import("@/lib/marketing/social/scheduled"); await processPlannedSocialPosts(); }));
  }
  if (jobEnabled("social-insights")) {
    await boss.schedule("social-insights", "23 4 * * *", {}, { tz: TZ });
    await boss.work("social-insights", safeHandler("social-insights", async () => { const { collectSocialInsights } = await import("@/lib/marketing/social/insights"); await collectSocialInsights(); }));
  }

  if (jobEnabled("ai-photo-review")) {
    await boss.schedule("ai-photo-review", "*/5 * * * *", {}, { tz: TZ });
    await boss.work("ai-photo-review", safeHandler("ai-photo-review", async () => { const { processPhotoReviewQueue } = await import("@/lib/ai/photo-review"); await processPhotoReviewQueue(); }));
  }

  if (jobEnabled("ai-property-model-training")) {
    await boss.schedule("ai-property-model-training", "*/5 * * * *", {}, { tz: TZ });
    await boss.work("ai-property-model-training", safeHandler("ai-property-model-training", async () => { const { processPropertyModelTrainingQueue } = await import("@/lib/ai/property-model-training"); await processPropertyModelTrainingQueue(); }));
  }

  if (jobEnabled("qa-auto-score")) {
    await boss.schedule("qa-auto-score", "0 * * * *", {}, { tz: TZ });
    await boss.work("qa-auto-score", safeHandler("qa-auto-score", async () => {
      const { runQaAutoScoreSweep } = await import("@/lib/qa/auto-score");
      await runQaAutoScoreSweep({ now: new Date() });
    }));
  }

  // Scheduling rules (2026-11-14): make a version whose effective day has come
  // live in the settings row its existing readers use. Readers that load the
  // rule book activate it themselves; this keeps the rest current within the hour.
  if (jobEnabled("scheduling-rules-activate")) {
    await boss.schedule("scheduling-rules-activate", "2 * * * *", {}, { tz: TZ });
    await boss.work("scheduling-rules-activate", safeHandler("scheduling-rules-activate", async () => {
      const { activateDueSchedulingRules } = await import("@/lib/scheduling-rules/store");
      await activateDueSchedulingRules(new Date());
      // Plan the laundry runs whose cleaner outcome was saved while the rules
      // could not be read (the outcome is replayed onto the new run).
      const { retryUnplannedLaundryRuns } = await import("@/lib/scheduling-rules/unplanned-laundry-retry");
      const retried = await retryUnplannedLaundryRuns();
      if (retried.pending > 0) logger.info(retried, "Unplanned laundry runs retried");
    }));
  }

  // Weekly backup of the scheduling rules (restorable as a new version).
  if (jobEnabled("scheduling-rules-weekly-snapshot")) {
    await boss.schedule("scheduling-rules-weekly-snapshot", "40 2 * * 1", {}, { tz: TZ });
    await boss.work("scheduling-rules-weekly-snapshot", safeHandler("scheduling-rules-weekly-snapshot", async () => {
      const { takeSchedulingRuleSnapshot } = await import("@/lib/scheduling-rules/backup");
      await takeSchedulingRuleSnapshot({ source: "WEEKLY" });
    }));
  }

  if (jobEnabled("cleaner-property-stats")) {
    await boss.schedule("cleaner-property-stats", "0 2 * * *", {}, { tz: TZ });
    await boss.work("cleaner-property-stats", safeHandler("cleaner-property-stats", async () => {
      const { rebuildCleanerPropertyStats } = await import("@/lib/qa/cleaner-property-stats");
      const result = await rebuildCleanerPropertyStats(new Date());
      logger.info({ ...result }, "[boss] cleaner-property-stats rebuilt");
    }));
  }

  const { startWorkerHeartbeat } = await import("@/lib/ops/worker-heartbeat");
  await startWorkerHeartbeat(registeredJobs.has("mobile-notification-dispatch"), Array.from(registeredJobs));
  logger.info({ registeredJobs: Array.from(registeredJobs) }, "All workers registered. Listening for jobs.");
}

main().catch((err) => {
  logger.error({ err }, "Worker startup failed");
  process.exit(1);
});
