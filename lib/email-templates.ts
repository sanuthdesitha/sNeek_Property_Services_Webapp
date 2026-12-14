import { resolveAppUrl } from "@/lib/app-url";
import { businessFromSettings, composeDesign, composeLegacyBody, withSpec } from "@/lib/email-design/compose";
import { emailDesign } from "@/lib/email-design/registry";
import { DEFAULT_EMAIL_THEME } from "@/lib/email-design/theme";
import { embedSpec, extractSpec } from "@/lib/email-design/spec";

export type AppEmailTemplateKey =
  | "signupOtp"
  | "resetPassword"
  | "welcomeAccount"
  | "accountInvite"
  | "newProfileCreated"
  | "jobReminder24h"
  | "jobAssigned"
  | "jobRemoved"
  | "laundryReady"
  | "laundrySkipRequested"
  | "laundrySkipApproved"
  | "cleaningReportShared"
  | "reportVisibilityChanged"
  | "laundryReport"
  | "cleanerInvoice"
  | "clientInvoiceIssued"
  | "lostFoundAlert"
  | "extraPayRequest"
  | "caseCreated"
  | "caseUpdated"
  | "shoppingRunSubmitted"
  | "shoppingReimbursementToClient"
  | "stockRunRequested"
  | "stockRunSubmitted"
  | "adminAttentionSummary"
  | "tomorrowJobsSummary"
  | "tomorrowLaundrySummary"
  | "criticalInventoryTomorrow"
  | "quoteApprovalRequest"
  | "quoteSentToClient";

export interface EmailTemplateConfig {
  subject: string;
  html: string;
}

export type AppEmailTemplates = Record<AppEmailTemplateKey, EmailTemplateConfig>;

export const COMMON_EMAIL_TEMPLATE_VARIABLES = [
  "companyName",
  "projectName",
  "logoUrl",
  "accountsEmail",
  "supportEmail",
  "timezone",
  "appUrl",
  "portalUrl",
  "loginUrl",
  "adminUrl",
  "cleanerUrl",
  "clientUrl",
  "laundryUrl",
  "jobsUrl",
  "reportsUrl",
  "settingsUrl",
  "currentDate",
  "currentTime",
  "currentDateTime",
  "currentDateIso",
  "currentDateTimeIso",
  "currentYear",
  "actionUrl",
  "actionLabel",
] as const;

export const EMAIL_TEMPLATE_KEYS: AppEmailTemplateKey[] = [
  "signupOtp",
  "resetPassword",
  "welcomeAccount",
  "accountInvite",
  "newProfileCreated",
  "jobReminder24h",
  "jobAssigned",
  "jobRemoved",
  "laundryReady",
  "laundrySkipRequested",
  "laundrySkipApproved",
  "cleaningReportShared",
  "reportVisibilityChanged",
  "laundryReport",
  "cleanerInvoice",
  "clientInvoiceIssued",
  "lostFoundAlert",
  "extraPayRequest",
  "caseCreated",
  "caseUpdated",
  "shoppingRunSubmitted",
  "shoppingReimbursementToClient",
  "stockRunRequested",
  "stockRunSubmitted",
  "adminAttentionSummary",
  "tomorrowJobsSummary",
  "tomorrowLaundrySummary",
  "criticalInventoryTomorrow",
  "quoteApprovalRequest",
  "quoteSentToClient",
];

function mergeTemplateVariableLists(...lists: ReadonlyArray<ReadonlyArray<string>>) {
  return Array.from(new Set(lists.flatMap((list) => list)));
}

const EMAIL_TEMPLATE_DEFINITIONS_BASE: Record<
  AppEmailTemplateKey,
  { label: string; variables: string[] }
