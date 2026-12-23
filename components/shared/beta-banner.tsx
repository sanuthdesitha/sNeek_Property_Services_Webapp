/**
 * The "Beta" strip on every page of a beta site (brief feature 2). Rendered by
 * the root layout only when SNEEK_SITE_MODE=beta; a plain note, not a landmark
 * or heading. Fixed colours so it reads the same in light and dark and on
 * pages outside the Estate skin.
 */
export function BetaBanner() {
  return (
    <div
      role="note"
      aria-label="Beta site"
      className="relative z-[60] w-full bg-[#f5b800] px-4 py-1.5 text-center text-[0.8125rem] font-semibold leading-snug text-[#1a1400]"
    >
      Beta: a test copy of sNeek. Changes here do not reach the live site, and no email, SMS or push is sent.
    </div>
  );
}
