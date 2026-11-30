/**
 * The cleaner + menu (Quick actions) at phone and desktop widths, light and
 * dark, with the real components and the real Tailwind + Estate CSS.
 *
 * Regression (2026-11-30): "Maintenance issue" opened a second dialog that the
 * sheet clipped to its own box — the title and first fields sat under the
 * sheet's backdrop and could not be tapped. Every field must now be the
 * topmost element at its own centre, and a dialog opened from inside the sheet
 * (the lost item timeline) must cover the whole viewport.
 */
import { test, expect, type Page } from "@playwright/test";
import { build } from "esbuild";
import fs from "node:fs/promises";
import path from "node:path";
import postcss from "postcss";
import tailwind from "tailwindcss";

const ORIGIN = "http://localhost:3994";
const LOST_ITEM = {
  id: "lf-1",
  itemName: "Brown wallet",
  foundLocation: "Bedside drawer",
  status: "REPORTED",
  propertyName: "Harbour apartment",
  photos: [],
  createdAt: "2026-11-29T01:00:00.000Z",
};
const AIRBNB_JOB = {
  propertyId: "prop-1",
  jobType: "AIRBNB_TURNOVER",
  property: { address: "1 Harbour St", suburb: "Sydney", state: "NSW", postcode: "2000" },
};

let bundle: string;
let css: string;

test.beforeAll(async () => {
  const built = await build({
    entryPoints: [path.resolve("e2e/cleaner/fixtures/action-fab-overlays-entry.tsx")],
    bundle: true,
    loader: { ".css": "empty" },
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    define: { "process.env": "{}", "process.env.NODE_ENV": '"test"' },
    alias: { "@": process.cwd() },
  });
  bundle = built.outputFiles[0].text;
  const globals = await fs.readFile("app/globals.css", "utf8");
  const processed = await postcss([tailwind({ config: path.resolve("tailwind.config.ts") })]).process(globals, { from: "app/globals.css" });
  css = processed.css + (await fs.readFile("app/v2/estate.css", "utf8"));
});

async function serveFixture(page: Page, maintenancePosts: unknown[]) {
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (!pathname.startsWith("/api/")) {
      const body = `<html><head><meta name="viewport" content="width=device-width,initial-scale=1"/><style>${css}</style></head><body><div id="root"></div><script>${bundle}</script></body></html>`;
      return route.fulfill({ contentType: "text/html", body });
    }
    if (pathname === "/api/jobs/job-1/form") return route.fulfill({ json: { job: AIRBNB_JOB } });
    if (pathname === "/api/maintenance" && request.method() === "POST") {
      maintenancePosts.push(request.postDataJSON());
      return route.fulfill({ status: 201, json: { id: "m-1" } });
    }
    if (pathname === "/api/cleaner/lost-found") return route.fulfill({ json: { items: [LOST_ITEM] } });
    if (pathname === "/api/lost-found/lf-1") {
      return route.fulfill({ json: { ...LOST_ITEM, description: "Cards inside.", resolution: null, events: [] } });
    }
    return route.fulfill({ json: {} });
  });
}

/** True when the control is the topmost element at its own centre — i.e. it can be tapped. */
async function isTappable(page: Page, label: string | RegExp, role?: "button") {
  const control = role ? page.getByRole(role, { name: label }) : page.getByLabel(label, { exact: true });
  await control.scrollIntoViewIfNeeded();
  return control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    const inViewport = box.top >= 0 && box.bottom <= window.innerHeight && box.left >= 0 && box.right <= window.innerWidth;
    return inViewport && top !== null && (top === element || element.contains(top));
  });
}

const VIEWPORTS = [
  { width: 390, height: 700 },
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];

for (const viewport of VIEWPORTS) {
  for (const mode of ["light", "dark"] as const) {
    test(`+ menu maintenance form and nested dialog are fully usable at ${viewport.width}x${viewport.height} ${mode}`, async ({ page }, info) => {
      const maintenancePosts: unknown[] = [];
      await page.setViewportSize(viewport);
      await serveFixture(page, maintenancePosts);
      await page.goto(`${ORIGIN}/?mode=${mode}`);

      await page.getByRole("button", { name: "Quick actions" }).click();
      await page.getByRole("button", { name: /Maintenance issue/ }).click();
      await expect(page.getByLabel("What needs attention?")).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(1);

      const fields = ["What needs attention?", "Category", "Area / room (optional)", "Recommended action", "Priority", "Details (optional)"];
      for (const label of fields) expect(await isTappable(page, label), `${label} can be tapped`).toBe(true);
      expect(await isTappable(page, "Submit report", "button"), "Submit report can be tapped").toBe(true);

      await page.getByLabel("What needs attention?").fill("Cracked bedside lamp");
      await page.getByLabel("Category").selectOption("LIGHTING");
      await page.getByLabel("Area / room (optional)").fill("Master bedroom");
      await page.getByLabel("Recommended action").selectOption("REPAIR");
      await page.getByLabel("Priority").selectOption("HIGH");
      await page.getByLabel("Details (optional)").fill("Shade is split.");
      // Keyboard: the fields follow one another in reading order.
      await page.getByLabel("What needs attention?").focus();
      await page.keyboard.press("Tab");
      await expect(page.getByLabel("Category")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(page.getByLabel("Area / room (optional)")).toBeFocused();
      await page.getByLabel("What needs attention?").scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`maintenance-${viewport.width}x${viewport.height}-${mode}.png`) });
      expect(await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - innerWidth)).toBeLessThanOrEqual(1);

      await page.getByRole("button", { name: "Submit report" }).click();
      await expect(page.getByText("Reported. Added to the maintenance tracker.")).toBeVisible();
      expect(maintenancePosts).toEqual([
        {
          propertyId: "prop-1",
          jobId: "job-1",
          category: "LIGHTING",
          area: "Master bedroom",
          title: "Cracked bedside lamp",
          description: "Shade is split.",
          recommendedAction: "REPAIR",
          priority: "HIGH",
        },
      ]);

      // A dialog opened from inside the sheet covers the viewport, not the sheet.
      await page.getByRole("button", { name: "Back" }).click();
      await page.getByRole("button", { name: /Lost item found/ }).click();
      await page.getByRole("button", { name: /Brown wallet/ }).click();
      const timeline = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Brown wallet" }) }).last();
      await expect(timeline.getByRole("heading", { name: "Brown wallet" })).toBeVisible();
      const box = await timeline.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      });
      expect(box).toEqual({ left: 0, top: 0, width: viewport.width, height: viewport.height });
      const comment = page.getByPlaceholder("Add a comment for the office");
      await comment.scrollIntoViewIfNeeded();
      await comment.fill("Left at the office.");
      await expect(comment).toHaveValue("Left at the office.");
      const headingOnTop = await timeline.getByRole("heading", { name: "Brown wallet" }).evaluate((element) => {
        element.scrollIntoView({ block: "center" });
        const rect = element.getBoundingClientRect();
        const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return top !== null && (top === element || element.contains(top));
      });
      expect(headingOnTop, "nested dialog title is not under the sheet backdrop").toBe(true);
      await page.screenshot({ path: info.outputPath(`nested-dialog-${viewport.width}x${viewport.height}-${mode}.png`) });
    });
  }
}