> = {
  signupOtp: {
    label: "Signup OTP",
    variables: ["code", "expiryMinutes", "email"],
  },
  resetPassword: {
    label: "Reset Password",
    variables: ["userName", "tempPassword", "email"],
  },
  welcomeAccount: {
    label: "Welcome Account",
    variables: ["userName", "role", "email", "tempPassword", "welcomeNote"],
  },
  accountInvite: {
    label: "Account Invite",
    variables: ["userName", "role", "email", "tempPassword", "welcomeNote"],
  },
  newProfileCreated: {
    label: "New Profile Created",
    variables: ["userName", "role", "email", "createdVia", "createdAt"],
  },
  jobReminder24h: {
    label: "24h Job Reminder",
    variables: [
      "userName",
      "jobType",
      "propertyName",
      "propertyAddress",
      "when",
      "timingFlags",
      "jobNumber",
      "jobUrl",
    ],
  },
  jobAssigned: {
    label: "Job Assigned",
    variables: ["jobType", "propertyName", "when", "timingFlags", "jobNumber", "jobUrl", "userName"],
  },
  jobRemoved: {
    label: "Job Removed",
    variables: ["jobType", "propertyName", "when", "timingFlags", "jobNumber", "jobUrl", "userName"],
  },
  laundryReady: {
    label: "Laundry Ready",
    variables: [
      "propertyName",
      "jobNumber",
      "cleanDate",
      "scheduledPickupDate",
      "scheduledDropoffDate",
      "bagLocation",
      "laundryPhotoUrl",
    ],
  },
  laundrySkipRequested: {
    label: "Laundry Skip Requested",
    variables: [
      "propertyName",
      "jobNumber",
      "cleanDate",
      "laundryOutcome",
      "reasonCode",
      "reasonNote",
    ],
  },
  laundrySkipApproved: {
    label: "Laundry Skip Approved",
    variables: [
      "propertyName",
      "jobNumber",
      "cleanDate",
      "decision",
      "reasonNote",
    ],
  },
  cleaningReportShared: {
    label: "Cleaning Report Shared",
    variables: [
      "clientName",
      "jobNumber",
      "propertyName",
      "jobType",
      "cleanDate",
      "reportLink",
    ],
  },
  reportVisibilityChanged: {
    label: "Report Visibility Changed",
    variables: [
      "propertyName",
      "jobNumber",
      "visibilityAudience",
      "visibilityState",
      "visibilityNote",
    ],
  },
  laundryReport: {
    label: "Laundry Report",
    variables: ["recipientName", "reportLabel", "propertyName"],
  },
  cleanerInvoice: {
    label: "Cleaner Invoice",
    variables: ["cleanerName", "jobCount"],
  },
  clientInvoiceIssued: {
    label: "Client Invoice Issued",
    variables: [
      "clientName",
      "invoiceNumber",
      "periodLabel",
      "totalAmount",
    ],
  },
  lostFoundAlert: {
    label: "Lost & Found Alert",
    variables: ["cleanerName", "propertyName", "itemName", "location", "notes", "caseLink"],
  },
  extraPayRequest: {
    label: "Extra Pay Request",
    variables: ["cleanerName", "propertyName", "jobType", "jobNumber", "requestType", "requestedAmount", "cleanerNote"],
  },
  caseCreated: {
    label: "Case Created",
    variables: [
      "caseTitle",
      "caseType",
      "propertyName",
      "jobNumber",
      "status",
      "priority",
    ],
  },
  caseUpdated: {
    label: "Case Updated",
    variables: [
      "caseTitle",
      "caseType",
      "status",
      "updateNote",
    ],
  },
  shoppingRunSubmitted: {
    label: "Shopping Run Submitted",
    variables: [
      "runTitle",
      "submittedBy",
      "paidBy",
      "actualAmount",
      "propertyNames",
    ],
  },
  shoppingReimbursementToClient: {
    label: "Shopping Reimbursement To Client",
    variables: [
      "clientName",
      "runTitle",
      "actualAmount",
      "propertyNames",
    ],
  },
  stockRunRequested: {
    label: "Stock Run Requested",
    variables: [
      "propertyName",
      "requestedBy",
    ],
  },
  stockRunSubmitted: {
    label: "Stock Run Submitted",
    variables: [
      "propertyName",
      "submittedBy",
      "lineCount",
    ],
  },
  adminAttentionSummary: {
    label: "Admin Attention Summary",
    variables: [
      "recipientName",
      "dateLabel",
      "attentionCount",
      "approvalCount",
      "pendingPayRequests",
      "pendingTimeAdjustments",
      "pendingContinuations",
      "pendingClientApprovals",
      "pendingLaundryRescheduleDraft",
      "unassignedJobCount",
      "openCaseCount",
      "overdueCaseCount",
      "highCaseCount",
      "newCaseCount",
      "flaggedLaundryCount",
      "breakdownHtml",
      "breakdownText",
    ],
  },
  tomorrowJobsSummary: {
    label: "Tomorrow Jobs Summary",
    variables: [
      "recipientName",
      "roleLabel",
      "dateLabel",
      "jobCount",
      "summaryHtml",
      "summaryText",
    ],
  },
  tomorrowLaundrySummary: {
    label: "Tomorrow Laundry Summary",
    variables: [
      "recipientName",
      "dateLabel",
      "taskCount",
      "summaryHtml",
      "summaryText",
    ],
  },
  criticalInventoryTomorrow: {
    label: "Critical Inventory Tomorrow",
    variables: [
      "recipientName",
      "roleLabel",
      "dateLabel",
      "propertyCount",
      "itemCount",
      "inventoryHtml",
      "inventoryText",
    ],
  },
  quoteApprovalRequest: {
    label: "Quote Approval Request",
    variables: [
      "clientName",
      "serviceType",
      "quoteTotal",
    ],
  },
  quoteSentToClient: {
    label: "Quote Sent To Client",
    variables: [
      "clientName",
      "serviceType",
      "quoteTotal",
      "validUntil",
    ],
  },
};

export const EMAIL_TEMPLATE_DEFINITIONS: Record<
  AppEmailTemplateKey,
  { label: string; variables: string[] }
> = Object.fromEntries(
  Object.entries(EMAIL_TEMPLATE_DEFINITIONS_BASE).map(([key, definition]) => [
    key,
    {
      ...definition,
      variables: mergeTemplateVariableLists(COMMON_EMAIL_TEMPLATE_VARIABLES, definition.variables),
    },
  ])
) as Record<AppEmailTemplateKey, { label: string; variables: string[] }>;

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttribute(value: unknown) {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

function normalizeTemplateVariables(variables: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(variables).map(([name, rawValue]) => {
      const value = String(rawValue ?? "").trim();
      if (/(url|link)$/i.test(name) && value.startsWith("/")) {
        return [name, resolveAppUrl(value)];
      }
      return [name, value];
    })
  ) as Record<string, string>;
}

function inferActionLink(variables: Record<string, string>) {
  const candidates: Array<{ url: string; label: string }> = [
    { url: variables.actionUrl ?? "", label: variables.actionLabel ?? "Open details" },
    { url: variables.jobUrl ?? "", label: "Open job" },
    { url: variables.reportLink ?? "", label: "Open report" },
    { url: variables.caseLink ?? "", label: "Open case" },
    { url: variables.approvalUrl ?? "", label: "Review request" },
    { url: variables.quoteUrl ?? "", label: "Open quote" },
    { url: variables.portalUrl ?? "", label: "Open portal" },
    { url: variables.loginUrl ?? "", label: "Sign in" },
  ];

  for (const candidate of candidates) {
    const url = (candidate.url ?? "").trim();
    if (!url) continue;
    if (/^(https?:\/\/|mailto:|tel:)/i.test(url)) {
      return { url, label: candidate.label || "Open details" };
    }
  }

  return null;
}

/**
 * Luxury brand palette — mirrors the public marketing site (warm ivory + deep
 * teal + charcoal). Web-safe only: PDFs/email clients can't reliably load
 * Google fonts, so headings use a refined Georgia/Times serif stack and body
 * uses a clean system sans.
 */
