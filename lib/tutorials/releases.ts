/**
 * Release notes for pages that have a tour (plain module). Every visible
 * change to such a page is listed here in the same change, against the tour
 * step that teaches it (a What's new step) or with a "no visible change"
 * reason. Settings › System › Tutorials shows this list beside the tours, so
 * an administrator can check that nothing shipped without a tutorial.
 */

export type ReleaseItem = {
  change: string;
  /** The tour, version and step that cover the change. */
  covered?: { tourKey: string; version: number; stepIds: string[] };
  /** Why no tour change was needed (same screen, speed only, wording only). */
  noVisibleChange?: string;
};

export type ReleaseNote = {
  release: string;
  /** Calendar day, yyyy-MM-dd. */
  date: string;
  author: string;
  items: ReleaseItem[];
};

export const RELEASE_NOTES: readonly ReleaseNote[] = [
  {
    release: "2026.12.23-clock-assigned-multiple",
    date: "2026-12-23",
    author: "Auto clock-out at a multiple of the assigned hours",
    items: [
      {
        change: "Settings › Scheduling rules › Jobs: new rule \"Stop at a multiple of the assigned hours\" (off until published); the cleaner's clock message names it when it applies.",
        noVisibleChange: "The Scheduling rules page has no tour, and no tour step points at the cleaner's clock message.",
      },
    ],
  },
  {
    release: "2026.12.23-paused-job-amounts",
    date: "2026-12-23",
    author: "Paused jobs paid as the office set the job",
    items: [
      {
        change: "Pay › Invoices: a paused job the cleaner adds is paid as the office set the job (fixed pay, pay hours or clocked time), with an amount field to lower it; the office review shows the office's figure beside a changed amount.",
        noVisibleChange: "The change is on the Invoices tab of Pay and the office's cleaner invoice review. The Request extra pay tour covers the Requests tab, where no control changed; the review page has no tour.",
      },
    ],
  },
  {
    release: "2026.12.22-inspect-before-submission",
    date: "2026-12-22",
    author: "QA inspections before the cleaner submits",
    items: [
      {
        change: "The inspection page has Start inspection now while the clean is still open. With a reason, an inspector can grade and submit; the result is applied when the cleaner submits.",
        covered: { tourKey: "qa.inspection", version: 3, stepIds: ["early"] },
      },
      {
        change: "Start anyway on Today now opens the full inspection, with common reasons to tap.",
        covered: { tourKey: "qa.today", version: 3, stepIds: ["start"] },
      },
    ],
  },
  {
    release: "2026.12.21-laundry-invoices",
    date: "2026-12-21",
    author: "Laundry invoices sent from the laundry portal",
    items: [
      {
        change: "Invoices and payments has a Laundry invoices tab: check each invoice the laundry team sent, approve it, send it back with a note, or record payment.",
        covered: { tourKey: "admin.finance.send", version: 8, stepIds: ["laundryInvoices"] },
      },
    ],
  },
  {
    release: "2026.12.20-client-invoice-list-and-client-view",
    date: "2026-12-20",
    author: "Client invoices: office list and the client's own view",
    items: [
      {
        change: "Client invoices shows waiting for payment and overdue as separate figures, the jobs on each invoice, and Ready to bill by client with Make invoice.",
        covered: { tourKey: "admin.finance.send", version: 7, stepIds: ["readyByClient"] },
      },
    ],
  },
  {
    release: "2026.12.20-invoices-and-payments-today",
    date: "2026-12-20",
    author: "Invoices and payments opens on Today",
    items: [
      {
        change: "Invoices and pay is now called Invoices and payments and opens on a Today tab that lists what needs the office.",
        covered: { tourKey: "welcome.admin", version: 2, stepIds: ["where"] },
      },
      {
        change: "The page has a Today tab, Overview is called Reports, and phones choose the tab from a Section list.",
        noVisibleChange: "The Send an invoice tour starts on the Client invoices tab by its own link. No control on that tab changed.",
      },
    ],
  },
  {
    release: "2026.12.20-invoice-steps-hold-job",
    date: "2026-12-20",
    author: "Invoice steps for the payee and Hold job for the office",
    items: [
      {
        change: "Pay › Invoices shows four steps on each sent invoice and which jobs on it are still to finish.",
        noVisibleChange: "The change is on the Invoices tab of Pay. The Request extra pay tour covers the Requests tab, where no control changed.",
      },
      {
        change: "The office review of a cleaner invoice shows unfinished jobs and can hold them or approve the finished jobs only.",
        noVisibleChange: "The change is on the cleaner invoice review page and the Cleaner invoices list. The Send an invoice tour covers client invoices, where no control changed.",
      },
    ],
  },
  {
    release: "2026.12.20-started-jobs-invoice",
    date: "2026-12-20",
    author: "Started jobs on the cleaner invoice",
    items: [
      {
        change: "Pay › Invoices lists started jobs for the time recorded so far, asks about paused jobs before a PDF, and says finishing every job is compulsory.",
        noVisibleChange: "The change is on the Invoices tab of Pay. The Request extra pay tour covers the Requests tab, where no control changed.",
      },
    ],
  },
  {
    release: "2026.12.19-send-anyway",
    date: "2026-12-19",
    author: "Previews in the window and Send anyway",
    items: [
      {
        change: "The invoice Send window shows the PDF in the window; sending before it shows, or past a sending safeguard, asks Send anyway and records it.",
        covered: { tourKey: "admin.finance.send", version: 6, stepIds: ["sendAnyway"] },
      },
      {
        change: "Quote send, report share and the message composer ask Send anyway when a sending safeguard stops a send.",
        noVisibleChange: "Only a confirmation that appears after a stopped send; no control on these pages changed.",
      },
    ],
  },
  {
    release: "2026.12.19-guest-features-by-job-type",
    date: "2026-12-19",
    author: "Guest features follow the job type",
    items: [
      { change: "Guest check-out, next check-in, early check-in and late checkout now appear only on short-stay (Airbnb) turnovers. General, deep, end-of-lease and other cleans show the property's own day instead.", covered: { tourKey: "admin.jobs.create", version: 2, stepIds: ["when"] } },
    ],
  },
  {
    release: "2026.12.18-cleaning-focus-job-types",
    date: "2026-12-18",
    author: "Cleaning focus by job type and property",
    items: [
      { change: "Today's cleaning focus card is a priority list: each focus with the cleaner's jobs today that it applies to (by property and job type). Cleaners without a matching job see nothing, and the popup on opening a job is gone.", covered: { tourKey: "cleaner.today", version: 5, stepIds: ["focus"] } },
    ],
  },
  {
    release: "2026.12.18-cleaner-permission-lists",
    date: "2026-12-18",
    author: "Cleaner permission lists in Settings",
    items: [
      { change: "On the cleaner job form, Select all on checklist sections shows only for cleaners the office allows (Settings › Accountability › Select all on checklists), as the classic job page already did. Other cleaners tick each item.", noVisibleChange: "No tour step points at Select all; the practice job's checklist is ticked item by item as the tour already shows." },
    ],
  },
  {
    release: "2026.12.17-job-page-shell",
    date: "2026-12-17",
    author: "Job page shell: hero, progress and dock",
    items: [
      { change: "The cleaner job screen's five stage pills become a progress bar: the stage name, Step N of 5 and five segments (done green, current gold). Tapping a finished segment goes back; the dock has no Back button.", covered: { tourKey: "cleaner.job.practice", version: 6, stepIds: ["progress"] } },
      { change: "The floating + moves into one bottom dock with the timer, Pause or Resume and the stage's next step (Clock in, Next, Submit). The practice job now shows the + too.", covered: { tourKey: "cleaner.job.practice", version: 6, stepIds: ["plusExtraPay"] } },
      { change: "The job header becomes a gold hero card (time block, job type and length, property name, date, address, guest countdown, Navigate, Call, Info) that goes compact once the clean has started.", noVisibleChange: "No tour step points at the header; Navigate, Call, Info and the copyable address keep their names and behaviour." },
    ],
  },
  {
    release: "2026.12.17-extra-payments",
    date: "2026-12-17",
    author: "Extra payments: tracking and client invoices",
    items: [
      { change: "The job's + Extra pay request takes photos, says the request is linked to the job number, and lists what the cleaner sent for this job with the office's decision.", covered: { tourKey: "cleaner.job.practice", version: 5, stepIds: ["plusExtraPay"] } },
      { change: "Finance › Adjustments adds search, a client billing filter, the job number link, where each extra's client billing stands, Charge client…, and a Charge the client choice when approving or adding.", noVisibleChange: "The Adjustments tab has no tour; the invoice Send tour's steps and targets are unchanged." },
      { change: "The admin job page adds an Extra payments card listing the job's extras, their status and client billing, with full details.", noVisibleChange: "The admin job detail page has no tour." },
    ],
  },
  {
    release: "2026.12.16-property-whats-here",
    date: "2026-12-16",
    author: "Property page sections, What's here and cleaner suggestions",
    items: [
      { change: "The job's + Quick actions adds \"Property details wrong?\": the cleaner picks a What's here line, says Yes or No, adds a note and sends it to the office as a suggestion.", covered: { tourKey: "cleaner.job.practice", version: 4, stepIds: ["quickActions"] } },
      { change: "The admin property page shows a grouped section list in place of seven tabs, with a new What's here section (Yes, No or Not answered) and Rooms and beds.", noVisibleChange: "The admin property page has no tour; old ?tab= links still open the matching section." },
    ],
  },
  {
    release: "2026.12.14-qa-assigned-only",
    date: "2026-12-14",
    author: "QA inspectors: assigned inspections only",
    items: [
      { change: "A QA inspector sees and opens only inspections assigned to them or that they performed; unassigned jobs and the open pool are no longer listed or claimable.", covered: { tourKey: "qa.today", version: 2, stepIds: ["queue"] } },
      { change: "Inspectors no longer see cleaners' pay rates, so the rework pay suggestion is gone; they enter the amount and the office approves it.", covered: { tourKey: "qa.inspection", version: 2, stepIds: ["rework"] } },
      { change: "Opening an inspection that is not assigned to you says so instead of \"QA job not found\".", noVisibleChange: "Shown only on a refused load; no step points at it and no registered control changed." },
    ],
  },
  {
    release: "2026.12.03-video-any-size",
    date: "2026-12-03",
    author: "Videos: any size, compressed automatically",
    items: [
      { change: "Video questions say \"Any length is fine. Large videos upload in parts and are made smaller automatically.\" under Record video / Choose video; the arrival video lock card adds \"Any length is fine; it is made smaller automatically.\" A very large video shows a plain line that it uploads as it is and that the page must stay open.", noVisibleChange: "The practice job (the toured page) has no video question and no pilots; no step points at these lines and no registered control changed." },
      { change: "The classic cleaner job page no longer refuses videos over 150 MB; its Uploads note says large videos are fine and are made smaller on the server.", noVisibleChange: "Classic (v1) page without a tour." },
    ],
  },
  {
    release: "2026.12.03-cleaner-walk-fixes",
    date: "2026-12-03",
    author: "Cleaner job flow walk fixes",
    items: [
      { change: "Today's focus card explains the focus in the owner's words: one area at every property each week or fortnight, not on the general cleaning list; extra time is arranged with the office.", covered: { tourKey: "cleaner.today", version: 4, stepIds: ["focus"] } },
      { change: "The submitted screen names More › QA feedback (linked) instead of a \"My performance\" page that does not exist.", noVisibleChange: "Wording of one line on the practice job's submitted screen; no step points at it and its controls are unchanged." },
      { change: "Get there › Start driving starts the drive for that job in one press (the route page no longer asks for a second Start driving); clock-in shows \"Getting your location…\" while it waits, asks for the location once, and says first if another job is still on the clock.", noVisibleChange: "Behaviour of existing buttons; the practice job never clocks in or drives, so its toured screens are unchanged." },
    ],
  },
  {
    release: "2026.12.03-uploads-retry-all",
    date: "2026-12-03",
    author: "Cleaner uploads: causes fixed, one Retry all",
    items: [
      { change: "Uploads that did not finish are one line in the activity bar (\"3 uploads did not finish\", Retry all, Show files); the per-file Retry upload, Save original and Why upload failed controls under each question and the red Retry on Bulk photos tiles are gone.", noVisibleChange: "Shown only after a real upload fails; the real job page has no tour and the practice job never uploads, so no toured screen changes." },
    ],
  },
  {
    release: "2026.11.30-photos-any-order",
    date: "2026-11-30",
    author: "Cleaner job flow v2 (owner decision: photos in any order)",
    items: [
      { change: "The practice job's checklist step now says the checklist can be filled in any order: take photos whenever it suits you; the app shows what is still missing.", covered: { tourKey: "cleaner.job.practice", version: 3, stepIds: ["checklist"] } },
      { change: "Pilot New cleaner job flow: the room-by-room stepper (one section at a time, \"Room done — next room\") is gone. After the arrival video every section is open in any order, with a Checklist sections overview (Go to section, Still missing); unconfirmed must-confirm room reminders are listed under Before you submit and the submit route refuses them.", noVisibleChange: "Only on the real job page with the pilot on; the practice job (the toured page) has no pilots and its screen is unchanged." },
      { change: "Settings › Review flags: the photo window (All photos within … minutes, …when there are at least … photos) is removed; Needs review no longer flags \"Photos taken in a few minutes\".", noVisibleChange: "A settings page and a Quality tab, neither of which has a tour." },
    ],
  },
  {
    release: "2026.11.30-cleaning-focus",
    date: "2026-11-30",
    author: "Cleaning focus (pilot)",
    items: [
      { change: "Pilot Cleaning focus: Today shows This fortnight's focus (or This week's focus) while a focus period is active.", covered: { tourKey: "cleaner.today", version: 3, stepIds: ["focus"] } },
      { change: "Pilot Cleaning focus: a popup with the focus when a job in the period opens (Got it), and Focus proof in Wrap up (photos, or Not possible at this property with a reason); submitting waits for it when proof is required.", noVisibleChange: "Only on the real job page with the pilot on; the practice job (the toured page) has no pilots and is unchanged." },
      { change: "Settings › Cleaners & quality › Cleaning focus: plan focus periods, see each period's jobs with proof, not possible and missing; the admin job page shows the job's focus proof.", noVisibleChange: "A new settings page and an admin job page panel, neither of which has a tour; the Settings hub list gains one row." },
    ],
  },
  {
    release: "2026.11.28-cleaner-job-flow-v2",
    date: "2026-11-28",
    author: "Cleaner job flow v2 (pilots)",
    items: [
      { change: "Settings › System › Pilot features: switch new behaviours off, on, or on for chosen people or properties.", noVisibleChange: "A new settings page with no tour; the Settings hub list gains one row." },
      { change: "Pilot Before-you-start extras: open QA issues at the property in the start briefing; Running late and I can't attend in the job + menu before clock-in.", noVisibleChange: "On the real job page with the pilot on; the practice job has no pilots." },
      { change: "Pilot Check-in location: with location turned off, clock-in asks for a reason instead of refusing.", noVisibleChange: "A dialog on the real job page with the pilot on; the practice job has no pilots and records no location." },
      { change: "Pilot New cleaner job flow: while Looks unused waits for the office, Before you submit says Waiting for the office and the job cannot be submitted.", noVisibleChange: "Only on the real job page with the pilot on; the practice job has no pilots." },
      { change: "Pilot New cleaner job flow: Before you submit lists missing items by room, with Camera not working — ask the office; the office allows or declines on the job page.", noVisibleChange: "Only on the real job page with the pilot on (the practice job has no pilots), and on the admin job page, which has no tour." },
      { change: "Pilot Property reminders: reminders the office writes on the property page (Care and planning › Reminders for cleaners) show in the start briefing, at the top of a room, under Before you leave in Wrap up, and under More notes.", noVisibleChange: "Only on the real job page with the pilot on (the practice job has no pilots), and on the property page, which has no tour." },
      { change: "Pilot New cleaner job flow: the checklist stays locked until the arrival video is uploaded, then rooms are worked one at a time (\"Kitchen · 3 of 12\") with what is still missing.", noVisibleChange: "Only on the real job page with the pilot on; the practice job (the toured page) has no pilots and is unchanged." },
    ],
  },
  {
    release: "2026.11.28-turnover-v4-plants-unused",
    date: "2026-11-28",
    author: "Turnover v4, live plants, looks unused",
    items: [
      { change: "Approvals has a Looks unused queue: a cleaner at a turnover that looks unused waits for Clean as normal, Light refresh only or Do not clean, with an optional note.", covered: { tourKey: "admin.approvals", version: 3, stepIds: ["unusedChecks"] } },
      { change: "The cleaner's job + menu has Looks unused — ask the office; the question and the office's answer show on the job screen.", noVisibleChange: "The real job page has no tour; the practice job does not show the + menu." },
      { change: "The start briefing lists \"This property has live plants…\" at properties marked with live plants.", noVisibleChange: "The start briefing dialog is on the real job page, which has no tour." },
      { change: "Property page: Plants marker in the header and a Plants line in Details; Checklist › Amenities explains the live plants switch.", noVisibleChange: "The property page has no tour." },
    ],
  },
  {
    release: "2026.11.23-xero-client-invoice-accounts",
    date: "2026-11-23",
    author: "Xero accounts for client invoices and shopping",
    items: [
      { change: "The invoice's Xero card lists the Xero account each kind of line goes to (sales, repairs, shopping, disbursements, credit notes), or why the push is refused when no sales account is chosen.", covered: { tourKey: "admin.finance.send", version: 5, stepIds: ["xeroAccounts"] } },
      { change: "Settings › Money › Xero: a Client invoices card holds the sales, repairs, shopping recharges, credit notes and agency disbursements accounts; the Invoice defaults card no longer shows the two account fields.", noVisibleChange: "Settings › Xero has no tour; recorded here so the change is listed." },
    ],
  },
  {
    release: "2026.11.23-cleaner-invoice-amendments",
    date: "2026-11-23",
    author: "Cleaner invoice amendments, one-off jobs, Xero cleaner bill accounts",
    items: [
      { change: "Pay › Invoices: an invoice the office amended shows \"Amended by the office\" with each change, the original and amended totals, the reason and the amended PDF.", covered: { tourKey: "cleaner.payRequests", version: 3, stepIds: ["amended"] } },
      { change: "Invoices and pay › Cleaner invoices: rows show \"Amended by the office\" and \"Needs updating in Xero\" pills.", noVisibleChange: "Two status pills on the Cleaner invoices tab only; the Send tour's steps and targets (client invoices) are unchanged." },
      { change: "New invoice refuses \"Unassigned / One-off Jobs\" with a reason saying how to attach each one-off site to its client.", noVisibleChange: "An error message in the existing New invoice preview, shown only for that catch-all client; no control was added or moved." },
    ],
  },
  {
    release: "2026.11.20-property-devices",
    date: "2026-11-20",
    author: "Property devices: Ring, Minut and charge tasks",
    items: [
      { change: "A device charge task shows first on the cleaner's job as High priority; it needs a photo when done, or a reason (with quick picks) when it could not be done, before the job can be submitted.", covered: { tourKey: "cleaner.job.practice", version: 2, stepIds: ["checklist"] } },
      { change: "The Properties item in the admin menu shows how many devices need charging.", noVisibleChange: "A count badge on an existing menu item, the same badge other items carry; no control was added or moved on a toured page." },
    ],
  },
  {
    release: "2026.11.20-lost-found-returns",
    date: "2026-11-20",
    author: "Lost and found: guest link and return requests",
    items: [
      { change: "Clients have a Lost and found page (Your homes) listing items found at their properties and each guest's return request; they can recommend a request.", covered: { tourKey: "welcome.client", version: 2, stepIds: ["lostFound"] } },
    ],
  },
  {
    release: "2026.11.18-pay-requests",
    date: "2026-11-18",
    author: "Pay requests: link, settle, bill the client",
    items: [
      { change: "The pay request panel states whether approving also bills the client, and for how much; it can be switched off for one request.", covered: { tourKey: "admin.approvals", version: 2, stepIds: ["clientBilling"] } },
      { change: "Full details of a pay request (job, decision, where it was paid, client billing, history) with edit, link to a job and mark paid, in Approvals and Decided.", covered: { tourKey: "admin.approvals", version: 2, stepIds: ["decided"] } },
      { change: "Client invoice job lines can carry approved extras: one line, combined total, the extras listed in the description.", covered: { tourKey: "admin.finance.send", version: 4, stepIds: ["lines"] } },
      { change: "A cleaner's pay requests show where each was paid and its history.", covered: { tourKey: "cleaner.payRequests", version: 2, stepIds: ["list"] } },
    ],
  },
  {
    release: "2026.11.18-xero-update",
    date: "2026-11-18",
    author: "Xero grouping and Update in Xero",
    items: [
      { change: "The invoice Xero card gains Update in Xero for an invoice or credit note already in Xero: it re-sends the lines, grouped by property like the PDF, to the same Xero document.", covered: { tourKey: "admin.finance.send", version: 3, stepIds: ["xeroUpdate"] } },
      { change: "The invoice list's row menu offers Update in Xero on rows already in Xero with no payment recorded.", covered: { tourKey: "admin.finance.send", version: 3, stepIds: ["xeroUpdate"] } },
      { change: "An invoice in Xero that is still a draft or approved can have its line order changed (Group by property, or drag within a property); amounts stay locked.", covered: { tourKey: "admin.finance.send", version: 3, stepIds: ["xeroUpdate"] } },
      { change: "Every push to Xero now sends lines in the PDF's property grouping, whichever screen started it.", noVisibleChange: "Changes what Xero receives, not this screen." },
    ],
  },
  {
    release: "2026.11.17-guest-timing",
    date: "2026-11-17",
    author: "Guest timing tags and confirmation",
    items: [
      { change: "Jobs rows, phone cards and board cards say late checkout and early check-in in words (\"Late checkout · start after 11:00\"), instead of EARLY / LATE chips.", covered: { tourKey: "admin.jobs", version: 3, stepIds: ["timing"] } },
      { change: "Command lists today's guest timing under the Today by cleaner bars, and the table view gains a Guest timing column.", covered: { tourKey: "admin.command", version: 2, stepIds: ["guestTiming"] } },
      { change: "Offer cards on the cleaner's Today screen show the guest timing before Accept.", covered: { tourKey: "cleaner.today", version: 2, stepIds: ["offerTiming"] } },
    ],
  },
  {
    release: "2026.11.17-qa-maintenance-tours",
    date: "2026-11-17",
    author: "QA and Maintenance page tours",
    items: [
      { change: "QA Today page tour: figures, visit order (locked when the office set it), starting the next inspection, All inspections.", covered: { tourKey: "qa.today", version: 1, stepIds: ["figures", "visitOrder", "start", "queue", "help"] } },
      { change: "QA inspection page tour: the three steps, the cleaner's photos, damage, grading, rework, pass or fail, AI suggestions.", covered: { tourKey: "qa.inspection", version: 1, stepIds: ["steps", "submitted", "inspect", "grade", "rework", "result", "aiReview"] } },
      { change: "QA Reviews (history) page tour.", covered: { tourKey: "qa.reviews", version: 1, stepIds: ["row", "verdict", "open"] } },
      { change: "Maintenance Today page tour: Accept or Can't take it, Other price, Due today.", covered: { tourKey: "maintenance.today", version: 1, stepIds: ["newAssignment", "price", "due", "help"] } },
      { change: "Maintenance Tickets page tour: by day (today, later, overdue while open) or by stage.", covered: { tourKey: "maintenance.tickets", version: 1, stepIds: ["view", "filters", "days", "card"] } },
      { change: "Maintenance ticket visit page tour: stages, issue, cost, access, travel, clock in, finish photos, complete.", covered: { tourKey: "maintenance.visit", version: 1, stepIds: ["stages", "issue", "cost", "access", "travel", "clockIn", "photos", "complete"] } },
      { change: "The QA and Maintenance welcome screens are unchanged; their Today pages now carry the new tours' controls.", noVisibleChange: "Only data-tour markers were added on Today; recorded for welcome.qa and welcome.maintenance with the script's no-visible-change reason." },
    ],
  },
  {
    release: "2026.11.16-everyday-dialogs",
    date: "2026-11-16",
    author: "Everyday dialogs and sheets",
    items: [
      { change: "One Assign window for Jobs quick assign, the bulk bar, the job page and the Calendar; leave and expired police checks or visas show in the list before saving.", covered: { tourKey: "admin.jobs", version: 2, stepIds: ["unassigned"] } },
      { change: "Record payment window: money facts first and a plain line that nothing is sent to Xero.", noVisibleChange: "Inside the Record payment window only; the Send tour's steps and targets are unchanged." },
      { change: "The admin rail no longer starts with only My profile while permissions load.", noVisibleChange: "Fix: the rail shows the same entries as before, without the empty first moment." },
    ],
  },
  {
    release: "2026.11.16-delivery",
    date: "2026-11-16",
    author: "Delivery profiles",
    items: [
      { change: "The invoice Send box has a Change recipients link to the client's delivery profile (who gets its invoices and reports).", covered: { tourKey: "admin.finance.send", version: 2, stepIds: ["send"] } },
    ],
  },
  {
    release: "2026.11.16",
    date: "2026-11-16",
    author: "Tutorials launch",
    items: [
      { change: "Help (?) added to every portal header: replay this page's tour, walkthroughs, Show tours.", noVisibleChange: "New feature: the tours themselves are its introduction." },
      { change: "Welcome screens for every role on first sign-in.", covered: { tourKey: "welcome.cleaner", version: 1, stepIds: ["hello", "three", "practice"] } },
      { change: "Command, Jobs and Approvals page tours for the office.", covered: { tourKey: "admin.jobs", version: 1, stepIds: ["filters", "unassigned", "row", "bulk", "new"] } },
      { change: "Practice walkthroughs: create a job, send an invoice, a cleaner's job from offer to submit, a laundry pickup.", covered: { tourKey: "cleaner.job.practice", version: 1, stepIds: ["accept", "submit"] } },
    ],
  },
];
