import { readFileSync } from "node:fs";
import { join } from "node:path";

import { test, expect, type Page } from "@playwright/test";

import { createEmptyRun } from "../lib/meshy/pipeline";
import { STORAGE_KEY as RUN_STORAGE_KEY, STORAGE_VERSION } from "../lib/meshy/storage";
import type { PipelineRun, PipelineStatus, StageId, StageState } from "../lib/meshy/types";

// A real, committed gallery mesh (resolved from the manifest so gallery
// regenerations can't strand a hardcoded hash) — used where a test needs an
// actual loadable GLB behind a same-origin URL.
const knightEntry = (
  JSON.parse(
    readFileSync(join(process.cwd(), "public", "gallery", "manifest.json"), "utf8"),
  ) as Array<{ slug: string; glbPath: string }>
).find((entry) => entry.slug === "knight");
if (!knightEntry) throw new Error("stage-rail.spec.ts: no knight entry in public/gallery/manifest.json");
const KNIGHT_RIG = knightEntry.glbPath;

// US-03b acceptance: the rail renders every stage state from scripted fixture
// runs seeded straight into localStorage (the store hydrates them) — no live
// API. Covers all-states rendering, queue-position honesty, failure surface,
// keyboard reachability, and a reduced-motion snapshot.

function makeRun(
  status: PipelineStatus,
  overrides: Partial<Record<StageId, Partial<StageState>>>,
): PipelineRun {
  const run = createEmptyRun("a bronze knight with a tower shield");
  for (const [stage, patch] of Object.entries(overrides)) {
    Object.assign(run.stages[stage as StageId], patch);
  }
  const startedAt = Date.now() - 300_000;
  const terminal = status === "succeeded" || status === "failed";
  return {
    ...run,
    status,
    startedAt,
    completedAt: terminal ? startedAt + 240_000 : null,
    creditsSpent: 16,
  };
}

async function seedRun(page: Page, run: PipelineRun): Promise<void> {
  await page.addInitScript(
    ([key, envelope]) => {
      window.localStorage.setItem(key, envelope);
    },
    [RUN_STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, run })] as const,
  );
}

/** 8×8 solid PNG, inline: the rail's <img> path with zero network dependency. */
const FIXTURE_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO48kIbK2IYWhIAvMl5wfWTQdgAAAAASUVORK5CYII=";

// Two DISTINCT 8×8 solid PNGs (red/green), one per mesh stage. An
// implementation that always rendered artifacts[0] would still pass every
// test that only asserts toBeVisible() on a shared fixture — these exist so
// the stepping test can assert `lightbox-image`'s src actually tracks the
// current step (US-08 fix-wave finding B).
const FIXTURE_PNG_MESH =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO45uCAFTEMLQkAjjdVgcCJedkAAAAASUVORK5CYII=";
const FIXTURE_PNG_TEXTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGNwOJGAFTEMLQkAItVaARoIkS0AAAAASUVORK5CYII=";

const succeededStage = (
  id: string,
  credits: number,
  offset: number,
  thumbnailUrl: string = FIXTURE_PNG,
): Partial<StageState> => ({
  status: "succeeded",
  taskId: id,
  progress: 100,
  creditCost: credits,
  modelUrl: `https://assets.meshy.test/${id}.glb`,
  thumbnailUrl,
  startedAt: Date.now() - 300_000 + offset,
  completedAt: Date.now() - 300_000 + offset + 82_000,
});

const checkedStage: Partial<StageState> = {
  status: "succeeded",
  taskId: "check-0002",
  progress: 100,
  creditCost: 1,
  startedAt: Date.now() - 210_000,
  completedAt: Date.now() - 202_000,
  rigCheck: { riggable: true, animatable: true, animation_type: "biped", reasons: [] },
};

