/** The cleaner's job form permissions card on their profile (2026-12-18). */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JobPermissionsSection } from "@/components/v2/admin/accounts/person/job-permissions-section";

const off = { selectAllAllowedCleanerIds: false, clockOutWithoutFormAllowedCleanerIds: false, noPhotoExemptCleanerIds: false };

function respond(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("job form permissions on the profile", () => {
  it("loads, switches one on and shows it saved", async () => {
    const fetcher = vi.fn((_url: string, init?: RequestInit) =>
      init?.method === "PATCH" ? respond({ permissions: { ...off, selectAllAllowedCleanerIds: true }, canEdit: true }) : respond({ permissions: off, canEdit: true }));
    vi.stubGlobal("fetch", fetcher);
    render(<JobPermissionsSection userId="c1" />);
    const toggle = await screen.findByRole("switch", { name: /Select all on checklists/ });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByRole("switch", { name: /Select all on checklists/ })).toHaveAttribute("aria-checked", "true"));
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string)).toEqual({ permission: "selectAllAllowedCleanerIds", allowed: true });
    expect(screen.getByText(/^Saved\./)).toBeInTheDocument();
  });

  it("keeps the old state and says why when a save fails", async () => {
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) =>
      init?.method === "PATCH" ? respond({ error: "Only an administrator can change these." }, 403) : respond({ permissions: off, canEdit: true })));
    render(<JobPermissionsSection userId="c1" />);
    fireEvent.click(await screen.findByRole("switch", { name: /No photo taken/ }));
    expect(await screen.findByText(/Only an administrator can change these\./)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /No photo taken/ })).toHaveAttribute("aria-checked", "false");
  });

  it("is read-only for a viewer who cannot edit", async () => {
    vi.stubGlobal("fetch", vi.fn(() => respond({ permissions: { ...off, noPhotoExemptCleanerIds: true }, canEdit: false })));
    render(<JobPermissionsSection userId="c1" />);
    const toggle = await screen.findByRole("switch", { name: /No photo taken/ });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(/Only an administrator can change these\./)).toBeInTheDocument();
  });

  it("drops a late answer for the previous cleaner", async () => {
    let releaseFirst!: () => void;
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url.includes("/c1/")) return new Promise<Response>((resolve) => { releaseFirst = () => resolve(new Response(JSON.stringify({ permissions: { ...off, selectAllAllowedCleanerIds: true }, canEdit: true }))); });
      return respond({ permissions: off, canEdit: true });
    }));
    const view = render(<JobPermissionsSection userId="c1" />);
    view.rerender(<JobPermissionsSection userId="c2" />);
    expect(await screen.findByRole("switch", { name: /Select all on checklists/ })).toHaveAttribute("aria-checked", "false");
    await act(async () => releaseFirst());
    expect(screen.getByRole("switch", { name: /Select all on checklists/ })).toHaveAttribute("aria-checked", "false");
  });

  it("offers a retry when loading fails", async () => {
    const fetcher = vi.fn().mockReturnValueOnce(respond({ error: "Could not load the job form permissions." }, 500)).mockReturnValue(respond({ permissions: off, canEdit: true }));
    vi.stubGlobal("fetch", fetcher);
    render(<JobPermissionsSection userId="c1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("switch", { name: /Clock out before finishing the form/ })).toBeInTheDocument();
  });
});
