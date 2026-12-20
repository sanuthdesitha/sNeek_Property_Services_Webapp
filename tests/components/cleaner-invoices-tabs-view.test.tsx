import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const m = vi.hoisted(() => ({ view: null as string | null }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/v2/admin/finance",
  useSearchParams: () => new URLSearchParams(m.view ? { view: m.view } : {}),
}));
vi.mock("@/components/v2/admin/cleaner-invoices/cleaner-invoices-workspace", () => ({ CleanerInvoicesWorkspace: () => <p>submitted list</p> }));
vi.mock("@/components/v2/admin/cleaner-invoices/expected-invoices-panel", () => ({ ExpectedInvoicesPanel: () => <p>predicted list</p> }));

import { CleanerInvoicesTabs } from "@/components/v2/admin/cleaner-invoices/cleaner-invoices-tabs";

beforeEach(() => {
  m.view = null;
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe("Cleaner invoices view chosen by a link", () => {
  it("opens Submitted when the link names no view", () => {
    render(<CleanerInvoicesTabs role="ADMIN" />);
    expect(screen.getByText("submitted list")).toBeInTheDocument();
  });

  it("opens Predicted on the first render when the link asks for it, without mounting Submitted", () => {
    m.view = "predicted";
    render(<CleanerInvoicesTabs role="ADMIN" />);
    expect(screen.getByText("predicted list")).toBeInTheDocument();
    expect(screen.queryByText("submitted list")).not.toBeInTheDocument();
  });

  it("lets the chips take over from the link", () => {
    m.view = "predicted";
    render(<CleanerInvoicesTabs role="ADMIN" />);
    fireEvent.click(screen.getByRole("button", { name: "Submitted" }));
    expect(screen.getByText("submitted list")).toBeInTheDocument();
  });

  it("ignores an unknown view", () => {
    m.view = "everything";
    render(<CleanerInvoicesTabs role="ADMIN" />);
    expect(screen.getByText("submitted list")).toBeInTheDocument();
  });
});
