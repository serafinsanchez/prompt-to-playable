import { readFileSync } from "node:fs";
import { join } from "node:path";

import { test, expect, type Page } from "@playwright/test";

import { createEmptyRun } from "../lib/meshy/pipeline";
import { STORAGE_KEY as RUN_STORAGE_KEY, STORAGE_VERSION } from "../lib/meshy/storage";
import { PIPELINE_STAGES, STAGE_CREDITS, type PipelineRun } from "../lib/meshy/types";

// US-05 acceptance: a succeeded run seeded into localStorage renders the
// completion state (receipt + play + download), "Play it" swaps the generated
// character onto the stage, gallery and generated coexist within the session,
// and an expired run degrades to honest copy. GLB URLs are mocked with
// same-origin gallery files so the swap exercises the real loader without
// Meshy's asset host.

/**
 * Same-origin stand-ins for Meshy signed URLs. The gallery's game-ready GLB
 * has the shape of a v2 animate result: one file, five clips, in order.
 * Deliberately NOT the knight — the gallery's default character is the knight
 * (manifest entry 0), and the coexistence test needs the generated rig URL to
 * differ from the stage's. Read from the committed manifest so its hashed
 * paths always match the files on disk.
 */
const scout = (
  JSON.parse(
    readFileSync(join(process.cwd(), "public", "gallery", "manifest.json"), "utf8"),
  ) as Array<{ slug: string; glbPath: string; gameReadyPath?: string }>
).find((entry) => entry.slug === "goblin-scout");
if (scout?.gameReadyPath === undefined) {
  throw new Error("completion.spec.ts: goblin-scout has no game-ready GLB in the gallery manifest");
}
const RIG_GLB = scout.glbPath;
/** Mesh, textures and all five clips: what the stage loads. */
const CHARACTER_GLB = scout.gameReadyPath;

function makeSucceededRun(completedAgoMs: number): PipelineRun {
  const completedAt = Date.now() - completedAgoMs;
  const startedAt = completedAt - 360_000; // exactly 6 minutes of generation
  const run = createEmptyRun("a bronze knight with a tower shield");
  PIPELINE_STAGES.forEach((stage, index) => {
    Object.assign(run.stages[stage], {
      status: "succeeded",
      taskId: `${stage}-task`,
      progress: 100,
      creditCost: STAGE_CREDITS[stage],
      startedAt: startedAt + index * 30_000,
      completedAt: startedAt + index * 30_000 + 25_000,
    });
  });
  run.stages.rig.modelUrl = RIG_GLB;
  run.stages.animate.modelUrl = CHARACTER_GLB;
  return { ...run, status: "succeeded", startedAt, completedAt, creditsSpent: 41 };
}

async function seedRun(page: Page, run: PipelineRun): Promise<void> {
  await page.addInitScript(
    ([key, envelope]) => {
      window.localStorage.setItem(key, envelope);
    },
    [RUN_STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, run })] as const,
  );
}

function stageRig(page: Page): Promise<string | undefined> {
  return page.evaluate(() => window.__ptpCharacterRig);
}

declare global {
  interface Window {
    __ptpCharacterRig?: string;
  }
}

test("completion state renders receipt, play, and download from a succeeded run", async ({
  page,
}) => {
  await seedRun(page, makeSucceededRun(60_000));
  await page.goto("/");

  const completion = page.getByTestId("completion");
  await expect(completion).toBeVisible();
  await expect(page.getByTestId("completion-receipt")).toHaveText(
    "41 credits. 6 minutes. Yours.",
  );
  await expect(page.getByTestId("play-generated")).toBeVisible();
  await expect(page.getByTestId("play-generated")).toHaveText("Play it");
  await expect(page.getByTestId("download-toggle")).toBeVisible();
  await expect(page.getByTestId("download-list")).toBeHidden();
});

test("download disclosure lists the complete character and the bare rig with slug filenames", async ({
  page,
}) => {
  await seedRun(page, makeSucceededRun(60_000));
  await page.goto("/");

  const toggle = page.getByTestId("download-toggle");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  const list = page.getByTestId("download-list");
  await expect(list).toBeVisible();
  await expect(list.locator("a")).toHaveCount(2);

  const slug = "a-bronze-knight-with-a-tower-shield";
  for (const [file, href] of [
    [`${slug}-character.glb`, CHARACTER_GLB],
    [`${slug}-rig.glb`, RIG_GLB],
  ]) {
    const link = page.getByTestId(`download-${file}`);
    await expect(link).toHaveAttribute("href", href);
    await expect(link).toHaveAttribute("download", file);
  }
});