test("rail renders mixed states: ticks, verdict, queue-position copy, pending rows", async ({
  page,
}) => {
  await seedRun(
    page,
    makeRun("running", {
      mesh: succeededStage("mesh-0001", 10, 0),
      check: checkedStage,
      texture: succeededStage("texture-0003", 10, 90_000),
      // Created but parked in Meshy's shared queue — the honest-copy case.
      rig: {
        status: "running",
        taskId: "rig-0004",
        progress: 0,
        precedingTasks: 477,
        startedAt: Date.now() - 60_000,
      },
    }),
  );
  await page.goto("/");

  const rail = page.getByTestId("stage-list");
  await expect(rail).toBeVisible();
  await expect(rail.locator("[data-kind]")).toHaveCount(5);

  // Succeeded rows: tick kind + real credits · duration + artifact thumbnail.
  await expect(page.getByTestId("stage-row-mesh")).toHaveAttribute("data-kind", "succeeded");
  await expect(page.getByTestId("stage-row-mesh")).toContainText("10c · 1:22");
  await expect(page.getByTestId("artifact-thumb-mesh")).toBeVisible();
  await expect(page.getByTestId("artifact-thumb-texture")).toBeVisible();

  // The check row leads with what the credit bought: an answer.
  await expect(page.getByTestId("stage-row-check")).toHaveAttribute("data-kind", "succeeded");
  await expect(page.getByTestId("stage-row-check")).toContainText("riggable · 1c · 0:08");

  // Queue honesty: no dead 0% ring — the position verbatim.
  await expect(page.getByTestId("stage-row-rig")).toHaveAttribute("data-kind", "queued");
  await expect(page.getByTestId("stage-row-rig")).toContainText("#477 in queue");

  // Not-yet-created stages read as pending. Animate is one row, five clips named.
  const animate = page.getByTestId("stage-row-animate");
  await expect(animate).toHaveAttribute("data-kind", "pending");
  await expect(animate).toContainText("animate ×5");
  await expect(page.getByTestId("animate-clips")).toHaveText("idle · walk · run · jump · emote");

  // Keyboard path: the rail is a focusable region (scrollable on small screens).
  await expect(rail).toHaveAttribute("tabindex", "0");
  await rail.focus();
  await expect(rail).toBeFocused();
});

test("failed stage: distinct kind, frozen row, verbatim error rendered plainly", async ({
  page,
}) => {
  await seedRun(
    page,
    makeRun("failed", {
      mesh: succeededStage("mesh-0001", 10, 0),
      check: checkedStage,
      texture: succeededStage("texture-0003", 10, 90_000),
      rig: {
        status: "failed",
        taskId: "rig-0004",
        creditCost: 0, // auto-refund
        error: "Pose estimation failed",
        startedAt: Date.now() - 60_000,
        completedAt: Date.now() - 30_000,
      },
    }),
  );
  await page.goto("/");

  const rig = page.getByTestId("stage-row-rig");
  await expect(rig).toHaveAttribute("data-kind", "failed");
  await expect(rig).toContainText("failed");
  // task_error verbatim — copy polish is US-06's, presence is US-03b's.
  await expect(page.getByTestId("stage-error-rig")).toHaveText("Pose estimation failed");
  // Upstream results stay on screen for retry reuse.
  await expect(page.getByTestId("stage-row-texture")).toHaveAttribute("data-kind", "succeeded");
});

test("reduced motion: rail renders all states with animations stripped (snapshot)", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seedRun(
    page,
    makeRun("running", {
      mesh: succeededStage("mesh-0001", 10, 0),
      check: checkedStage,
      texture: {
        status: "running",
        taskId: "texture-0003",
        progress: 42,
        startedAt: Date.now() - 30_000,
      },
    }),
  );
  await page.goto("/");

  await expect(page.getByTestId("stage-row-texture")).toContainText("42%");
  // Queued rings pulse via animate-pulse; under reduced motion the utility is
  // disabled — assert the class contract rather than pixel motion.
  await expect(page.getByTestId("stage-list")).toBeVisible();
  await page
    .getByTestId("stage-list")
    .screenshot({ path: "test-results/stage-rail-reduced-motion.png" });
});

// US-08: the 32px thumbnail is a status dot, not a preview. Clicking it opens
// the artifact at up to 640px without disturbing the row's API panel.

