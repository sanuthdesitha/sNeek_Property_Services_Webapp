import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Invoice previews showed "refused to connect": the app sends
// X-Frame-Options DENY, so a frame pointed at /api/... is refused. Previews are
// now fetched and shown from a blob: URL or a sandboxed srcDoc (2026-12-19).

vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

import { useFramedPreview } from "@/hooks/use-framed-preview";
import { FramedPreviewFrame } from "@/components/v2/ui/framed-preview";
import { SendInvoiceDialog } from "@/components/v2/admin/finance/invoices/send-dialog";

const created: Blob[] = [];
const revoked: string[] = [];

beforeEach(() => {
  created.length = 0;
  revoked.length = 0;
  vi.stubGlobal("URL", Object.assign(URL, {
    createObjectURL: (blob: Blob) => { created.push(blob); return `blob:preview-${created.length}`; },
    revokeObjectURL: (url: string) => { revoked.push(url); },
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function pdfResponse() {
  return new Response(new Blob(["%PDF-1.7"], { type: "application/pdf" }), { status: 200, headers: { "Content-Type": "application/pdf" } });
}

describe("useFramedPreview", () => {
  it("shows a PDF from a blob URL and releases it when closed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => pdfResponse()));
    const { result, unmount } = renderHook(() => useFramedPreview("/api/admin/invoices/1/pdf?inline=1", "pdf"));
    await waitFor(() => expect(result.current.preview.state).toBe("ready"));
    expect(result.current.preview).toMatchObject({ kind: "pdf", url: "blob:preview-1" });
    unmount();
    expect(revoked).toEqual(["blob:preview-1"]);
  });

  it("keeps the server's reason when the PDF could not be made, and retries", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "The PDF could not be created. Reason: timed out" }), { status: 503 }))
      .mockResolvedValueOnce(pdfResponse());
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useFramedPreview("/x.pdf", "pdf"));
    await waitFor(() => expect(result.current.preview).toEqual({ state: "failed", message: "The PDF could not be created. Reason: timed out" }));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.preview.state).toBe("ready"));
  });

  it("refuses an answer that is not a PDF", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html></html>", { status: 200, headers: { "Content-Type": "text/html" } })));
    const { result } = renderHook(() => useFramedPreview("/x.pdf", "pdf"));
    await waitFor(() => expect(result.current.preview).toEqual({ state: "failed", message: "The server did not return a PDF." }));
  });

  it("ignores a late answer for an earlier document", async () => {
    let releaseFirst!: (res: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { releaseFirst = resolve; }))
      .mockImplementationOnce(async () => new Response("<p>second</p>", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { result, rerender } = renderHook(({ href }) => useFramedPreview(href, "html"), { initialProps: { href: "/first" } });
    rerender({ href: "/second" });
    await waitFor(() => expect(result.current.preview).toEqual({ state: "ready", kind: "html", html: "<p>second</p>" }));
    await act(async () => { releaseFirst(new Response("<p>first</p>", { status: 200 })); });
    expect(result.current.preview).toEqual({ state: "ready", kind: "html", html: "<p>second</p>" });
  });

  it("shows HTML only in a sandboxed frame", () => {
    render(<FramedPreviewFrame preview={{ state: "ready", kind: "html", html: "<p>report</p>" }} title="Report preview" href="/r" onRetry={() => {}} className="h-10" />);
    const frame = screen.getByTitle("Report preview");
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("src")).toBeNull();
  });
});

describe("Send invoice window", () => {
  const invoice = { id: "inv-81", invoiceNumber: "INV-0081", client: { id: "c1", name: "Commercial", email: "accounts@example.test" } } as never;

  it("frames the fetched PDF, never the API address, and sends without asking once it shows", async () => {
    let release!: (res: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<SendInvoiceDialog invoice={invoice} resend={false} onClose={() => {}} onDone={() => {}} />);
    expect(screen.getByText("Preparing the preview…")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send invoice to client" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { release(pdfResponse()); });
    await waitFor(() => expect(screen.getByTitle("Invoice preview").getAttribute("src")).toBe("blob:preview-1"));
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Send invoice to client" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Send anyway?")).toBeNull();
    expect(JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))).toEqual({ to: "accounts@example.test" });
  });

  it("says why the preview failed and offers Try again and a new tab", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "The PDF could not be created. Reason: no browser" }), { status: 503 })));
    render(<SendInvoiceDialog invoice={invoice} resend={false} onClose={() => {}} onDone={() => {}} />);
    await screen.findByText("The PDF could not be created. Reason: no browser");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open in a new tab" }).getAttribute("href")).toBe("/api/admin/invoices/inv-81/pdf?inline=1");
  });

  it("still lets the sender send without the preview, after a Send anyway that is recorded", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "The PDF could not be created. Reason: no browser" }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<SendInvoiceDialog invoice={invoice} resend={false} onClose={() => {}} onDone={() => {}} />);
    await screen.findByText("The PDF could not be created. Reason: no browser");
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Send invoice to client" }));
    await screen.findByText("Send anyway?");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Send anyway" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))).toEqual({ to: "accounts@example.test", previewSkipped: true });
  });
});