const BRAND = {
  teal: "#0f6f78", // deep teal — primary (public --primary 188 78% 30%)
  tealDark: "#0b565d",
  charcoal: "#23211c", // warm charcoal ink for headings
  ink: "#3f3b33", // body text
  muted: "#8a8579", // muted captions
  ivory: "#faf7f0", // page background
  ivorySoft: "#f3eee3", // panel fill
  line: "#e7e0d2", // refined hairline divider
  gold: "#c8923a", // restrained warm accent
} as const;

const SERIF_STACK = `Georgia, 'Times New Roman', 'Hoefler Text', Times, serif`;
const SANS_STACK = `-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif`;

function infoBox(...rows: [string, string][]): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;border:1px solid ${BRAND.line};border-radius:14px;overflow:hidden;margin:24px 0;background:#ffffff;">${rows
    .map(
      ([label, val], i) =>
        `<tr style="background:${i % 2 === 0 ? BRAND.ivory : "#ffffff"};"><td style="padding:13px 20px;font-family:${SANS_STACK};font-size:10.5px;font-weight:700;color:${BRAND.muted};text-transform:uppercase;letter-spacing:0.14em;width:40%;vertical-align:top;border-bottom:${i === rows.length - 1 ? "none" : `1px solid ${BRAND.line}`};">${label}</td><td style="padding:13px 20px;font-family:${SANS_STACK};font-size:14px;color:${BRAND.charcoal};vertical-align:top;border-bottom:${i === rows.length - 1 ? "none" : `1px solid ${BRAND.line}`};">${val}</td></tr>`
    )
    .join("")}</table>`;
}

function alertBox(message: string, variant: "warning" | "success" | "info" = "info"): string {
  const colors: Record<string, { bg: string; border: string; text: string }> = {
    warning: { bg: "#fbf4e6", border: BRAND.gold, text: "#7a5418" },
    success: { bg: "#eef4ee", border: "#5f8f6b", text: "#2f5238" },
    info:    { bg: "#eef4f4", border: BRAND.teal, text: BRAND.tealDark },
  };
  const c = colors[variant];
  return `<div style="margin:20px 0;padding:14px 18px;background:${c.bg};border-left:3px solid ${c.border};border-radius:8px;font-family:${SANS_STACK};font-size:13px;color:${c.text};line-height:1.6;">${message}</div>`;
}

export function getDefaultEmailTemplates(): AppEmailTemplates {
  return {
    signupOtp: {
      subject: "Verify your {companyName} account",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Verify your email address</h2>
<p style="margin:0 0 16px;color:#3f3b33;">Use the one-time code below to complete your account verification. Do not share this code with anyone.</p>
<div style="margin:24px 0;text-align:center;padding:26px;background:#faf7f0;border:1px solid #e7e0d2;border-radius:14px;">
  <p style="margin:0 0 8px;font-size:11px;font-weight:700;color:#8a8579;text-transform:uppercase;letter-spacing:0.14em;">Your verification code</p>
  <div style="font-size:38px;font-weight:600;letter-spacing:0.28em;color:#0f6f78;font-variant-numeric:tabular-nums;">{code}</div>
  <p style="margin:8px 0 0;font-size:12px;color:#8a8579;">Valid for {expiryMinutes} minutes</p>
</div>
<p style="margin:0;font-size:13px;color:#8a8579;">If you did not request this, you can safely ignore this email. Your account will not be affected.</p>`,
    },
    resetPassword: {
      subject: "Your temporary {companyName} password",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Password reset</h2>
<p style="margin:0 0 16px;color:#3f3b33;">Hello {userName}, an administrator has reset your password. Use the temporary password below to sign in, then change it immediately from your settings.</p>
<div style="margin:24px 0;padding:22px;background:#faf7f0;border:1px solid #e7e0d2;border-radius:14px;">
  <p style="margin:0 0 8px;font-size:11px;font-weight:700;color:#8a8579;text-transform:uppercase;letter-spacing:0.14em;">Temporary password</p>
  <div style="font-size:21px;font-weight:700;letter-spacing:0.06em;color:#0f6f78;font-family:'Courier New',monospace;">{tempPassword}</div>
  <p style="margin:8px 0 0;font-size:12px;color:#8a8579;">Account: {email}</p>
</div>
${alertBox("Change your password immediately after signing in — temporary passwords are not secure for long-term use.", "warning")}`,
    },
    welcomeAccount: {
      subject: "Welcome to {companyName} — your account is ready",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Welcome, {userName}!</h2>
<p style="margin:0 0 16px;color:#3f3b33;">Your {companyName} account is activated and ready. Sign in using the credentials below to get started.</p>
${infoBox(["Role", "{role}"], ["Login email", "{email}"], ["Temporary password", "{tempPassword}"])}
<p style="margin:16px 0;color:#3f3b33;">{welcomeNote}</p>
${alertBox("Sign in and update your password from your profile settings — temporary passwords expire.", "info")}
<p style="margin:16px 0 0;color:#3f3b33;">Complete your profile after signing in so notifications, invoices, and job assignments reach you correctly.</p>`,
    },
    accountInvite: {
      subject: "You've been invited to {companyName}",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Your portal account is ready</h2>
<p style="margin:0 0 16px;color:#3f3b33;">Hello {userName}, an account has been created for you on <strong>{companyName}</strong>. Use the details below to sign in.</p>
${infoBox(["Role", "{role}"], ["Login email", "{email}"], ["Temporary password", "{tempPassword}"])}
<p style="margin:16px 0;color:#3f3b33;">{welcomeNote}</p>
${alertBox("Change your password immediately after your first sign-in.", "warning")}`,
    },
    newProfileCreated: {
      subject: "{companyName}: New profile created - {userName}",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">New profile created</h2>
        <p>A new user profile was created through a non-admin flow.</p>
        <div style="margin:18px 0;padding:16px 18px;border-radius:14px;background:#f8fafc;border:1px solid #e2e8f0;">
          <p style="margin:0 0 6px;"><strong>Name:</strong> {userName}</p>
          <p style="margin:0 0 6px;"><strong>Email:</strong> {email}</p>
          <p style="margin:0 0 6px;"><strong>Role:</strong> {role}</p>
          <p style="margin:0 0 6px;"><strong>Created via:</strong> {createdVia}</p>
          <p style="margin:0;"><strong>Created at:</strong> {createdAt}</p>
        </div>
      `,
    },
    jobReminder24h: {
      subject: "Tomorrow: {jobType} at {propertyName} ({jobNumber})",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Job reminder — tomorrow</h2>
<p style="margin:0 0 16px;color:#3f3b33;">Hello {userName}, this is your 24-hour reminder for the job below. Please review all details and prepare before arrival.</p>
${infoBox(["Job #", "{jobNumber}"], ["Service", "{jobType}"], ["Property", "{propertyName}"], ["Address", "{propertyAddress}"], ["Scheduled", "{when}"])}
<p style="margin:0 0 16px;color:#3f3b33;"><strong>Timing notes:</strong> {timingFlags}</p>
<p style="margin:0;font-size:13px;color:#3f3b33;">Check access instructions, equipment requirements, stock levels, and any special notes before attending the property. Open the job in your portal for full details.</p>`,
    },
    jobAssigned: {
      subject: "Job assigned — {propertyName} ({jobNumber})",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">New job assigned</h2>
<p style="margin:0 0 16px;color:#3f3b33;">Hello {userName}, you have been assigned to the job below. Open it in the Cleaner Portal to confirm and view all access details.</p>
${infoBox(["Job #", "{jobNumber}"], ["Service", "{jobType}"], ["Property", "{propertyName}"], ["Scheduled", "{when}"], ["Timing notes", "{timingFlags}"])}`,
    },
    jobRemoved: {
      subject: "Job removed from your schedule ({jobNumber})",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Job removed</h2>
<p style="margin:0 0 16px;color:#3f3b33;">Hello {userName}, you have been removed from the following job. No further action is required from you.</p>
${infoBox(["Job #", "{jobNumber}"], ["Service", "{jobType}"], ["Property", "{propertyName}"], ["Was scheduled", "{when}"])}
<p style="margin:0;font-size:13px;color:#8a8579;">If you believe this was an error, please contact your scheduler.</p>`,
    },
    laundryReady: {
      subject: "Laundry ready for pickup — {propertyName} ({jobNumber})",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Laundry ready for pickup</h2>
<p style="margin:0 0 16px;color:#3f3b33;">The cleaner has confirmed laundry is bagged and ready for collection at the property below.</p>
${infoBox(["Job #", "{jobNumber}"], ["Property", "{propertyName}"], ["Clean date", "{cleanDate}"], ["Pickup date", "{scheduledPickupDate}"], ["Drop-off date", "{scheduledDropoffDate}"], ["Bag location", "{bagLocation}"])}
<p style="margin:0;font-size:13px;color:#3f3b33;">Open the Laundry Portal to confirm pickup and log the bag count.</p>`,
    },
    laundrySkipRequested: {
      subject: "{companyName}: Laundry skip requested - {propertyName} ({jobNumber})",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Laundry pickup change requested</h2>
        <p>A cleaner submitted a laundry update that requires the pickup to be skipped or reviewed.</p>
        <div style="margin:18px 0;padding:16px 18px;border-radius:14px;background:#f8fafc;border:1px solid #e2e8f0;">
          <p style="margin:0 0 6px;"><strong>Job number:</strong> {jobNumber}</p>
          <p style="margin:0 0 6px;"><strong>Property:</strong> {propertyName}</p>
          <p style="margin:0 0 6px;"><strong>Clean date:</strong> {cleanDate}</p>
          <p style="margin:0 0 6px;"><strong>Outcome:</strong> {laundryOutcome}</p>
          <p style="margin:0 0 6px;"><strong>Reason:</strong> {reasonCode}</p>
          <p style="margin:0;"><strong>Cleaner note:</strong> {reasonNote}</p>
        </div>
      `,
    },
    laundrySkipApproved: {
      subject: "{companyName}: Laundry instruction updated - {propertyName} ({jobNumber})",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Laundry instruction updated</h2>
        <p>The laundry booking instruction was reviewed and updated by admin.</p>
        <div style="margin:18px 0;padding:16px 18px;border-radius:14px;background:#f8fafc;border:1px solid #e2e8f0;">
          <p style="margin:0 0 6px;"><strong>Job number:</strong> {jobNumber}</p>
          <p style="margin:0 0 6px;"><strong>Property:</strong> {propertyName}</p>
          <p style="margin:0 0 6px;"><strong>Clean date:</strong> {cleanDate}</p>
          <p style="margin:0 0 6px;"><strong>Decision:</strong> {decision}</p>
          <p style="margin:0;"><strong>Note:</strong> {reasonNote}</p>
        </div>
      `,
    },
    cleaningReportShared: {
      subject: "Cleaning report ready — {propertyName} ({cleanDate})",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Your cleaning report is ready</h2>
<p style="margin:0 0 16px;color:#3f3b33;">Hello {clientName}, your <strong>{jobType}</strong> report for <strong>{propertyName}</strong> has been completed and is attached to this email.</p>
${infoBox(["Job #", "{jobNumber}"], ["Property", "{propertyName}"], ["Service date", "{cleanDate}"])}
<p style="margin:0;font-size:13px;color:#3f3b33;">The PDF report is attached. You can also open the Client Portal to review your full service history, download past reports, and track upcoming services.</p>`,
    },
    reportVisibilityChanged: {
      subject: "{companyName}: Report visibility updated for {propertyName}",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Report visibility updated</h2>
        <p>The visibility of a report has changed.</p>
        <div style="margin:18px 0;padding:16px 18px;border-radius:14px;background:#f8fafc;border:1px solid #e2e8f0;">
          <p style="margin:0 0 6px;"><strong>Job number:</strong> {jobNumber}</p>
          <p style="margin:0 0 6px;"><strong>Property:</strong> {propertyName}</p>
          <p style="margin:0 0 6px;"><strong>Audience:</strong> {visibilityAudience}</p>
          <p style="margin:0 0 6px;"><strong>New state:</strong> {visibilityState}</p>
          <p style="margin:0;"><strong>Note:</strong> {visibilityNote}</p>
        </div>
      `,
    },
    laundryReport: {
      subject: "{companyName} - Laundry Report - {reportLabel}",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Laundry report attached</h2>
        <p>Hello {recipientName},</p>
        <p>Please find the attached laundry report for <strong>{reportLabel}</strong>.</p>
        <p><strong>Property:</strong> {propertyName}</p>
      `,
    },
    cleanerInvoice: {
      subject: "{companyName} - Cleaner Invoice {cleanerName}",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Cleaner invoice attached</h2>
        <p>Hello,</p>
        <p>Please find the attached cleaner invoice for <strong>{cleanerName}</strong>.</p>
        <p><strong>Total jobs included:</strong> {jobCount}</p>
      `,
    },
    clientInvoiceIssued: {
      subject: "Invoice {invoiceNumber} from {companyName}",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Invoice ready</h2>
<p style="margin:0 0 16px;color:#3f3b33;">Hello {clientName}, your invoice is attached to this email. Please review and arrange payment at your earliest convenience.</p>
${infoBox(["Invoice #", "{invoiceNumber}"], ["Billing period", "{periodLabel}"], ["Amount due", "<strong style='color:#0f6f78;font-size:16px;'>{totalAmount}</strong>"])}
<p style="margin:0;font-size:13px;color:#3f3b33;">Open the Client Portal to view your invoice history and download a PDF copy. If you have questions about this invoice, please reply to this email.</p>`,
    },
    lostFoundAlert: {
      subject: "{companyName} - Lost & Found Case Opened",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Lost and found case opened</h2>
        <p>A new lost and found case has been submitted by <strong>{cleanerName}</strong>.</p>
        <p><strong>Property:</strong> {propertyName}</p>
        <p><strong>Item:</strong> {itemName}</p>
        <p><strong>Location found:</strong> {location}</p>
        <p><strong>Notes:</strong> {notes}</p>
      `,
    },
    extraPayRequest: {
      subject: "Pay request submitted — {propertyName} ({jobNumber})",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Extra pay request submitted</h2>
<p style="margin:0 0 16px;color:#3f3b33;">A cleaner has submitted an extra pay request that requires admin review and approval.</p>
${infoBox(["Cleaner", "{cleanerName}"], ["Property", "{propertyName}"], ["Job #", "{jobNumber}"], ["Service", "{jobType}"], ["Request type", "{requestType}"], ["Requested amount", "<strong style='color:#0f6f78;'>{requestedAmount}</strong>"], ["Note", "{cleanerNote}"])}`,
    },
    caseCreated: {
      subject: "New case opened — {caseTitle}",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">New case opened</h2>
<p style="margin:0 0 16px;color:#3f3b33;">A new case has been opened and requires attention. Open the Admin Portal to review and assign next steps.</p>
${infoBox(["Type", "{caseType}"], ["Title", "{caseTitle}"], ["Property", "{propertyName}"], ["Job #", "{jobNumber}"], ["Status", "{status}"], ["Priority", "{priority}"])}`,
    },
    caseUpdated: {
      subject: "Case updated — {caseTitle} ({status})",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Case updated</h2>
<p style="margin:0 0 16px;color:#3f3b33;">An existing case has been updated. Please review the change below.</p>
${infoBox(["Type", "{caseType}"], ["Title", "{caseTitle}"], ["New status", "{status}"], ["Update note", "{updateNote}"])}`,
    },
    shoppingRunSubmitted: {
      subject: "{companyName}: Shopping run submitted - {runTitle}",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Shopping run submitted</h2>
        <p>A shopping run is ready for review.</p>
        <div style="margin:18px 0;padding:16px 18px;border-radius:14px;background:#f8fafc;border:1px solid #e2e8f0;">
          <p style="margin:0 0 6px;"><strong>Run:</strong> {runTitle}</p>
          <p style="margin:0 0 6px;"><strong>Submitted by:</strong> {submittedBy}</p>
          <p style="margin:0 0 6px;"><strong>Paid by:</strong> {paidBy}</p>
          <p style="margin:0 0 6px;"><strong>Actual amount:</strong> {actualAmount}</p>
          <p style="margin:0;"><strong>Properties:</strong> {propertyNames}</p>
        </div>
      `,
    },
    shoppingReimbursementToClient: {
      subject: "{companyName}: Shopping reimbursement - {runTitle}",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Shopping reimbursement</h2>
        <p>Hello {clientName},</p>
        <p>Please review the approved shopping reimbursement for your properties.</p>
        <div style="margin:18px 0;padding:16px 18px;border-radius:14px;background:#f8fafc;border:1px solid #e2e8f0;">
          <p style="margin:0 0 6px;"><strong>Run:</strong> {runTitle}</p>
          <p style="margin:0 0 6px;"><strong>Properties:</strong> {propertyNames}</p>
          <p style="margin:0;"><strong>Amount:</strong> {actualAmount}</p>
        </div>
      `,
    },
    stockRunRequested: {
      subject: "{companyName}: Stock count requested - {propertyName}",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Stock count requested</h2>
        <p>A stock count run was requested for <strong>{propertyName}</strong>.</p>
        <p><strong>Requested by:</strong> {requestedBy}</p>
      `,
    },
    stockRunSubmitted: {
      subject: "{companyName}: Stock count submitted - {propertyName}",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Stock count submitted</h2>
        <p>A stock count run was submitted for <strong>{propertyName}</strong>.</p>
        <p><strong>Submitted by:</strong> {submittedBy}</p>
        <p><strong>Lines counted:</strong> {lineCount}</p>
      `,
    },
    adminAttentionSummary: {
      subject: "{companyName}: Admin attention summary - {dateLabel}",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Admin attention summary</h2>
        <p>Hello {recipientName},</p>
        <p>There are <strong>{attentionCount}</strong> admin items requiring attention today.</p>
        <p><strong>Approvals / review items:</strong> {approvalCount}</p>
        {breakdownHtml}
        <p>Please review the admin dashboard and clear the highest-priority items first.</p>
      `,
    },
    tomorrowJobsSummary: {
      subject: "{companyName}: Tomorrow's jobs for {roleLabel} - {dateLabel}",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Tomorrow's job summary</h2>
        <p>Hello {recipientName},</p>
        <p>Here is your ordered summary for <strong>{dateLabel}</strong>.</p>
        <p><strong>Total jobs:</strong> {jobCount}</p>
        {summaryHtml}
      `,
    },
    tomorrowLaundrySummary: {
      subject: "{companyName}: Tomorrow's laundry schedule - {dateLabel}",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Tomorrow's laundry schedule</h2>
        <p>Hello {recipientName},</p>
        <p>Here is your laundry pickup and drop-off summary for <strong>{dateLabel}</strong>.</p>
        <p><strong>Total tasks:</strong> {taskCount}</p>
        {summaryHtml}
      `,
    },
    criticalInventoryTomorrow: {
      subject: "{companyName}: Critical inventory alert for {dateLabel}",
      html: `
        <h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Critical inventory alert</h2>
        <p>Hello {recipientName},</p>
        <p>These properties scheduled for <strong>{dateLabel}</strong> have critical stock shortages.</p>
        <p><strong>Properties affected:</strong> {propertyCount}</p>
        <p><strong>Items affected:</strong> {itemCount}</p>
        {inventoryHtml}
      `,
    },
    quoteApprovalRequest: {
      subject: "Quote ready for approval — {clientName} ({serviceType})",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Quote pending approval</h2>
<p style="margin:0 0 16px;color:#3f3b33;">A new quote is ready for your review and approval before it is sent to the client.</p>
${infoBox(["Client", "{clientName}"], ["Service", "{serviceType}"], ["Total", "<strong style='color:#0f6f78;font-size:16px;'>{quoteTotal}</strong>"])}`,
    },
    quoteSentToClient: {
      subject: "Your {companyName} quote is ready",
      html: `<h2 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',Times,serif;font-size:26px;font-weight:600;color:#23211c;letter-spacing:0.01em;line-height:1.25;">Your quote is ready</h2>
<p style="margin:0 0 16px;color:#3f3b33;">Hello {clientName}, we've prepared a quote for your requested service. Please review the details below and accept or request changes through the Client Portal.</p>
${infoBox(["Service", "{serviceType}"], ["Quote total", "<strong style='color:#0f6f78;font-size:16px;'>{quoteTotal}</strong>"], ["Valid until", "{validUntil}"])}
<p style="margin:16px 0 0;font-size:13px;color:#3f3b33;">Accept the quote online using the button below to confirm your booking. The quote will expire on <strong>{validUntil}</strong> — please respond before then to secure your preferred date.</p>`,
    },
  };
}

function buildCommonEmailVariables(settings: {
  companyName: string;
  projectName?: string;
  logoUrl: string;
  accountsEmail?: string;
  timezone?: string;
}) {
  const timezone = (settings.timezone || "Australia/Sydney").trim() || "Australia/Sydney";
  const now = new Date();
  const dateFormatter = new Intl.DateTimeFormat("en-AU", {
    timeZone: timezone,
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const timeFormatter = new Intl.DateTimeFormat("en-AU", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
  });
  const dateTimeFormatter = new Intl.DateTimeFormat("en-AU", {
    timeZone: timezone,
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const appUrl = resolveAppUrl("/");
  return {
    companyName: settings.companyName,
    projectName: settings.projectName ?? "",
    logoUrl: settings.logoUrl,
    accountsEmail: settings.accountsEmail ?? "",
    supportEmail: settings.accountsEmail ?? "",
    timezone,
    appUrl,
    portalUrl: appUrl,
    loginUrl: resolveAppUrl("/login"),
    adminUrl: resolveAppUrl("/admin"),
    cleanerUrl: resolveAppUrl("/cleaner"),
    clientUrl: resolveAppUrl("/client"),
    laundryUrl: resolveAppUrl("/laundry"),
    jobsUrl: resolveAppUrl("/admin/jobs"),
    reportsUrl: resolveAppUrl("/admin/reports"),
    settingsUrl: resolveAppUrl("/admin/settings"),
    currentDate: dateFormatter.format(now),
    currentTime: timeFormatter.format(now),
    currentDateTime: dateTimeFormatter.format(now),
    currentDateIso: now.toISOString().slice(0, 10),
    currentDateTimeIso: now.toISOString(),
    currentYear: String(now.getUTCFullYear()),
    actionUrl: "",
    actionLabel: "Open details",
  };
}

export function sanitizeEmailTemplates(input: unknown, fallback: AppEmailTemplates): AppEmailTemplates {
  if (!input || typeof input !== "object") return fallback;
  const parsed = input as Record<string, unknown>;
  const next = { ...fallback };

  for (const key of EMAIL_TEMPLATE_KEYS) {
    const row = parsed[key];
    if (!row || typeof row !== "object") continue;
    const value = row as Record<string, unknown>;
    next[key] = {
      subject:
        typeof value.subject === "string" && value.subject.trim()
          ? value.subject.trim()
          : fallback[key].subject,
      html:
        typeof value.html === "string" && value.html.trim()
          ? value.html.trim()
          : fallback[key].html,
    };
  }

  return next;
}

/**
 * An HTML body on the one base layout (email design system, 2026-11). Kept
 * for the callers that build their own body (maintenance assignment, quote
 * extras); the send path renders it again with the published Email look and
 * Company details (lib/email-design/send-render.ts).
 */
export function wrapEmailHtml(settings: { companyName: string; logoUrl: string } & Partial<EmailLayoutSettings>, innerHtml: string, actionLink?: { url: string; label: string } | null) {
  const subject = settings.companyName || "sNeek Property Services";
  // A wording-layer email (a block design) wrapped by its sender: keep the design and carry the sender's button into it.
  const inner = extractSpec(innerHtml);
  if (inner.spec?.kind === "design") {
    const values = actionLink ? { ...inner.spec.values, actionUrl: actionLink.url, actionLabel: actionLink.label } : inner.spec.values;
    const legacyHtml = composeLegacyBody(inner.html, { theme: DEFAULT_EMAIL_THEME, business: businessFromSettings(settings), appUrl: resolveAppUrl("/"), mode: "send", subject, action: actionLink ?? null }).html;
    return embedSpec(legacyHtml, { ...inner.spec, values });
  }
  const legacy = composeLegacyBody(innerHtml, {
    theme: DEFAULT_EMAIL_THEME,
    business: businessFromSettings(settings),
    appUrl: resolveAppUrl("/"),
    mode: "send",
    subject,
    action: actionLink ?? null,
  });
  return withSpec({ subject, html: legacy.html }, { kind: "legacy", key: "", values: {}, body: innerHtml, action: actionLink ?? null });
}

/** Company details the layout's footer reads (all optional for older callers). */
type EmailLayoutSettings = {
  companyPhone: string;
  logoDarkBgUrl: string;
  accountsEmail: string;
  timezone: string;
  invoicing: { abn?: string; companyAddress?: string };
};

function normalizeTemplateText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** True when an admin changed this shared template's raw HTML or subject (in Forms or the wording editor). */
export function isCustomizedEmailTemplate(key: AppEmailTemplateKey, template: EmailTemplateConfig | undefined): boolean {
  if (!template) return false;
  const standard = getDefaultEmailTemplates()[key];
  return normalizeTemplateText(template.html) !== normalizeTemplateText(standard.html) || normalizeTemplateText(template.subject) !== normalizeTemplateText(standard.subject);
}

/**
 * Variables that a recipient CANNOT recover on their own.
 *
 * Templates are admin-editable, and a stored template outranks the shipped
 * default (see sanitizeEmailTemplates) — so a template saved before a
 * credential was added to a flow, or one an admin trimmed while restyling,
 * silently drops it. That is not a cosmetic loss: the account is created, the
 * password is hashed and stored, and the person who needs it is never told.
 * They are locked out of an account that looks fine from the admin side.
 *
 * Anything listed here is therefore appended when the caller supplied it and
 * the template never rendered it. An admin may restyle these emails; they may
 * not accidentally delete the only copy of a password.
 */
/**
 * Variables whose value is a MARKUP FRAGMENT this codebase built, not text
 * a person typed.
 *
 * Escaping every substituted value (the XSS fix) was right for names, notes
 * and reasons — and wrong for these two, which carry an assembled list of
 * tomorrow's jobs, laundry or low stock. They came out as visible tags: the
 * laundry team's prep email arrived as a wall of markup.
 *
 * The escaping did not go away, it moved DOWN. Each builder in
 * lib/ops/tomorrow-prep.ts now escapes its own interpolations, so the
 * fragment arriving here is already safe and the free text inside it is
 * still inert. Adding a name to this list without escaping at the builder
 * reopens the hole, which is why the list is short and says so.
 */
const HTML_FRAGMENT_VARIABLES = new Set(['summaryHtml', 'inventoryHtml']);

/** Values never placed in a subject line. */
const SUBJECT_EXCLUDED_VARIABLES: ReadonlySet<string> = new Set(["code", "tempPassword", "resetUrl", "inviteUrl", "token"]);

const CREDENTIAL_VARIABLES: Array<{ name: string; label: string }> = [
  { name: "tempPassword", label: "Temporary password" },
];

export function renderEmailTemplate(
  settings: {
    companyName: string;
    projectName?: string;
    logoUrl: string;
    accountsEmail?: string;
    timezone?: string;
    emailTemplates: AppEmailTemplates;
  } & Partial<EmailLayoutSettings>,
  key: AppEmailTemplateKey,
  variables: Record<string, unknown>
): { subject: string; html: string; text: string } {
  const template = settings.emailTemplates[key] ?? getDefaultEmailTemplates()[key];
  const mergedVariables = normalizeTemplateVariables({
    ...buildCommonEmailVariables(settings),
    ...Object.fromEntries(Object.entries(variables).map(([name, value]) => [name, String(value ?? "")])),
  });
  const actionLink = inferActionLink(mergedVariables);
  const definition = emailDesign(key);
  const business = businessFromSettings(settings);
  const appUrl = resolveAppUrl("/");

  // The email design system: the template is a block design (version 1 = the
  // words above). A raw-HTML edit an admin made keeps rendering (below) until
  // a block version is published; security emails never use raw HTML.
  if (definition && (definition.security || !isCustomizedEmailTemplate(key, settings.emailTemplates[key]))) {
    const explicitLabel = typeof variables.actionLabel === "string" ? variables.actionLabel.trim() : "";
    const values: Record<string, string> = {
      ...mergedVariables,
      actionUrl: actionLink?.url ?? "",
      actionLabel: explicitLabel && explicitLabel !== "Open details" ? explicitLabel : "",
    };
    const rendered = composeDesign(definition, definition.defaults, values, { theme: DEFAULT_EMAIL_THEME, business, appUrl, mode: "send", settings });
    return { subject: rendered.subject, html: withSpec(rendered, { kind: "design", key, values }), text: rendered.text };
  }

  // Variable VALUES are data, never markup: a cleaner's note or a client's
  // name typed as an <img onerror=…> payload must render as text in the
  // recipient's inbox, not execute. The template TEXT itself stays raw
  // (admins author real HTML there); only substituted values are escaped —
  // and only in the HTML pass, because a subject line is a plain-text header
  // where &amp; would show literally.
  const replaceVariables = (value: string, escapeValues: boolean) =>
    value.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, name: string) => {
      // A subject is shown in notifications and lock screens and kept in logs:
      // codes and temporary passwords stay in the body only (security review
      // 2026-12-14), even when an older saved subject still names them.
      if (!escapeValues && SUBJECT_EXCLUDED_VARIABLES.has(name)) return "";
      const resolved = mergedVariables[name] ?? "";
      if (!escapeValues) return resolved;
      // Pre-built markup passes through; everything else is data.
      return HTML_FRAGMENT_VARIABLES.has(name) ? resolved : escapeHtml(resolved);
    });

  const subjectNamesExcluded = Array.from(SUBJECT_EXCLUDED_VARIABLES).some((name) => template.subject.includes("{" + name + "}"));
  const subject = subjectNamesExcluded
    ? replaceVariables(template.subject, false).replace(/\s+[—–-]\s*$/, "").trim()
    : replaceVariables(template.subject, false);
  let innerHtml = replaceVariables(template.html, true);

  // Fail safe: a credential the caller passed that the template never renders.
  const droppedCredentials = CREDENTIAL_VARIABLES.filter(
    ({ name }) => (mergedVariables[name] ?? "") !== "" && !template.html.includes("{" + name + "}")
  );
  if (droppedCredentials.length > 0) {
    innerHtml += infoBox(
      ...droppedCredentials.map(
        ({ name, label }) => [label, escapeHtml(mergedVariables[name])] as [string, string]
      )
    );
  }
  const action = actionLink && !innerHtml.includes(actionLink.url) ? actionLink : null;
  const legacy = composeLegacyBody(innerHtml, { theme: DEFAULT_EMAIL_THEME, business, appUrl, mode: "send", subject, action });
  return {
    subject,
    html: withSpec({ subject, html: legacy.html }, { kind: "legacy", key, values: mergedVariables, body: innerHtml, action }),
    text: legacy.text,
  };
}

/**
 * A single job line inside a bulk digest. Kept deliberately compact — one card
 * per job with the essential facts, so a cleaner who has been assigned many
 * jobs in one action receives ONE email listing them all, not N separate ones.
 */
export interface BulkAssignedJobLine {
  jobReference: string;
  jobType: string;
  propertyName: string;
  when: string;
}

/**
 * Builds a combined "you've been assigned N jobs" digest for a single cleaner.
 * Uses the shared luxury shell (header/logo chip/footer) and renders every job
 * so no data is lost. Returns the same `{ subject, html }` shape as
 * `renderEmailTemplate`, so it slots straight into `sendEmailDetailed`.
 */
/** Editable sentences of the digest (notification wording, type job.offer); escaped HTML where named so. */
export interface BulkAssignedEmailTexts {
  subject: string;
  headingHtml: string;
  introHtml: string;
  outroHtml: string;
  buttonLabel: string;
}

export function buildBulkAssignedEmail(
  settings: { companyName: string; logoUrl: string } & Partial<EmailLayoutSettings>,
  params: {
    userName: string;
    jobs: BulkAssignedJobLine[];
    actionUrl?: string | null;
  },
  texts?: BulkAssignedEmailTexts
): { subject: string; html: string; text: string } {
  const companyName = settings.companyName || "sNeek Property Services";
  const count = params.jobs.length;
  const jobWord = count === 1 ? "job" : "jobs";
  const headingHtml = texts?.headingHtml ?? `You've been assigned ${count} ${jobWord}`;
  const introHtml = texts?.introHtml ?? `Hello ${escapeHtml(params.userName)}, the following ${jobWord} ${count === 1 ? "has" : "have"} been added to your schedule. Open the Cleaner Portal to confirm ${count === 1 ? "it" : "each one"} and view full access details.`;
  const outroHtml = texts?.outroHtml ?? `Please review and confirm ${count === 1 ? "this offer" : "each offer"} at your earliest convenience.`;
  // Each job's facts, escaped here (the design shows this list as built content).
  const jobsList = `<ol style="margin:0;padding-left:20px">${params.jobs
    .map((job) => `<li style="margin:0 0 8px"><strong>${escapeHtml(job.propertyName)}</strong><br>${escapeHtml(job.jobType)} · ${escapeHtml(job.when)}<br><span style="font-size:12.5px">${escapeHtml(job.jobReference)}</span></li>`)
    .join("")}</ol>`;
  const jobsText = params.jobs.map((job) => `- ${job.propertyName}: ${job.jobType}, ${job.when} (${job.jobReference})`).join("\n");
  const actionUrl = params.actionUrl && /^(https?:\/\/)/i.test(params.actionUrl.trim()) ? params.actionUrl.trim() : "";
  const subject = texts?.subject ?? `${count} new ${jobWord} assigned — ${companyName}`;
  const definition = emailDesign("jobAssignedBulk")!;
  const values: Record<string, string> = {
    headingText: headingHtml,
    introText: introHtml,
    jobsList,
    jobsText,
    outroText: outroHtml,
    actionUrl,
    buttonLabel: texts?.buttonLabel ?? (count === 1 ? "Open job" : "Open my jobs"),
    jobCount: String(count),
    bulkSubject: subject,
  };
  const rendered = composeDesign(definition, definition.defaults, values, {
    theme: DEFAULT_EMAIL_THEME,
    business: businessFromSettings(settings),
    appUrl: resolveAppUrl("/"),
    mode: "send",
    settings,
  });
  return { subject, html: withSpec({ subject, html: rendered.html }, { kind: "design", key: "jobAssignedBulk", values }), text: rendered.text };
}
