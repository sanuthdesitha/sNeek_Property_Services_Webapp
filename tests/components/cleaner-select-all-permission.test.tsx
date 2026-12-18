import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormRenderer } from "@/components/v2/cleaner/form-renderer";
import { SelectAllRosterSection, ClockOutWithoutFormRosterSection } from "@/components/v2/admin/settings/cleaner-option-rosters";

vi.mock("@/components/v2/cleaner/media-capture", () => ({ MediaCapture: () => null }));
afterEach(cleanup);

const schema = { sections: [{ id: "room", title: "Room", fields: [
  { id: "a", type: "checkbox" as const, label: "Surface cleaned" },
  { id: "b", type: "checkbox" as const, label: "Floor cleaned" },
] }] };

function form(canUseSelectAll?: boolean, onAnswer = vi.fn()) {
  render(<FormRenderer canUseSelectAll={canUseSelectAll} schema={schema} answers={{}} uploads={{}} property={{}} inventoryStock={[]} onAnswer={onAnswer} onUpload={vi.fn()} />);
  return onAnswer;
}

describe("Select all on the cleaner job form", () => {
  it("is hidden for a cleaner the office has not allowed", () => {
    form();
    expect(screen.queryByRole("button", { name: /select all/i })).toBeNull();
    form(false);
    expect(screen.queryByRole("button", { name: /select all/i })).toBeNull();
  });
  it("ticks every checkbox in the section for an allowed cleaner", () => {
    const onAnswer = form(true);
    fireEvent.click(screen.getByRole("button", { name: "Select all", exact: true }));
    expect(onAnswer.mock.calls).toEqual([["a", true], ["b", true]]);
  });
});

describe("cleaner permission lists in Settings › Accountability", () => {
  let fetcher: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).startsWith("/api/admin/users")) return new Response(JSON.stringify([
        { id: "c1", name: "Jane Cleaner", email: "jane@example.test" },
        { id: "c2", name: "Sam Cleaner", email: "sam@example.test" },
      ]));
      return new Response(JSON.stringify({ ok: true, method: init?.method }));
    });
    vi.stubGlobal("fetch", fetcher);
  });

  it.each([
    ["selectAllAllowedCleanerIds", SelectAllRosterSection, "Select all on checklists", "Save select all list"],
    ["clockOutWithoutFormAllowedCleanerIds", ClockOutWithoutFormRosterSection, "Clock out before finishing the form", "Save clock-out list"],
  ] as const)("saves %s with the cleaners switched on", async (key, Section, title, save) => {
    render(<Section initial={["c1"]} readOnly={false} />);
    const sam = await screen.findByRole("switch", { name: `${title}: Sam Cleaner` });
    expect(screen.getByRole("switch", { name: `${title}: Jane Cleaner` })).toHaveAttribute("aria-checked", "true");
    expect(sam).toHaveAttribute("aria-checked", "false");
    fireEvent.click(sam);
    fireEvent.click(screen.getByRole("button", { name: save }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/admin/settings", expect.objectContaining({ method: "PATCH" })));
    const body = JSON.parse(fetcher.mock.calls.find(([url]) => url === "/api/admin/settings")![1].body);
    expect(body).toEqual({ [key]: ["c1", "c2"] });
  });

  it("says the cleaner list failed to load instead of showing no cleaners, and cannot save", async () => {
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: "nope" }), { status: 500 }));
    render(<SelectAllRosterSection initial={[]} readOnly={false} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be loaded");
    expect(screen.queryByText("No active cleaners found.")).toBeNull();
    expect(screen.getByRole("button", { name: "Save select all list" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("switch", { name: "Select all on checklists: Sam Cleaner" })).toBeInTheDocument();
  });

  it("cannot be changed by a read-only viewer", async () => {
    render(<ClockOutWithoutFormRosterSection initial={[]} readOnly />);
    expect(await screen.findByRole("switch", { name: "Clock out before finishing the form: Jane Cleaner" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save clock-out list" })).toBeDisabled();
  });
});
