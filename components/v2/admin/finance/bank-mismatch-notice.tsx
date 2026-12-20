import Link from "next/link";
import { EToneNotice } from "@/components/v2/ui/tone-band";
import type { BankMismatchRow } from "@/lib/banking/bank-records";

/**
 * People whose two bank records disagree, shown above pay runs. It names the
 * people only: the numbers stay on each person's account page, where they are
 * confirmed and typed again.
 */
export function BankMismatchNotice({ rows }: { rows: BankMismatchRow[] }) {
  if (rows.length === 0) return null;
  const title =
    rows.length === 1 ? "1 person has bank details to confirm" : `${rows.length} people have bank details to confirm`;
  return (
    <EToneNotice tone="problem" title={title} role="alert">
      <p>
        Their payroll bank and profile bank are different. Pay runs and cleaner invoices use the payroll bank. Confirm
        the right numbers with each person before paying.
      </p>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {rows.map((row) => (
          <li key={row.userId}>
            <Link className="font-[600] underline" href={`/v2/admin/accounts/users/${encodeURIComponent(row.userId)}`}>
              {row.name}
            </Link>
          </li>
        ))}
      </ul>
    </EToneNotice>
  );
}
