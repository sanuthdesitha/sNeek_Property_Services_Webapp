/**
 * Most captures one evidence attach request may carry
 * (`POST /api/cleaner/jobs/[id]/evidence` with `{ items }`).
 *
 * Each item is checked exactly as a single attachment. A batch only shares
 * the job lock, the form resolution and one draft write. Owner report,
 * 2026-12-08: bulk uploads ran at about one photo per second because every
 * photo took its own locked transaction that resolved the whole form and
 * rewrote the whole draft, one after another.
 */
export const EVIDENCE_ATTACH_BATCH_MAX = 25;
