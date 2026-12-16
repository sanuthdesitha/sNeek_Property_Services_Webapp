"use client";

/**
 * A Yes / No pair (2026-12-16) for answers that can also be "not answered":
 * null shows neither chosen, with a dashed warning border. A radiogroup of two
 * 44px buttons, used by the property's What's here and the cleaner's
 * "Property details wrong?".
 */
export function YesNo({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: boolean | null;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  const options: Array<[boolean, string]> = [[true, "Yes"], [false, "No"]];
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={
        "inline-flex flex-none overflow-hidden rounded-[var(--e-radius)] border " +
        (value === null ? "border-dashed border-[hsl(var(--e-warning))]" : "border-[hsl(var(--e-border-strong))]")
      }
    >
      {options.map(([optionValue, text], index) => {
        const on = value === optionValue;
        return (
          <button
            key={text}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            onClick={() => onChange(optionValue)}
            className={
              "min-h-11 min-w-[3.5rem] px-3 text-[0.8125rem] font-[600] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[hsl(var(--e-ring))] disabled:opacity-60 " +
              (index > 0 ? "border-l border-[hsl(var(--e-border))] " : "") +
              (on
                ? "bg-[hsl(var(--e-primary))] text-[hsl(var(--e-primary-foreground))]"
                : "bg-[hsl(var(--e-surface))] text-[hsl(var(--e-muted-foreground))] hover:text-[hsl(var(--e-foreground))]")
            }
          >
            {text}
          </button>
        );
      })}
    </div>
  );
}

