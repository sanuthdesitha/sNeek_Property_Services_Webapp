import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UrgentStockWorkspace } from "@/components/inventory/urgent-stock-workspace";
vi.mock("@/components/inventory/stay-preparation-panel", () => ({ StayPreparationPanel: () => null }));
const snapshot = { properties: [{ id: "p", name: "Fixture property" }], items: [{ itemId: "paper", item: { name: "Paper", unit: "roll" } }], reports: [], settings: null };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("reports unknown count and purchase quantity as null and retains input and request identity through a retry", async () => {
 const writes: any[] = []; let fail = true;
 vi.stubGlobal("fetch", vi.fn(async (_url, options) => {
  if (options?.method === "POST") { writes.push(JSON.parse(options.body)); return new Response(JSON.stringify(fail ? { error: "Temporary failure" } : {}), { status: fail ? 503 : 200 }); }
  return new Response(JSON.stringify(snapshot));
 }));
 render(<UrgentStockWorkspace isAdmin={false} initialPropertyId="p" />);
 fireEvent.change(await screen.findByLabelText("Item"), { target: { value: "paper" } });
 fireEvent.change(screen.getByLabelText("What is needed and why?"), { target: { value: "Paper is needed; quantity unknown" } });
 fireEvent.click(screen.getByRole("button", { name: "Save report" }));
 expect(await screen.findByRole("alert")).toHaveTextContent("Temporary failure");
 expect(screen.getByLabelText("What is needed and why?")).toHaveValue("Paper is needed; quantity unknown");
 expect(writes[0]).toMatchObject({ propertyId: "p", itemId: "paper", observedCount: null, observedAt: null, purchaseQuantity: null });
 fail = false; fireEvent.click(screen.getByRole("button", { name: "Save report" }));
 await waitFor(() => expect(writes).toHaveLength(2)); expect(writes[1].requestId).toBe(writes[0].requestId);
 await waitFor(() => expect(screen.getByLabelText("What is needed and why?")).toHaveValue(""));
 expect(screen.getByRole("status")).toHaveTextContent("Stock update recorded.");
 expect(screen.queryByText("Administrator reminders")).toBeNull();
});
it("does not offer administrator resolution or imply an acknowledged need is closed", async () => {
 vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...snapshot, reports: [{ id: "r", propertyId: "p", itemId: "paper", itemName: "Paper", stage: "ACKNOWLEDGED", observationDisposition: "UNKNOWN", observedCount: null, purchaseQuantity: null, version: 2 }] }))));
 render(<UrgentStockWorkspace isAdmin={false} initialPropertyId="p" />);
 expect(await screen.findByText("Paper — Acknowledged")).toBeVisible();
 expect(screen.getByRole("button", { name: "Record action" })).toBeVisible();
 expect(screen.queryByRole("option", { name: "Resolve with administrator explanation" })).toBeNull();
});
it("prefills the observation time when a count is typed, keeps a time the person set, and caps it at now (F17/F18)", async () => {
 vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(snapshot))));
 render(<UrgentStockWorkspace isAdmin={false} initialPropertyId="p" />);
 const count = await screen.findByLabelText("Observed count (blank = unknown)");
 const when = screen.getByLabelText("When you observed that count") as HTMLInputElement;
 expect(when).toHaveValue("");
 expect(when.max).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/);
 fireEvent.change(count, { target: { value: "3" } });
 expect(when.value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/);
 expect(new Date(when.value).getTime()).toBeLessThanOrEqual(new Date(when.max).getTime());
 // Blank count = unknown: an automatic time goes away again.
 fireEvent.change(count, { target: { value: "" } });
 expect(when).toHaveValue("");
 fireEvent.change(when, { target: { value: "2026-12-01T09:30:00" } });
 fireEvent.change(count, { target: { value: "5" } });
 expect(when.value.startsWith("2026-12-01T09:30")).toBe(true);
});