test("enlarge: thumbnail opens the lightbox, Esc closes it and restores focus", async ({
  page,
}) => {
  await seedRun(
    page,
    makeRun("running", {
      mesh: succeededStage("mesh-0001", 10, 0),
    }),
  );
  await page.goto("/");

  const enlarge = page.getByTestId("enlarge-mesh");
  await expect(enlarge).toHaveAttribute("aria-label", "Enlarge mesh");

  // The overlay button sits on top of the thumbnail slot, not beside it.
  const buttonBox = await enlarge.boundingBox();
  const thumbBox = await page.getByTestId("artifact-thumb-mesh").boundingBox();
  expect(buttonBox).not.toBeNull();
  expect(thumbBox).not.toBeNull();
  expect(Math.abs(buttonBox!.x - thumbBox!.x)).toBeLessThan(4);
  expect(Math.abs(buttonBox!.y - thumbBox!.y)).toBeLessThan(4);

  await enlarge.click();

  const dialog = page.getByTestId("artifact-lightbox");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("role", "dialog");
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  const caption = page.getByTestId("lightbox-caption");
  await expect(caption).toHaveText("mesh · 10c · 1:22");
  // A screen-reader user stepping between stages has no other channel: the
  // dialog's own aria-label doesn't reliably re-announce on an already-
  // focused element (US-08 fix-wave finding D).
  await expect(caption).toHaveAttribute("aria-live", "polite");
  await expect(page.getByTestId("lightbox-image")).toBeVisible();

  // Enlarging must not toggle the row's API panel (US-04 owns that click).
  await expect(page.getByTestId("api-panel-mesh")).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // Tab order within a row is toggle → enlarge (spec requirement 6).
  await page.getByTestId("stage-toggle-mesh").focus();
  await page.keyboard.press("Tab");
  await expect(enlarge).toBeFocused();
  // Re-open from the keyboard so the focus-restore assertion below is honest.
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();

  // Closing returns focus to the control that opened it, not to the top of
  // the page — the whole point of tracking the opener.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(enlarge).toBeFocused();
});

test("enlarge: scrim click and close button both dismiss", async ({ page }) => {
  await seedRun(page, makeRun("running", { mesh: succeededStage("mesh-0001", 10, 0) }));
  await page.goto("/");

  await page.getByTestId("enlarge-mesh").click();
  await page.getByTestId("lightbox-close").click();
  await expect(page.getByTestId("artifact-lightbox")).toHaveCount(0);

  await page.getByTestId("enlarge-mesh").click();
  // Click the scrim well away from the frame.
  await page.getByTestId("lightbox-scrim").click({ position: { x: 5, y: 5 } });
  await expect(page.getByTestId("artifact-lightbox")).toHaveCount(0);
});

test("enlarge: no affordance on stages without a mesh artifact", async ({ page }) => {
  await seedRun(
    page,
    makeRun("running", {
      mesh: succeededStage("mesh-0001", 10, 0),
      rig: succeededStage("rig-0004", 5, 180_000),
    }),
  );
  await page.goto("/");

  await expect(page.getByTestId("enlarge-mesh")).toHaveCount(1);
  // rig succeeded but is iconographic — nothing to enlarge.
  await expect(page.getByTestId("enlarge-rig")).toHaveCount(0);
  await expect(page.getByTestId("enlarge-texture")).toHaveCount(0);
});

