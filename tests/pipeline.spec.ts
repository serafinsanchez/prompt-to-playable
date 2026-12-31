import { test, expect, type Page, type Route } from "@playwright/test";

import {
  RETEXTURE_PATH,
  RIG_CHECK_PATH,
  TASKS_PATH,
  TEXT_TO_3D_PATH,
} from "../lib/meshy/client";
import { createEmptyRun } from "../lib/meshy/pipeline";
import { STORAGE_KEY as RUN_STORAGE_KEY, STORAGE_VERSION } from "../lib/meshy/storage";
import type { RigCheck } from "../lib/meshy/types";

// US-03a acceptance: key + prompt starts a run through the browser transport,
// the stage list appears, and a reload resumes from localStorage (task ids) +
// sessionStorage (key) instead of starting over. The proxy is mocked, so no
// test reaches Meshy or spends credits; the unit tests cover the full graph.
const FAKE_KEY = "msy_not_a_real_key";

test("prompt craft hints: action language and held props warn without blocking", async ({
  page,
}) => {
  await page.goto("/");

  // Neutral prompt — no hints.
  await page.getByTestId("prompt-input").fill("a calm robot chef");
  await expect(page.getByTestId("prompt-hint-action")).toHaveCount(0);
  await expect(page.getByTestId("prompt-hint-prop")).toHaveCount(0);

  // The basketball-player failure mode: action pose + fused prop, both hinted.
  await page.getByTestId("prompt-input").fill("a basketball player dunking");
  await expect(page.getByTestId("prompt-hint-action")).toContainText('"dunking"');
  await expect(page.getByTestId("prompt-hint-prop")).toContainText("basketball");

  // Hints advise, never block: with a key the start button stays enabled.
  await page.getByTestId("key-input").fill(FAKE_KEY);
  await expect(page.getByTestId("pipeline-start")).toBeEnabled();
});

/** Seed a run paused at the mesh gate: mesh + check paid for (11 credits), nothing after. */
async function seedGate(
  page: Page,
  rigCheck: RigCheck,
  thumbnailUrl: string | null = null,
): Promise<void> {
  const run = createEmptyRun("a basketball player, full body game character");
  const landed = { status: "succeeded", progress: 100, startedAt: 1, completedAt: 2 } as const;
  Object.assign(run.stages.mesh, landed, { taskId: "mesh-0001", creditCost: 10, thumbnailUrl });
  Object.assign(run.stages.check, landed, { taskId: "check-0002", creditCost: 1, rigCheck });
  Object.assign(run, { status: "awaiting-review", startedAt: 1, creditsSpent: 11 });
  await page.addInitScript(
    ([runKey, envelope, keyValue]) => {
      window.localStorage.setItem(runKey, envelope);
      window.sessionStorage.setItem("prompt-to-playable:meshy-key", keyValue);
    },
    [RUN_STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, run }), FAKE_KEY] as const,
  );
}

test("mesh gate: a riggable mesh offers approve; re-roll restarts the mesh", async ({ page }) => {
  await seedGate(page, {
    riggable: true,
    animatable: true,
    animation_type: "biped",
    reasons: [],
  });
  // Intercepted — the re-roll's create and polls never leave the browser.
  await page.route(`**/api/meshy${TEXT_TO_3D_PATH}`, (route) =>
    route.fulfill({ json: { id: "mesh-0003", status: "PENDING", progress: 0 } }),
  );
  await page.route(`**/api/meshy${TASKS_PATH}/mesh-0003`, (route) =>
    route.fulfill({ json: { id: "mesh-0003", status: "IN_PROGRESS", progress: 25 } }),
  );
  await page.goto("/");

  // The gate holds: verdict + both actions visible, texture untouched,
  // prompt bar reads Paused and refuses a second run.
  await expect(page.getByTestId("mesh-gate")).toBeVisible();
  await expect(page.getByTestId("gate-verdict")).toContainText("riggable");
  await expect(page.getByTestId("mesh-gate")).toContainText("30 credits ride on this mesh.");
  await expect(page.getByTestId("gate-approve")).toBeEnabled();
  await expect(page.getByTestId("gate-reroll")).toHaveText("Re-roll — 11c");
  await expect(page.getByTestId("stage-row-texture")).toHaveAttribute("data-kind", "pending");
  await expect(page.getByTestId("pipeline-start")).toBeDisabled();
  await expect(page.getByTestId("pipeline-start")).toHaveText(/paused/i);

  // Re-roll: the gate closes, a fresh mesh task is created, the old verdict is
  // gone, and the discarded 11 credits stay on the meter.
  await page.getByTestId("gate-reroll").click();
  await expect(page.getByTestId("mesh-gate")).toHaveCount(0);
  await expect(page.getByTestId("stage-row-mesh")).toHaveAttribute("data-kind", "running");
  await expect(page.getByTestId("stage-row-check")).toHaveAttribute("data-kind", "pending");
  await expect(page.getByTestId("run-readout")).toContainText(/11 credits/);
});

