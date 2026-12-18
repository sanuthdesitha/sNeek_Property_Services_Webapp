import { SettingsNavigation } from "@/components/v2/admin/settings/settings-navigation";
import { availableSettings, settingsHref, SETTINGS_GROUPS } from "@/components/v2/admin/settings/settings-catalog";
import { SettingsHome } from "@/components/v2/admin/settings/settings-home";
import { loadSettingsHomeState } from "@/lib/admin/settings-home";
import { HolidayRatesWorkspace } from "@/components/finance/holiday-rates-workspace";
import { PropertyFormEditor } from "@/components/v2/admin/settings/property-form-editor";
import { getPropertyFormConfigWithRevision } from "@/lib/property-form/config-store";
import { getOpsAccess } from "@/lib/rbac/ops-access";
import { canUseOpsPath } from "@/lib/rbac/ops-catalog";
import { Role } from "@prisma/client";
import { redirect } from "next/navigation";
import { can } from "@/lib/rbac/can";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { EAlert, EButton, EPageHeader } from "@/components/v2/ui/primitives";
import Link from "next/link";
import { getAppSettings } from "@/lib/settings";
import { CompanySection } from "@/components/v2/admin/settings/company-section";
import { BankSection } from "@/components/v2/admin/settings/bank-section";
import { InvoiceNumberingSection } from "@/components/v2/admin/settings/invoice-numbering-section";
import { SafeguardsSection } from "@/components/v2/admin/settings/safeguards-section";
import { NotificationsAutomationSection } from "@/components/v2/admin/settings/notifications-automation-section";
import { RatesSection } from "@/components/v2/admin/settings/rates-section";
import { PricingVariablesSection } from "@/components/v2/admin/settings/pricing-variables-section";
import { PortalsSection } from "@/components/v2/admin/settings/portals-section";
import { LookSection } from "@/components/v2/admin/settings/look-section";
import { LaundrySection } from "@/components/v2/admin/settings/laundry-section";
import { PublicWidgetsSection } from "@/components/v2/admin/settings/public-widgets-section";
import { ProfilePermissionsSection } from "@/components/v2/admin/settings/profile-permissions-section";
import { IntegrationsSection } from "@/components/v2/admin/settings/integrations-section";
import { IcalSection } from "@/components/v2/admin/settings/ical-section";
import { GatewaysSection } from "@/components/v2/admin/settings/gateways-section";
import { XeroSection } from "@/components/v2/admin/settings/xero-section";
import { FinanceNotificationsSection } from "@/components/v2/admin/settings/finance-notifications-section";
import { OverviewSection } from "@/components/v2/admin/settings/overview-section";
import { NotificationToolsSection } from "@/components/v2/admin/settings/notification-tools-section";
import { AuditSection } from "@/components/v2/admin/settings/audit-section";
import { AccountabilitySection } from "@/components/v2/admin/settings/accountability-section";
import { FinalCheckupSettingsSection } from "@/components/v2/admin/settings/final-checkup-settings";
import { NoPhotoSection } from "@/components/v2/admin/settings/no-photo-section";
import { ClockOutWithoutFormRosterSection, SelectAllRosterSection } from "@/components/v2/admin/settings/cleaner-option-rosters";
import { NotificationAudienceSection } from "@/components/v2/admin/settings/notification-audience-section";
import { LostFoundSettingsSection } from "@/components/v2/admin/settings/lost-found-section";
import { PropertyDevicesSettingsSection } from "@/components/v2/admin/settings/property-devices-section";
import { InsightsEmailSection } from "@/components/v2/admin/settings/insights-email-section";
import { RequiredDocumentsSettingsSection } from "@/components/v2/admin/settings/required-documents-section";