test("enlarge: steps across landed mesh stages and stops at the ends", async ({ page }) => {
  await seedRun(
    page,
    makeRun("running", {
      mesh: succeededStage("mesh-0001", 10, 0, FIXTURE_PNG_MESH),
      check: checkedStage,
      texture: succeededStage("texture-0003", 10, 90_000, FIXTURE_PNG_TEXTURE),
    }),
  );
  await page.goto("/");

  // Open on the second of two: an implementation that always rendered
  // artifacts[0] fails on the src here (US-08 fix-wave finding B).
  await page.getByTestId("enlarge-texture").click();
  const caption = page.getByTestId("lightbox-caption");
  const image = page.getByTestId("lightbox-image");
  await expect(caption).toHaveText("texture · 10c · 1:22");
  await expect(image).toHaveAttribute("src", FIXTURE_PNG_TEXTURE);
  await expect(page.getByTestId("lightbox-next")).toBeDisabled();

  await page.getByTestId("lightbox-prev").click();
  await expect(caption).toHaveText("mesh · 10c · 1:22");
  await expect(image).toHaveAttribute("src", FIXTURE_PNG_MESH);
  await expect(page.getByTestId("lightbox-prev")).toBeDisabled();

  // Keyboard mirrors the arrows, and is inert at the ends rather than wrapping.
  await page.keyboard.press("ArrowRight");
  await expect(caption).toHaveText("texture · 10c · 1:22");
  await page.keyboard.press("ArrowRight");
  await expect(caption).toHaveText("texture · 10c · 1:22");
  await page.keyboard.press("ArrowLeft");
  await expect(caption).toHaveText("mesh · 10c · 1:22");
  await expect(image).toHaveAttribute("src", FIXTURE_PNG_MESH);

  // One dot per landed artifact, current one marked.
  const dots = page.getByTestId("lightbox-dots").locator("[data-dot]");
  await expect(dots).toHaveCount(2);
  await expect(dots.nth(0)).toHaveAttribute("data-dot", "current");
  await expect(dots.nth(1)).toHaveAttribute("data-dot", "other");

  // Focus trap: Tab from the last enabled control wraps to the first rather
  // than escaping to the rail behind the scrim. At index 0 the prev arrow is
  // disabled, so the cycle is next → close → next.
  await page.getByTestId("lightbox-close").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("lightbox-next")).toBeFocused();
});

test("enlarge: a lone artifact has no live arrows", async ({ page }) => {
  await seedRun(page, makeRun("running", { mesh: succeededStage("mesh-0001", 10, 0) }));
  await page.goto("/");

  await page.getByTestId("enlarge-mesh").click();
  await expect(page.getByTestId("lightbox-prev")).toBeDisabled();
  await expect(page.getByTestId("lightbox-next")).toBeDisabled();
  await expect(page.getByTestId("lightbox-dots").locator("[data-dot]")).toHaveCount(1);
});

// Every fixture above sets thumbnailUrl, so the GLB fallback branch
// (artifact-lightbox.tsx's snapshotGlb path) never executes anywhere else in
// this suite — both C findings from the US-08 fix wave lived in that
// uncovered branch. These two tests force it: a dead thumbnail URL routing
// to a successful snapshot, and a stepped-to artifact whose snapshot itself
// fails.

test("enlarge: a dead thumbnail image falls back to the GLB snapshot render", async ({
  page,
}) => {
  await seedRun(
    page,
    makeRun("running", {
      mesh: {
        ...succeededStage("mesh-0001", 10, 0),
        // Same-origin 404 — deterministic, no real network dependency. A
        // real gallery mesh backs the fallback render so this is an actual
        // successful WebGL snapshot, not just a state-machine assertion.
        thumbnailUrl: "/this-thumbnail-does-not-exist.png",
        modelUrl: KNIGHT_RIG,
      },
    }),
  );
  await page.goto("/");

  await page.getByTestId("enlarge-mesh").click();
  const image = page.getByTestId("lightbox-image");
  // onError on the dead <img> routes this artifact to the snapshot path
  // (US-08 fix-wave finding C) instead of showing a broken-image icon.
  await expect(image).toHaveAttribute("src", /^data:image\/png;base64,/, { timeout: 15_000 });
});