for (const riggable of [true, false]) {
  test(`mesh gate on a phone: verdict and next step need no scrolling (${riggable ? "riggable" : "refused"})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    // Any image will do: what matters is that the thumbnail takes its space.
    await page.route("https://assets.meshy.ai/**", (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"/>',
      }),
    );
    await seedGate(
      page,
      {
        riggable,
        animatable: riggable,
        animation_type: riggable ? "biped" : "other",
        reasons: riggable
          ? []
          : [{ code: "no_limbs", message: "No limbs could be found on this model." }],
      },
      "https://assets.meshy.ai/mesh.png",
    );
    await page.goto("/");

    await expect(page.getByTestId("gate-enlarge").locator("img")).toBeVisible();
    await expect(page.getByTestId("gate-verdict")).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("start-over")).toBeInViewport({ ratio: 1 });
    // In the viewport is not enough: the pinned buttons must not cover it.
    const box = async (id: string) => (await page.getByTestId(id).boundingBox())!;
    const verdict = await box("gate-verdict");
    expect(verdict.y + verdict.height).toBeLessThan((await box("gate-reroll")).y);
  });
}

test("mesh gate: a refused mesh shows Meshy's reasons and no way to approve", async ({ page }) => {
  await seedGate(page, {
    riggable: false,
    animatable: false,
    animation_type: "other",
    reasons: [{ code: "no_limbs", message: "No limbs could be found on this model." }],
  });
  await page.goto("/");

  await expect(page.getByTestId("gate-verdict")).toHaveText(
    "Rig check: no. No limbs could be found on this model.",
  );
  await expect(page.getByTestId("gate-approve")).toHaveCount(0);
  await expect(page.getByTestId("gate-reroll")).toBeEnabled();
  // The rail agrees: the check ran, and it isn't a green tick.
  await expect(page.getByTestId("stage-row-check")).toHaveAttribute("data-kind", "refused");
  await expect(page.getByTestId("stage-row-check")).toContainText("can't rig");

  // A re-roll repeats the prompt, so the way to change it has to be here too.
  await page.getByTestId("start-over").click();
  await expect(page.getByTestId("mesh-gate")).toHaveCount(0);
  await expect(page.getByTestId("prompt-input")).toBeEnabled();
});

/** Meshy behind the proxy, minus Meshy: each task runs for one poll, then succeeds. */
async function mockMeshy(page: Page): Promise<void> {
  const outputs: Record<string, { credits: number; output: object }> = {
    "mesh-0001": { credits: 10, output: { model_urls: { glb: "https://assets.meshy.ai/mesh.glb" } } },
    "check-0002": {
      credits: 1,
      output: { riggable: true, animatable: true, animation_type: "biped", reasons: [] },
    },
    "texture-0003": {
      credits: 10,
      output: { model_urls: { glb: "https://assets.meshy.ai/texture.glb" } },
    },
  };
  const created: Record<string, string> = {
    [TEXT_TO_3D_PATH]: "mesh-0001",
    [RIG_CHECK_PATH]: "check-0002",
    [RETEXTURE_PATH]: "texture-0003",
  };
  const polled = new Set<string>();
  await page.route("**/api/meshy/**", (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/meshy", "");
    if (route.request().method() === "POST") {
      const id = created[path];
      return id === undefined
        ? route.fulfill({ status: 500, json: { message: `unexpected create: ${path}` } })
        : route.fulfill({ status: 202, json: { id, status: "PENDING", progress: 0, output: null } });
    }
    const id = path.replace(`${TASKS_PATH}/`, "");
    const done = polled.has(id);
    polled.add(id);
    return route.fulfill({
      json: done
        ? { id, status: "SUCCEEDED", progress: 100, consumed_credits: outputs[id]?.credits, output: outputs[id]?.output }
        : { id, status: "IN_PROGRESS", progress: 40, output: null },
    });
  });
}

test("a run starts, shows its stages, and survives a reload", async ({
  page,
}) => {
  await mockMeshy(page);
  await page.goto("/");

  // No run yet — the panel shows key entry + prompt, no stage list.
  await expect(page.getByTestId("live-pipeline")).toBeVisible();
  await expect(page.getByTestId("stage-list")).toHaveCount(0);

  // Start is disabled until both key and prompt exist.
  await expect(page.getByTestId("pipeline-start")).toBeDisabled();
  await page.getByTestId("key-input").fill(FAKE_KEY);
  await page.getByTestId("prompt-input").fill("a bronze knight with a tower shield");
  await expect(page.getByTestId("pipeline-start")).toBeEnabled();
  await page.getByTestId("pipeline-start").click();

  // The run starts: stage list + readout appear, mesh leaves "pending".
  await expect(page.getByTestId("stage-list")).toBeVisible();
  await expect(page.getByTestId("run-readout")).toBeVisible();
  await expect(page.getByTestId("stage-row-mesh")).toContainText(
    /running|succeeded/,
    { timeout: 30_000 },
  );

  // The run (task ids) is in localStorage; the key is NOT (sessionStorage only).
  const persisted = await page.evaluate((key) => {
    return {
      run: window.localStorage.getItem(key),
      localStorageDump: JSON.stringify(window.localStorage),
      sessionKeyPresent: JSON.stringify(window.sessionStorage).includes("msy_not_a_real_key"),
    };
  }, RUN_STORAGE_KEY);
  expect(persisted.run).not.toBeNull();
  const storedRun = JSON.parse(persisted.run!) as {
    run: { prompt: string; stages: { mesh: { taskId: string | null } } };
  };
  expect(storedRun.run.stages.mesh.taskId).not.toBeNull();
  expect(persisted.localStorageDump).not.toContain(FAKE_KEY);
  expect(persisted.sessionKeyPresent).toBe(true);

  // Reload mid-run: the run resumes from storage instead of resetting.
  await page.reload();
  await expect(page.getByTestId("stage-list")).toBeVisible();
  await expect(page.getByTestId("run-readout")).toBeVisible();
  const resumedTaskId = await page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return null;
    return (JSON.parse(raw) as { run: { stages: { mesh: { taskId: string | null } } } })
      .run.stages.mesh.taskId;
  }, RUN_STORAGE_KEY);
  expect(resumedTaskId).toBe(storedRun.run.stages.mesh.taskId);

  // Polling actually continues after the reload (the machine keeps advancing).
  await expect(page.getByTestId("stage-row-mesh")).toContainText(
    /running|succeeded/,
    { timeout: 30_000 },
  );
});

// US-08 regression: the lightbox's focus-trap effect must run on mount and
// unmount only. StageRail hands it a fresh inline onClose and a fresh artifact
// list on every poll tick; if the effect depended on either, each tick (or each
// landing stage) would tear it down and rebuild it — focus visibly yanked to
// the enlarge button behind the scrim and back. Seeded fixtures never tick, so
// only a live, still-polling run reproduces this. Waits for a real stage to
// land, not for elapsed time.
test("enlarge mid-run: focus stays inside the lightbox while a stage lands behind it", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await mockMeshy(page);
  await page.goto("/");
  await page.getByTestId("key-input").fill(FAKE_KEY);
  await page.getByTestId("prompt-input").fill("a bronze knight with a tower shield");
  await page.getByTestId("pipeline-start").click();

  // Approve the gate so the run keeps ticking into texture — a gated run
  // ("awaiting-review") doesn't poll, so it can't reproduce the bug.
  await expect(page.getByTestId("mesh-gate")).toBeVisible({ timeout: 90_000 });
  await page.getByTestId("gate-approve").click();
  await expect(page.getByTestId("mesh-gate")).toHaveCount(0);

  await page.getByTestId("enlarge-mesh").click();
  const dialog = page.getByTestId("artifact-lightbox");
  await expect(dialog).toBeVisible();
  const dots = page.getByTestId("lightbox-dots").locator("[data-dot]");
  await expect(dots).toHaveCount(1);

  // Record every focusin from here on. Correct behavior: none at all, since
  // nothing moves focus programmatically once the dialog is open and the
  // visitor isn't tabbing. Checking only where focus ends up would miss the
  // bug: the rebuild puts it back on close, where it started.
  await page.evaluate(() => {
    const events: string[] = [];
    (window as unknown as { __focusEvents: string[] }).__focusEvents = events;
    document.addEventListener("focusin", (event) => {
      events.push((event.target as HTMLElement).dataset.testid ?? "unknown");
    });
  });

  // Texture lands — a second artifact, so the count changed as well as `run`.
  await expect(dots).toHaveCount(2, { timeout: 120_000 });
  await expect(page.getByTestId("lightbox-next")).toBeEnabled();

  // Still open — a re-render, not a close — and focus never moved.
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("lightbox-close")).toBeFocused();
  expect(
    await page.evaluate(() => (window as unknown as { __focusEvents: string[] }).__focusEvents),
  ).toEqual([]);
});
