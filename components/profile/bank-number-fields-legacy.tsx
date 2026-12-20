"use client";

/** The older screens' version of BankNumberFields (components/v2/shared). Same rules. */
import * as React from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { BankNumbers } from "@/lib/banking/bank-details";
import { bankNumberProblems, bankNumbersChanged, type BankNumberDraft } from "@/lib/banking/bank-form";

type Props = {
  draft: BankNumberDraft;
  saved: BankNumbers | null;
  forced?: boolean;
  disabled?: boolean;
  onChange: (next: BankNumberDraft) => void;
};

type FieldSpec = { key: keyof BankNumberDraft; label: string; maxLength: number; again: boolean };

const FIELDS: FieldSpec[] = [
  { key: "bsb", label: "BSB", maxLength: 7, again: false },
  { key: "accountNumber", label: "Account number", maxLength: 12, again: false },
  { key: "bsbConfirm", label: "BSB again", maxLength: 7, again: true },
  { key: "accountNumberConfirm", label: "Account number again", maxLength: 12, again: true },
];

export function BankNumberFieldsLegacy({ draft, saved, forced = false, disabled = false, onChange }: Props) {
  const baseId = React.useId();
  const changed = bankNumbersChanged(draft, saved, forced);
  const problems = bankNumberProblems(draft, saved, forced);
  return (
    <>
      {FIELDS.filter((field) => !field.again || changed).map((field) => {
        const problem = field.again && !draft[field.key] && !forced ? undefined : problems[field.key];
        return (
          <div key={field.key} className="space-y-1.5">
            <Label htmlFor={`${baseId}-${field.key}`}>{field.label}</Label>
            <Input
              id={`${baseId}-${field.key}`}
              className="h-11 rounded-lg"
              inputMode="numeric"
              autoComplete="off"
              maxLength={field.maxLength}
              disabled={disabled}
              value={draft[field.key]}
              aria-invalid={Boolean(problem)}
              onPaste={field.again ? (event) => event.preventDefault() : undefined}
              onChange={(event) => onChange({ ...draft, [field.key]: event.target.value })}
            />
            {field.again ? <p className="text-xs text-muted-foreground">Type it again. Pasting is turned off.</p> : null}
            {problem ? (
              <p role="alert" className="text-xs font-medium text-destructive">
                {problem}
              </p>
            ) : null}
          </div>
        );
      })}
    </>
  );
}
