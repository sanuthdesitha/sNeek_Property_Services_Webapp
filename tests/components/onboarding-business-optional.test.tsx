/**
 * The business step reads optional for clients (2026-12-18) and required for
 * laundry partners.
 */
import * as React from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { OnboardingFields, EMPTY_ONBOARDING_FORM } from "@/components/v2/onboarding/onboarding-fields";

describe("business step labels", () => {
  it("marks both fields optional for a client", () => {
    render(<OnboardingFields step="business" form={EMPTY_ONBOARDING_FORM} onChange={() => {}} businessOptional />);
    expect(screen.getByText("Your business (optional)")).toBeTruthy();
    expect(screen.getByText("Business name (optional)")).toBeTruthy();
    expect(screen.getByText("ABN (optional)")).toBeTruthy();
    expect(screen.getByText(/Leave both empty for a home clean/)).toBeTruthy();
  });

  it("marks both fields required otherwise", () => {
    render(<OnboardingFields step="business" form={EMPTY_ONBOARDING_FORM} onChange={() => {}} />);
    expect(screen.getByText("Business name *")).toBeTruthy();
    expect(screen.getByText("ABN *")).toBeTruthy();
  });
});