test("play swaps the generated character in; gallery and generated coexist", async ({
  page,
}) => {
  test.setTimeout(120_000); // three full GLB set loads on one dev server
  await seedRun(page, makeSucceededRun(60_000));
  await page.goto("/");

  // A gallery character owns the stage first (US-02 default select).
  await expect.poll(() => stageRig(page), { timeout: 60_000 }).toBeTruthy();
  const galleryRig = (await stageRig(page)) as string;

  // Play it → the run's character takes the stage; the button reports the state.
  await page.getByTestId("play-generated").click();
  await expect.poll(() => stageRig(page), { timeout: 60_000 }).toBe(CHARACTER_GLB);
  await expect(page.getByTestId("play-generated")).toHaveText("On stage");
  await expect(page.getByTestId("play-generated")).toBeDisabled();
  // No gallery card claims the stage while the generated character holds it.
  await expect(page.getByTestId("gallery-card-knight")).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  // Swap to a different gallery character — the stage hands back (req 5)...
  await page.getByTestId("gallery-card-astronaut").click();
  await expect
    .poll(() => stageRig(page), { timeout: 60_000 })
    .not.toBe(CHARACTER_GLB);

  // ...and "Play it" brings your character straight back.
  await page.getByTestId("play-generated").click();
  await expect.poll(() => stageRig(page), { timeout: 60_000 }).toBe(CHARACTER_GLB);
  expect(galleryRig).not.toBe(CHARACTER_GLB);
});

test("a run missing its clips offers downloads but never a dead Play button", async ({
  page,
}) => {
  const run = makeSucceededRun(60_000);
  run.stages.animate.modelUrl = null;
  await seedRun(page, run);
  await page.goto("/");

  await expect(page.getByTestId("completion")).toBeVisible();
  await expect(page.getByTestId("play-generated")).toHaveCount(0);
  await page.getByTestId("download-toggle").click();
  await expect(page.getByTestId("download-list").locator("a")).toHaveCount(1);
});

test("a run past Meshy's 3-day retention shows honest copy, no dead buttons", async ({
  page,
}) => {
  await seedRun(page, makeSucceededRun(4 * 24 * 60 * 60 * 1000));
  await page.goto("/");

  await expect(page.getByTestId("completion")).toBeVisible();
  await expect(page.getByTestId("completion-expired")).toHaveText(
    "Assets expired. Meshy keeps results for 3 days.",
  );
  await expect(page.getByTestId("play-generated")).toHaveCount(0);
  await expect(page.getByTestId("download-toggle")).toHaveCount(0);
  // Start over stays available — the honest exit (US-03a affordance).
  await expect(page.getByTestId("start-over")).toBeVisible();
  // US-09: the playground CTA is the one action that survives expiry.
  await expect(page.getByTestId("playground-cta")).toBeVisible();
});

test("completion card links out to the API playground", async ({ page }) => {
  await seedRun(page, makeSucceededRun(60_000));
  await page.goto("/");

  const cta = page.getByTestId("playground-cta");
  await expect(cta).toBeVisible();
  await expect(cta).toHaveAttribute("href", "https://www.meshy.ai/api-playground");
  await expect(cta).toHaveAttribute("target", "_blank");
  await expect(cta).toHaveAttribute("rel", "noopener");
  await expect(page.getByTestId("playground-cta-caption")).toHaveCount(0);
});

// Clipboard APIs need explicit permissions (Chromium) — scoped to this block.
test.describe("playground CTA clipboard handoff", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });

  test("clicking copies the run's prompt and confirms inline", async ({ page }) => {
    // Keep CI hermetic: the new tab must never actually load meshy.ai.
    await page.context().route("https://www.meshy.ai/**", (route) => route.abort());
    await seedRun(page, makeSucceededRun(60_000));
    await page.goto("/");

    const popupPromise = page.waitForEvent("popup");
    await page.getByTestId("playground-cta").click();
    const popup = await popupPromise;
    await popup.close();

    await page.bringToFront(); // clipboard.readText needs the focused document
    await expect(page.getByTestId("playground-cta-caption")).toHaveText(
      "Prompt copied",
    );
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      "a bronze knight with a tower shield",
    );
  });
});
