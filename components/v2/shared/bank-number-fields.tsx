"use client";

/**
 * BSB and account number, each typed twice. The second entry appears once a
 * number differs from the saved one (or the server asks for it), and cannot be
 * pasted into: the point is a second, separate entry.
 */
import * as React from "react";
import { EField, EInput } from "@/components/v2/admin/estate-kit";
import type { BankNumbers } from "@/lib/banking/bank-details";
import { bankNumberProblems, bankNumbersChanged, type BankNumberDraft } from "@/lib/banking/bank-form";

type Props = {
  draft: BankNumberDraft;
  saved: BankNumbers | null;
  /** The server asked for a second entry (the two bank records disagree). */
  forced?: boolean;
  disabled?: boolean;
  onChange: (next: BankNumberDraft) => void;
};

function Problem({ id, text }: { id: string; text: string | undefined }) {
  if (!text) return null;
  return (
    <p id={id} role="alert" className="text-[0.75rem] font-[550] text-[hsl(var(--e-danger))]">
      {text}
    </p>
  );
}

function blockPaste(event: React.ClipboardEvent<HTMLInputElement>) {
  event.preventDefault();
}

export function BankNumberFields({ draft, saved, forced = false, disabled = false, onChange }: Props) {
  const baseId = React.useId();
  const changed = bankNumbersChanged(draft, saved, forced);
  const problems = bankNumberProblems(draft, saved, forced);
  const set = (key: keyof BankNumberDraft, value: string) => onChange({ ...draft, [key]: value });
  return (
    <>
      <div className="space-y-1">
        <EField label="BSB" hint="6 digits">
          <EInput
            inputMode="numeric"
            autoComplete="off"
            maxLength={7}
            disabled={disabled}
            value={draft.bsb}
            aria-invalid={Boolean(problems.bsb)}
            onChange={(event) => set("bsb", event.target.value)}
          />
        </EField>
        <Problem id={`${baseId}-bsb`} text={problems.bsb} />
      </div>
      <div className="space-y-1">
        <EField label="Account number" hint="6 to 10 digits">
          <EInput
            inputMode="numeric"
            autoComplete="off"
            maxLength={12}
            disabled={disabled}
            value={draft.accountNumber}
            aria-invalid={Boolean(problems.accountNumber)}
            onChange={(event) => set("accountNumber", event.target.value)}
          />
        </EField>
        <Problem id={`${baseId}-account`} text={problems.accountNumber} />
      </div>
      {changed ? (
        <>
          <div className="space-y-1">
            <EField label="BSB again" hint="Type it again. Pasting is turned off.">
              <EInput
                inputMode="numeric"
                autoComplete="off"
                maxLength={7}
                disabled={disabled}
                value={draft.bsbConfirm}
                aria-invalid={Boolean(problems.bsbConfirm)}
                onPaste={blockPaste}
                onChange={(event) => set("bsbConfirm", event.target.value)}
              />
            </EField>
            <Problem id={`${baseId}-bsb-again`} text={draft.bsbConfirm || forced ? problems.bsbConfirm : undefined} />
          </div>
          <div className="space-y-1">
            <EField label="Account number again" hint="Type it again. Pasting is turned off.">
              <EInput
                inputMode="numeric"
                autoComplete="off"
                maxLength={12}
                disabled={disabled}
                value={draft.accountNumberConfirm}
                aria-invalid={Boolean(problems.accountNumberConfirm)}
                onPaste={blockPaste}
                onChange={(event) => set("accountNumberConfirm", event.target.value)}
              />
            </EField>
            <Problem
              id={`${baseId}-account-again`}
              text={draft.accountNumberConfirm || forced ? problems.accountNumberConfirm : undefined}
            />
          </div>
        </>
      ) : null}
    </>
  );
}
