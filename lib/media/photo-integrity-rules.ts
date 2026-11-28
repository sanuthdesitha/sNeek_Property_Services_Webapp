/**
 * The photo integrity thresholds and the hash distance, in a plain module so
 * the job's QA report (lib/media/photo-integrity-flags.ts) and the "Needs
 * review" list (lib/quality/review/flags.ts) read the same rule. No server
 * imports.
 */

/** Within one job: this many differing bits (of 64) or fewer reads as "looks the same". */
export const SAME_JOB_NEAR_BITS = 2;
/** Across jobs at one property the same spot is photographed every clean, so only near-identical images are flagged. */
export const REUSE_NEAR_BITS = 2;
/** Grace around the job's clock times for the capture-time comparison. */
export const CLOCK_GRACE_MINUTES = 30;

/** Differing bits between two hex hashes of the same length (Infinity when the lengths differ). */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let count = 0;
  for (let index = 0; index < a.length; index++) {
    let nibble = parseInt(a[index], 16) ^ parseInt(b[index], 16);
    while (nibble) { count += nibble & 1; nibble >>= 1; }
  }
  return count;
}
