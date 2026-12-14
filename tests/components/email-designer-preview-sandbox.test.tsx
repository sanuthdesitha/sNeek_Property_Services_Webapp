/**
 * Security review 2026-12-14: both email designers rendered their live preview
 * in an unsandboxed same-origin frame. The preview now runs in sandbox=""
 * (no scripts, opaque origin), like the client email preview.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { EmailDesigner } from "@/components/admin/templates/email-designer";
import { EstateEmailDesigner } from "@/components/v2/admin/templates/estate-email-designer";
import { defaultDesign } from "@/lib/templates/email-blocks";

describe("email designer previews", () => {
  it("the settings designer preview is fully sandboxed", () => {
    render(<EmailDesigner design={defaultDesign()} onChange={vi.fn()} variables={["userName"]} />);
    const frame = screen.getByTitle("Email preview");
    expect(frame.getAttribute("sandbox")).toBe("");
  });

  it("the Estate designer preview is fully sandboxed", () => {
    render(<EstateEmailDesigner design={defaultDesign()} onChange={vi.fn()} variables={["userName"]} />);
    const frame = screen.getByTitle("Email preview");
    expect(frame.getAttribute("sandbox")).toBe("");
  });
});
