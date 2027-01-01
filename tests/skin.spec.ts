import { readFileSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { patchSkin } from "../lib/glb/patch-skin";
import { readSkin } from "../lib/glb/skin";
import { createEmptyRun } from "../lib/meshy/pipeline";
import { STORAGE_KEY, STORAGE_VERSION } from "../lib/meshy/storage";
import { PIPELINE_STAGES, type PipelineRun } from "../lib/meshy/types";
import { ORIGINAL_JOINTS, ORIGINAL_WEIGHTS } from "../lib/skin/original";
import { createGalleryIO } from "../scripts/pregen/optimize";

// The skin check: find where a character overstretches, compare Meshy's
// weights with the repaired ones, and save a live character repaired.

declare global {
  interface Window {
    __ptpCharacterRig?: string;
    __ptpSkinWeights?: () => "meshy" | "repaired";
  }
}

const PUBLIC = join(process.cwd(), "public");
interface Entry {
  slug: string;
  glbPath: string;
  gameReadyPath?: string;
}
const scout = (JSON.parse(readFileSync(join(PUBLIC, "gallery/manifest.json"), "utf8")) as Entry[]).find(
  ({ slug }) => slug === "goblin-scout",
)!;
/** What a live run hands the app: one GLB, five clips, Meshy's own weights. */
const LIVE_GLB = "/live/character.glb";
const BEFORE = /^\d+ edges overstretch\. Worst: \d+\.\d cm, in the (idle|walk|run|jump|wave)\.$/;

async function rawLiveGlb(): Promise<Buffer> {
  const io = await createGalleryIO();
  const rig = await io.read(join(PUBLIC, scout.glbPath));
  const meshy = readSkin(rig, { joints: ORIGINAL_JOINTS, weights: ORIGINAL_WEIGHTS });
  return Buffer.from(patchSkin(readFileSync(join(PUBLIC, scout.gameReadyPath!)), meshy));
}

async function seedLiveRun(page: Page): Promise<void> {
  const completedAt = Date.now() - 60_000;
  const run: PipelineRun = createEmptyRun("a goblin scout");
  for (const stage of PIPELINE_STAGES) {
    Object.assign(run.stages[stage], { status: "succeeded", taskId: `${stage}-task`, progress: 100 });
  }
  run.stages.rig.modelUrl = LIVE_GLB;
  run.stages.animate.modelUrl = LIVE_GLB;
  const done = { ...run, status: "succeeded", startedAt: completedAt - 180_000, completedAt, creditsSpent: 41 };
  await page.addInitScript(
    ([key, envelope]) => window.localStorage.setItem(key, envelope),
    [STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, run: done })] as const,
  );
}

test("the check finds the stretch, shows the repair, and gives the keyboard back", async ({ page }) => {
  await page.goto("/");
  const toggle = page.getByTestId("skin-toggle");
  await expect(toggle).toBeVisible({ timeout: 60_000 });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  const stretch = page.getByTestId("skin-stretch");
  await expect(stretch).toHaveText(BEFORE, { timeout: 60_000 });
  await expect(page.getByTestId("skin-meshy")).toHaveAttribute("aria-pressed", "true");
  const before = parseInt(await stretch.innerText());

  const axe = await new AxeBuilder({ page }).include('[data-testid="skin-panel"]').analyze();
  expect(axe.violations).toEqual([]);

  await page.getByTestId("skin-repaired").click();
  await expect(page.getByTestId("skin-repairs")).toBeVisible();
  const after = parseInt(await stretch.innerText()) || 0; // "Nothing overstretches…" is zero
  expect(after).toBeLessThan(before / 10);

  // Space must jump, not press the button again.
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);

  await page.getByTestId("skin-paint").click();
  await expect(page.getByTestId("skin-paint")).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(page.getByTestId("skin-panel")).toHaveCount(0);
});