export const metadata = { title: "Settings · Estate admin" };
export const dynamic = "force-dynamic";

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: { tab?: string; jobId?: string };
}) {
  const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
  const isAdmin = session.user.role === Role.ADMIN;
  const appSettings = await getAppSettings();
  const cleaners = await db.user.findMany({
    where: { role: Role.CLEANER, isActive: true },
    select: { id: true, name: true, email: true },
    orderBy: [{ name: "asc" }, { email: "asc" }],
  });

  // Roles and permissions moved to its own page (Access and permissions);
  // the old tab URL keeps working.
  if (searchParams.tab === "roles") redirect("/v2/admin/settings/access");
  // Scheduling rules live on their own page; a tab link opens it.
  if (searchParams.tab === "scheduling-rules") redirect("/v2/admin/settings/scheduling-rules");
  // AI lives on one page (2026-11-15 rebuild); the old AI and Ollama tabs open its sections.
  if (searchParams.tab === "ai") redirect("/v2/admin/ai");
  if (searchParams.tab === "ollama") redirect("/v2/admin/ai?section=ollama");
  // A person granted "Edit access and permissions" also sees that destination.
  const canEditAccess = !isAdmin && (await can(session, "access.edit_permissions"));
  const availableTabs = availableSettings(isAdmin, canEditAccess ? ["roles"] : []);
  const requested = availableTabs.find((t) => t.key === searchParams.tab)?.key;
  const activeTab = requested ?? "overview";
  const propertyForm =
    activeTab === "property-form" ? await getPropertyFormConfigWithRevision() : null;
  // Property form: administrators and operations managers edit, as before;
  // a manager whose Property form settings pack is at View reads only.
  const propertyFormLevels = activeTab === "property-form" && !isAdmin ? await getOpsAccess(session.user) : null;
  const canEditPropertyForm = !propertyFormLevels || canUseOpsPath(propertyFormLevels, "/api/admin/settings/property-form", "PUT");
  // Settings home (2026-11 board): every category and destination at once,
  // filtered by the same availableSettings call as the category navigation.
  const home = activeTab === "overview" ? await loadSettingsHomeState({ isAdmin }).catch(() => ({ states: {}, recent: null })) : null;
  const auditHref = availableTabs.some((tab) => tab.key === "audit") ? settingsHref("audit") : null;

  return (
    <div className="min-w-0 space-y-6">
      {activeTab === "property-form" ? (
        // Board "Property form": the destination has its own heading; the breadcrumb returns to Settings.
        <EPageHeader
          eyebrow={
            <span>
              <Link href="/v2/admin/settings" className="underline">Settings</Link> · Operations
            </span>
          }
          title="Property form"
          description="Which fields staff must fill, may fill, or never see when adding a property, fields that show only when a condition is met, and your own extra fields. New properties use it as soon as you save."
          actions={
            <EButton asChild variant="outline" size="sm">
              <Link href="/v2/admin/properties/new">Open the new property form</Link>
            </EButton>
          }
        />
      ) : (
      <EPageHeader
        eyebrow="Configuration"
        title="Settings"
        description={
          activeTab === "overview"
            ? "How the business runs: company, notifications, money, quality, operations, access and system."
            : "Find the right setting, then make changes in one place."
        }
        actions={
          auditHref ? (
            <EButton asChild variant="outline" size="sm">
              <Link href={auditHref}>Settings audit</Link>
            </EButton>
          ) : undefined
        }
      />
      )}

      {activeTab === "property-form" ? null : activeTab === "overview" && home ? (
        <SettingsHome
          groups={SETTINGS_GROUPS.map((group) => ({ key: group.key, label: group.label, description: group.description }))}
          destinations={availableTabs.map((tab) => ({ key: tab.key, label: tab.label, description: tab.description, group: tab.group, adminOnly: tab.adminOnly, href: settingsHref(tab.key) }))}
          isAdmin={isAdmin}
          states={home.states}
          recent={home.recent}
          auditHref={auditHref}
          timezone={appSettings.timezone || "Australia/Sydney"}
        />
      ) : (
        <SettingsNavigation
          key={activeTab}
          sections={availableTabs}
          activeTab={activeTab}
        />
      )}

      {activeTab === "holiday-rates" && isAdmin ? (
        <section aria-labelledby="holiday-rates-heading" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="holiday-rates-heading" className="text-lg font-semibold">
              Public holiday rates
            </h2>
            {searchParams.jobId ? (
              <EButton asChild variant="outline" className="min-h-11">
                <Link
                  href={`/v2/admin/jobs/${encodeURIComponent(searchParams.jobId)}?tab=money`}
                >
                  Back to job
                </Link>
              </EButton>
            ) : null}
          </div>
          <p className="text-sm text-[hsl(var(--e-muted-foreground))]">
            Configure holiday rates and review a job adjustment before applying
            it.
          </p>
          <HolidayRatesWorkspace
            key={searchParams.jobId ?? ""}
            panel
            initialJobId={searchParams.jobId ?? ""}
          />
        </section>
      ) : null}
      {activeTab === "property-form" && propertyForm ? (
        <section aria-label="Property form editor" className="space-y-3">
          <PropertyFormEditor initialConfig={propertyForm.config} initialRevision={propertyForm.revision} canWrite={canEditPropertyForm} />
        </section>
      ) : null}

      {activeTab === "overview" ? (
        <OverviewSection
          settings={{
            companyName: appSettings.companyName,
            projectName: appSettings.projectName,
            accountsEmail: appSettings.accountsEmail,
            timezone: appSettings.timezone,
            smsProvider: appSettings.smsProvider,
            gstEnabled: appSettings.pricing.gstEnabled,
          }}
        />
      ) : null}

      {activeTab === "look" && isAdmin ? (
        <LookSection
          initial={appSettings.defaultPortalVersion}
          readOnly={!isAdmin}
        />
      ) : null}

      {activeTab === "company" ? (
        <CompanySection
          initial={{
            companyName: appSettings.companyName,
            companyPhone: appSettings.companyPhone,
            cleanerClientContact: appSettings.cleanerClientContact,
            projectName: appSettings.projectName,
            logoUrl: appSettings.logoUrl,
            logoDarkBgUrl: appSettings.logoDarkBgUrl,
            reportLogoUrl: appSettings.reportLogoUrl,
            accountsEmail: appSettings.accountsEmail,
            timezone: appSettings.timezone,
            gstEnabled: appSettings.pricing.gstEnabled,
            quoteDefaultEmailSubject: appSettings.quoteDefaultEmailSubject,
            quoteDefaultValidityDays: appSettings.quoteDefaultValidityDays,
          }}
          readOnly={!isAdmin}
        />
      ) : null}

      {activeTab === "bank" ? (
        <BankSection
          initial={{
            accountsEmail: appSettings.accountsEmail,
            defaultPaymentTermsDays:
              appSettings.invoicing.defaultPaymentTermsDays,
            abn: appSettings.invoicing.abn,
            bankName: appSettings.invoicing.bankName,
            bankBsb: appSettings.invoicing.bankBsb,
            bankAccountNumber: appSettings.invoicing.bankAccountNumber,
            bankAccountName: appSettings.invoicing.bankAccountName,
            companyAddress: appSettings.invoicing.companyAddress,
            paymentNote: appSettings.invoicing.paymentNote,
            payRequestsBillClientByDefault: appSettings.invoicing.payRequestsBillClientByDefault,
          }}
          readOnly={!isAdmin}
        />
      ) : null}

      {/* Sits under the bank details on purpose: what an invoice is CALLED is
          part of the same invoice setup as the account it asks to be paid into,
          and the payment note above already tells clients to quote that number. */}
      {activeTab === "bank" && isAdmin ? <InvoiceNumberingSection /> : null}

      {activeTab === "safeguards" && isAdmin ? (
        <SafeguardsSection
          initial={{
            cleanerStartRequireDateMatch:
              appSettings.cleanerStartRequireDateMatch,
            cleanerStartRequireChecklistConfirm:
              appSettings.cleanerStartRequireChecklistConfirm,
            strictClientAdminOnly: appSettings.strictClientAdminOnly,
            inputHistorySuggestionsEnabled:
              appSettings.inputHistorySuggestionsEnabled,
            autoClockOut: {
              enabled: appSettings.autoClockOut.enabled,
              stopAtEstimatedDuration:
                appSettings.autoClockOut.stopAtEstimatedDuration,
              graceMinutes: appSettings.autoClockOut.graceMinutes,
              fallbackAtMidnight: appSettings.autoClockOut.fallbackAtMidnight,
              maxJobLengthHours: appSettings.autoClockOut.maxJobLengthHours,
              geofenceExit: appSettings.autoClockOut.geofenceExit,
            },
            sla: {
              enabled: appSettings.sla.enabled,
              warnHoursBeforeDue: appSettings.sla.warnHoursBeforeDue,
              overdueEscalationMinutes:
                appSettings.sla.overdueEscalationMinutes,
            },
            recurringJobs: {
              enabled: appSettings.recurringJobs.enabled,
              lookaheadDays: appSettings.recurringJobs.lookaheadDays,
            },
            autoAssign: {
              enabled: appSettings.autoAssign.enabled,
              maxDailyJobsPerCleaner:
                appSettings.autoAssign.maxDailyJobsPerCleaner,
            },
            qaAutomation: {
              autoCreateReworkJob: appSettings.qaAutomation.autoCreateReworkJob,
              failureThreshold: appSettings.qaAutomation.failureThreshold,
              reworkDelayHours: appSettings.qaAutomation.reworkDelayHours,
              autoScoreEnabled: appSettings.qaAutomation.autoScoreEnabled,
              autoScoreAfterHours: appSettings.qaAutomation.autoScoreAfterHours,
            },
            qaPay: {
              defaultMode: appSettings.qaPay.defaultMode,
              defaultFixedAmount: appSettings.qaPay.defaultFixedAmount,
              defaultHourlyRate: appSettings.qaPay.defaultHourlyRate,
              defaultHoursPerInspection:
                appSettings.qaPay.defaultHoursPerInspection,
              transportAllowancePerDay:
                appSettings.qaPay.transportAllowancePerDay,
            },
            evidenceStamp: {
              dateFormat: appSettings.evidenceStamp.dateFormat,
              timeFormat: appSettings.evidenceStamp.timeFormat,
              showWeekday: appSettings.evidenceStamp.showWeekday,
            },
          }}
          readOnly={!isAdmin}
        />
      ) : null}

      {["notifications", "message-channels", "finance-notifications", "notification-tools"].includes(activeTab) ? (
        <EAlert tone="info" title="Notifications now have one area">
          Every notification type, its switches, the delivery log and transport health are in{" "}
          <Link href="/v2/admin/notifications" className="font-medium underline">Notifications</Link>. These controls are also there; this tab keeps working.
        </EAlert>
      ) : null}

      {activeTab === "notifications" && isAdmin ? (
        <NotificationsAutomationSection
          initial={{
            scheduledNotifications: appSettings.scheduledNotifications,
            notificationDefaults: {
              categories: appSettings.notificationDefaults.categories as Record<
                string,
                { web?: boolean; email?: boolean; sms?: boolean }
              >,
            },
          }}
          readOnly={!isAdmin}
        />
      ) : null}

      {activeTab === "message-channels" && isAdmin ? (
        <NotificationAudienceSection
          initial={appSettings.notificationAudienceControls}
          readOnly={!isAdmin}
        />
      ) : null}

      {activeTab === "rates" && isAdmin ? (
        <RatesSection
          cleaners={cleaners}
          initialRates={
            appSettings.cleanerJobHourlyRates as Record<
              string,
              Record<string, number>
            >
          }
          readOnly={!isAdmin}
        />
      ) : null}

      {activeTab === "pricing-variables" && isAdmin ? (
        <PricingVariablesSection
          initial={appSettings.pricingVariables}
          readOnly={!isAdmin}
        />
      ) : null}

      {activeTab === "accountability" && isAdmin ? (
        <>
          <AccountabilitySection
            initial={appSettings.accountability}
            readOnly={!isAdmin}
          />
          {/* Final check-up (R7) — the pre-submit acknowledgement dialog config
              lives beside the other cleaner-submission gates. */}
          <FinalCheckupSettingsSection
            initial={appSettings.finalCheckup}
            readOnly={!isAdmin}
          />
          {/* "No photo taken" exemption roster — same concern family: what a
              cleaner may skip at submission and what it costs them. */}
          <NoPhotoSection
            initial={appSettings.noPhotoExemptCleanerIds}
            readOnly={!isAdmin}
          />
          {/* Per-cleaner job page options, formerly only in the classic
              settings page: Select all on checklists, and clocking out
              before the form is finished. */}
          <SelectAllRosterSection
            initial={appSettings.selectAllAllowedCleanerIds}
            readOnly={!isAdmin}
          />
          <ClockOutWithoutFormRosterSection
            initial={appSettings.clockOutWithoutFormAllowedCleanerIds}
            readOnly={!isAdmin}
          />
          <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
            The same three permissions show on each cleaner&apos;s profile (Accounts, then the cleaner, then Access), where they can be changed one cleaner at a time.
          </p>
        </>
      ) : null}

      {activeTab === "portals" && isAdmin ? (
        <PortalsSection
          initial={{
            clientPortalVisibility:
              appSettings.clientPortalVisibility as unknown as Record<
                string,
                boolean
              >,
            cleanerPortalVisibility:
              appSettings.cleanerPortalVisibility as unknown as Record<
                string,
                boolean
              >,
          }}
          readOnly={!isAdmin}
        />
      ) : null}

      {activeTab === "lost-found" && isAdmin ? <LostFoundSettingsSection /> : null}

      {activeTab === "required-documents" ? <RequiredDocumentsSettingsSection canSave={isAdmin} /> : null}

      {activeTab === "laundry" && isAdmin ? (
        <LaundrySection
          initial={{
            laundryPortalVisibility:
              appSettings.laundryPortalVisibility as unknown as Record<
                string,
                boolean
              >,
            laundryOperations: appSettings.laundryOperations,
            laundryBagLocationOptions: appSettings.laundryBagLocationOptions,
            laundryDropoffLocationOptions:
              appSettings.laundryDropoffLocationOptions,
          }}
          readOnly={!isAdmin}
        />
      ) : null}

      {activeTab === "public-widgets" && isAdmin ? (
        <PublicWidgetsSection
          initial={
            appSettings.publicWidgets as unknown as Record<string, boolean>
          }
          readOnly={!isAdmin}
        />
      ) : null}

      {activeTab === "profile-permissions" && isAdmin ? (
        <ProfilePermissionsSection
          initial={
            appSettings.profileEditPolicy as unknown as Record<
              string,
              {
                canEditName: boolean;
                canEditPhone: boolean;
                canEditEmail: boolean;
              }
            >
          }
          readOnly={!isAdmin}
        />
      ) : null}

      {activeTab === "integrations" && isAdmin ? <IntegrationsSection /> : null}
      {activeTab === "insights-email" && isAdmin ? <InsightsEmailSection /> : null}
      {activeTab === "ical-sync" && isAdmin ? <IcalSection /> : null}
      {activeTab === "property-devices" && isAdmin ? <PropertyDevicesSettingsSection timeZone={appSettings.timezone || "Australia/Sydney"} /> : null}
      {activeTab === "payment-gateways" && isAdmin ? <GatewaysSection /> : null}
      {activeTab === "xero" && isAdmin ? <XeroSection /> : null}
      {activeTab === "finance-notifications" && isAdmin ? (
        <FinanceNotificationsSection />
      ) : null}
      {activeTab === "notification-tools" ? (
        <NotificationToolsSection isAdmin={isAdmin} />
      ) : null}
      {activeTab === "audit" && isAdmin ? (
        <AuditSection isAdmin={isAdmin} />
      ) : null}
    </div>
  );
}
