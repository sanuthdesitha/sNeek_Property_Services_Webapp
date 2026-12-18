/**
 * Form fingerprints and evidence receipts.
 *
 * A job's form fingerprint (`formRevision`) covers more than the form's
 * fields: the booking's guest summary, office tasks on the job and property
 * details all feed it. Any of those can change while a cleaner is capturing,
 * so a photo or video sent under the fingerprint it was taken with may reach
 * the server after the fingerprint moved on. The server then checks the file
 * against the current form and records it under the current fingerprint,
 * keeping the original in `captureContext`.
 */

export interface RevisionBoundReceipt {
  formRevision: string;
  captureContext?: { formRevision: string };
}

/**
 * Whether a saved receipt is the same capture a request describes: bound
 * under the fingerprint the request carries, under the current one, or first
 * taken under the request's fingerprint and rebound since.
 */
export function receiptBindsCapture(receipt: RevisionBoundReceipt, requestRevision: string, currentRevision: string): boolean {
  return receipt.formRevision === requestRevision
    || receipt.formRevision === currentRevision
    || receipt.captureContext?.formRevision === requestRevision;
}