test("it works from the keyboard and starts over for the next character", async ({ page }) => {
  await page.goto("/");
  const toggle = page.getByTestId("skin-toggle");
  await expect(toggle).toBeVisible({ timeout: 60_000 });
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("skin-stretch")).toHaveText(BEFORE, { timeout: 60_000 });
  await expect(toggle).toBeFocused();
  const knight = await page.getByTestId("skin-stretch").innerText();

  await page.getByTestId("gallery-card-goblin-scout").click();
  await expect(page.getByTestId("skin-stretch")).not.toHaveText(knight, { timeout: 60_000 });
  await expect(page.getByTestId("skin-stretch")).toHaveText(BEFORE, { timeout: 60_000 });
});

test("a character left on its rigged weights comes back repaired", async ({ page }) => {
  await page.goto("/");
  const toggle = page.getByTestId("skin-toggle");
  const onStage = (slug: string) =>
    page.waitForFunction((name) => window.__ptpCharacterRig?.includes(name), slug, { timeout: 60_000 });
  await onStage("/knight/");
  const worn = () => page.evaluate(() => window.__ptpSkinWeights?.());
  expect(await worn()).toBe("repaired");
  await toggle.click();
  await expect(page.getByTestId("skin-stretch")).toHaveText(BEFORE, { timeout: 60_000 });
  expect(await worn()).toBe("meshy");
  await page.getByTestId("gallery-card-goblin-scout").click();
  await onStage("/goblin-scout/");
  await toggle.click();
  await page.getByTestId("gallery-card-knight").click();
  await onStage("/knight/");
  await page.waitForTimeout(500); // nothing should change it later, either
  expect(await worn()).toBe("repaired");
});

test("a live character is repaired and saves repaired", async ({ page }) => {
  test.setTimeout(120_000);
  const raw = await rawLiveGlb();
  await page.route(`**${LIVE_GLB}`, (route) => route.fulfill({ body: raw, contentType: "model/gltf-binary" }));
  await seedLiveRun(page);
  await page.goto("/");
  await page.getByTestId("play-generated").click();
  await expect(page.getByTestId("play-generated")).toHaveText("On stage", { timeout: 60_000 });
  await page.getByTestId("skin-toggle").click();
  await expect(page.getByTestId("skin-stretch")).toHaveText(BEFORE, { timeout: 60_000 });

  // A finished run makes the left rail tall, and Save makes the panel tall.
  const box = async (id: string) => (await page.getByTestId(id).boundingBox())!;
  await page.setViewportSize({ width: 900, height: 800 });
  const [rail, hint] = [await box("live-pipeline"), await box("control-hint")];
  expect(rail.y + rail.height).toBeLessThanOrEqual(hint.y);
  await page.setViewportSize({ width: 1280, height: 600 });
  const [panel, save] = [await box("skin-panel"), await box("skin-save")];
  expect(save.y + save.height).toBeLessThanOrEqual(panel.y + panel.height);
  expect(panel.y + panel.height).toBeLessThanOrEqual(600);

  const download = page.waitForEvent("download");
  await page.getByTestId("skin-save").click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe("a-goblin-scout-repaired.glb");

  const io = await createGalleryIO();
  const document = await io.readBinary(new Uint8Array(readFileSync(await saved.path())));
  expect(document.getRoot().listAnimations()).toHaveLength(5);
  const weights = [...readSkin(document).weights];
  const meshy = [...readSkin(await io.readBinary(new Uint8Array(raw))).weights];
  expect(weights).toHaveLength(meshy.length);
  expect(weights.filter((w, i) => Math.abs(w - meshy[i]) > 0.01).length).toBeGreaterThan(100);
});

test("a failed check says so and can be run again", async ({ page }) => {
  await page.addInitScript(() => {
    const Real = window.Worker;
    let first = true;
    // The skin worker is the page's only module worker. The first one dies.
    window.Worker = class extends Real {
      constructor(url: string | URL, options?: WorkerOptions) {
        const broken = first && String(url).includes("worker");
        super(broken ? "data:text/javascript,throw 1" : url, broken ? undefined : options);
        if (broken) first = false;
      }
    };
  });
  await page.goto("/");
  await expect(page.getByTestId("skin-toggle")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("skin-toggle").click();
  await page.getByTestId("skin-retry").click({ timeout: 30_000 });
  await expect(page.getByTestId("skin-stretch")).toHaveText(BEFORE, { timeout: 60_000 });
});