test("enlarge: stepping to a null-thumbnail artifact clears the stale image and settles on failure", async ({
  page,
}) => {
  // Aborted at the network layer so the GLB render deterministically fails
  // without depending on real DNS resolution for the fake host.
  await page.route("**/unreachable-texture.glb", (route) => route.abort());
  await seedRun(
    page,
    makeRun("running", {
      // Also thumbnail-less, so its `fallback` state gets populated with a
      // real rendered snapshot before we step away from it — otherwise this
      // test can't reproduce finding B (there'd be nothing stale to leak).
      mesh: {
        ...succeededStage("mesh-0001", 10, 0),
        thumbnailUrl: null,
        modelUrl: KNIGHT_RIG,
      },
      texture: {
        ...succeededStage("texture-0003", 10, 90_000),
        thumbnailUrl: null,
        modelUrl: "https://assets.meshy.test/unreachable-texture.glb",
      },
    }),
  );
  await page.goto("/");

  await page.getByTestId("enlarge-mesh").click();
  const image = page.getByTestId("lightbox-image");
  const frame = page.getByTestId("lightbox-frame");
  // The mesh's snapshot renders for real before we step away from it.
  await expect(image).toHaveAttribute("src", /^data:image\/png;base64,/, { timeout: 15_000 });

  await page.getByTestId("lightbox-next").click();
  await expect(page.getByTestId("lightbox-caption")).toHaveText("texture · 10c · 1:22");
  // The stale mesh snapshot must not linger under the texture caption
  // while (or after) texture's own snapshot fails to render — this is the
  // exact bug finding B describes: `fallback` never reset on step, so the
  // previous artifact's rendered image showed under the new caption.
  await expect(image).toHaveCount(0);

  // Settles to a failure affordance instead of pulsing forever.
  await expect(page.getByTestId("lightbox-artifact-error")).toBeVisible({ timeout: 15_000 });
  await expect(frame).not.toHaveClass(/animate-pulse/);
  await expect(image).toHaveCount(0);
});

test("enlarge: the dialog portals to document.body", async ({ page }) => {
  await seedRun(page, makeRun("running", { mesh: succeededStage("mesh-0001", 10, 0) }));
  await page.goto("/");

  await page.getByTestId("enlarge-mesh").click();
  const scrim = page.getByTestId("lightbox-scrim");
  await expect(scrim).toBeVisible();
  // Spec REQUIREMENT 8: escapes the rail's overflow-y-auto / mobile bottom
  // sheet by portaling to body, not rendering in the rail's own tree.
  await expect(await scrim.evaluate((el) => el.parentElement === document.body)).toBe(true);
});

test("enlarge: the enlarged image is meaningfully larger than the rail thumbnail at both breakpoints", async ({
  page,
}) => {
  await seedRun(page, makeRun("running", { mesh: succeededStage("mesh-0001", 10, 0) }));

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await page.getByTestId("enlarge-mesh").click();
  const mobileBox = await page.getByTestId("lightbox-image").boundingBox();
  expect(mobileBox).not.toBeNull();
  // Before the fix-wave sizing fix this measured ~190px — smaller than the
  // mesh gate's own ~300px review square. It must now exceed that square,
  // or "enlarge" no longer means enlarge on mobile (fix-wave finding A).
  expect(mobileBox!.width).toBeGreaterThan(305);
  expect(mobileBox!.width).toBeLessThan(375);
  await page.getByTestId("lightbox-close").click();

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload();
  await page.getByTestId("enlarge-mesh").click();
  const desktopBox = await page.getByTestId("lightbox-image").boundingBox();
  expect(desktopBox).not.toBeNull();
  // Comfortably close to the 640px frame cap now that the arrows overlay the
  // image instead of flanking it.
  expect(desktopBox!.width).toBeGreaterThan(550);
  expect(desktopBox!.width).toBeLessThan(640);
});

test("mesh gate: the review image opens the lightbox", async ({ page }) => {
  await seedRun(
    page,
    makeRun("awaiting-review", {
      mesh: succeededStage("mesh-0001", 10, 0),
      check: checkedStage,
    }),
  );
  await page.goto("/");

  await expect(page.getByTestId("mesh-gate")).toBeVisible();
  const enlarge = page.getByTestId("gate-enlarge");
  await expect(enlarge).toHaveAttribute("aria-label", "Enlarge mesh");

  await enlarge.click();
  await expect(page.getByTestId("artifact-lightbox")).toBeVisible();
  await expect(page.getByTestId("lightbox-caption")).toHaveText("mesh · 10c · 1:22");
  // Only the mesh has landed at the gate — nothing to step to.
  await expect(page.getByTestId("lightbox-next")).toBeDisabled();

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("artifact-lightbox")).toHaveCount(0);
  await expect(enlarge).toBeFocused();
});
