import { readFileSync } from "node:fs";
import { join } from "node:path";

import { test, expect } from "@playwright/test";

// US-02 acceptance: selecting a gallery card swaps the playground character
// in place — no navigation, no reload. The test serves a two-entry manifest
// (real knight + the raw spike GLBs as a second character) via route
// interception, so it passes even while the real manifest has one entry.
// The knight comes from the COMMITTED manifest so its hashed asset paths
// always match the files on disk — hardcoding a hash broke on every
// gallery regeneration.
const realKnight = (
  JSON.parse(
    readFileSync(join(process.cwd(), "public", "gallery", "manifest.json"), "utf8"),
  ) as Array<{ slug: string; glbPath: string }>
).find((entry) => entry.slug === "knight");
if (!realKnight) throw new Error("gallery.spec.ts: no knight entry in public/gallery/manifest.json");
const KNIGHT_RIG = realKnight.glbPath;

const TEST_MANIFEST = [
  realKnight,
  {
    slug: "spike-knight",
    prompt: "the raw unoptimized spike knight",
    glbPath: "/spike/rig.glb",
    clipPaths: {
      idle: "/spike/animate-idle.glb",
      walk: "/spike/animate-walk.glb",
      run: "/spike/animate-run.glb",
      jump: "/spike/animate-jump.glb",
      emote: "/spike/animate-emote.glb",
    },
    creditTotal: 55,
    generationSeconds: 431,
    stageCredits: { preview: 20, refine: 10, remesh: 5, rig: 5 },
    polyCount: 29015,
  },
];

test("clicking a gallery card swaps the character without a reload", async ({ page }) => {
  await page.route("**/gallery/manifest.json", (route) =>
    route.fulfill({ json: TEST_MANIFEST }),
  );

  await page.goto("/");

  // Both cards render — count must equal manifest entry count.
  await expect(page.getByTestId("gallery-card-knight")).toBeVisible();
  await expect(page.getByTestId("gallery-card-spike-knight")).toBeVisible();

  // First entry is on stage once its GLBs bind.
  await page.waitForFunction(
    (rig) => window.__ptpCharacterRig === rig,
    KNIGHT_RIG,
    { timeout: 120_000 },
  );

  // Marker survives only if no navigation/reload happens.
  await page.evaluate(() => {
    (window as unknown as { __ptpNavMarker: number }).__ptpNavMarker = 1;
  });

  await page.getByTestId("gallery-card-spike-knight").click();

  await page.waitForFunction(() => window.__ptpCharacterRig === "/spike/rig.glb", undefined, {
    timeout: 120_000,
  });

  const marker = await page.evaluate(
    () => (window as unknown as { __ptpNavMarker?: number }).__ptpNavMarker,
  );
  expect(marker).toBe(1);

  // The swapped-in character is alive: controls still move it (US-02 req 3).
  await page.waitForFunction(() => window.__ptpCharacterPosition !== undefined);
  const before = await page.evaluate(() => [...window.__ptpCharacterPosition!]);
  await page.keyboard.down("KeyW");
  // Polled, not slept: software-rendered WebGL covers far less ground per second.
  await expect
    .poll(async () => {
      const after = await page.evaluate(() => [...window.__ptpCharacterPosition!]);
      return Math.hypot(after[0] - before[0], after[2] - before[2]);
    })
    .toBeGreaterThan(0.2);
  await page.keyboard.up("KeyW");
});

test("a broken manifest degrades to an inline error, not a crash", async ({ page }) => {
  await page.route("**/gallery/manifest.json", (route) =>
    route.fulfill({ status: 500, body: "boom" }),
  );

  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));

  await page.goto("/");

  await expect(page.getByTestId("gallery-strip")).toContainText(/manifest didn't load/i);
  // The scene still gives the visitor a character (spike fallback).
  await page.waitForFunction(() => window.__ptpCharacterRig === "/spike/rig.glb", undefined, {
    timeout: 120_000,
  });
  expect(errors).toEqual([]);
});

test("game-ready character.glb downloads as one real file", async ({ page }) => {
  await page.goto("/");
  // First gallery entry's card on stage → its download disclosure (desktop-only UI).
  await page.getByTestId("gallery-download-toggle-knight").click();

  // Regression guard: the game-ready row's label ("game-ready · X.X MB") must
  // not clip — it wraps (break-words) instead of the other rows' truncate,
  // so its label span's content must never exceed its box.
  const row = page.getByTestId("gallery-download-knight.glb");
  const overflow = await row.evaluate((link) => {
    const label = link.querySelector("span:last-child");
    if (!label) throw new Error("game-ready row is missing its label span");
    return { scrollWidth: label.scrollWidth, clientWidth: label.clientWidth };
  });
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);

  const downloadPromise = page.waitForEvent("download");
  await row.click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("knight.glb");
  const path = await download.path();
  const { statSync } = await import("node:fs");
  expect(statSync(path!).size).toBeGreaterThan(1024 * 1024); // a real merged file, not a stub
});
