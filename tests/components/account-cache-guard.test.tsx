// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: mocks.session }));

import { AccountCacheGuard } from "@/components/shared/account-cache-guard";

const deleted: string[] = [];
beforeEach(() => {
  deleted.length = 0;
  window.localStorage.clear();
  vi.stubGlobal("caches", {
    keys: async () => ["pages", "static-js-assets"],
    delete: async (name: string) => { deleted.push(name); return true; },
  });
});

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

it("clears cached signed-in pages when the signed-in person changes, not on every render", async () => {
  mocks.session.mockReturnValue({ status: "authenticated", data: { user: { id: "cleaner-a" } } });
  const view = render(<AccountCacheGuard />);
  await settle();
  expect(deleted).toEqual(["pages"]);

  deleted.length = 0;
  view.rerender(<AccountCacheGuard />);
  await settle();
  expect(deleted).toEqual([]);

  mocks.session.mockReturnValue({ status: "unauthenticated", data: null });
  view.rerender(<AccountCacheGuard />);
  await settle();
  expect(deleted).toEqual(["pages"]);

  deleted.length = 0;
  mocks.session.mockReturnValue({ status: "authenticated", data: { user: { id: "cleaner-b" } } });
  view.rerender(<AccountCacheGuard />);
  await settle();
  expect(deleted).toEqual(["pages"]);
});

it("waits while the session is loading", async () => {
  mocks.session.mockReturnValue({ status: "loading", data: null });
  render(<AccountCacheGuard />);
  await settle();
  expect(deleted).toEqual([]);
});
