import { test, expect, type Page, type Route } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { RIGGING_PATH, TASKS_PATH } from "../lib/meshy/client";
import { createEmptyRun } from "../lib/meshy/pipeline";
import { STORAGE_KEY as RUN_STORAGE_KEY, STORAGE_VERSION } from "../lib/meshy/storage";
import type { PipelineRun, StageId, StageState } from "../lib/meshy/types";
import { KEY_STORAGE_KEY } from "../components/pipeline/store";

// US-06 acceptance: every failure and wait state renders honest, in-rail copy
// from seeded run snapshots, and the retry click path re-creates ONLY the
// failed stage through the proxy (intercepted — no live API, no real spend).

const FAKE_KEY = "msy_not_a_real_key";

function makeRun(
  status: "running" | "failed",
  overrides: Partial<Record<StageId, Partial<StageState>>>,
  runOverrides: Partial<PipelineRun> = {},
): PipelineRun {
  const run = createEmptyRun("a bronze knight with a tower shield");
  for (const [stage, patch] of Object.entries(overrides)) {
    Object.assign(run.stages[stage as StageId], patch);
  }
  const startedAt = Date.now() - 300_000;
  return {
    ...run,
    status,
    startedAt,
    completedAt: status === "running" ? null : startedAt + 240_000,
    creditsSpent: 16,
    ...runOverrides,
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

async function seedKey(page: Page): Promise<void> {
  await page.addInitScript(
    ([key, value]) => {
      window.sessionStorage.setItem(key, value);
    },
    [KEY_STORAGE_KEY, FAKE_KEY] as const,
  );
}

const succeededStage = (id: string, credits: number, offset: number): Partial<StageState> => ({
  status: "succeeded",
  taskId: id,
  progress: 100,
  creditCost: credits,
  modelUrl: `https://assets.meshy.test/${id}.glb`,
  startedAt: Date.now() - 300_000 + offset,
  completedAt: Date.now() - 300_000 + offset + 82_000,
});

const checkedStage: Partial<StageState> = {
  ...succeededStage("check-0002", 1, 82_000),
  modelUrl: null,
  rigCheck: { riggable: true, animatable: true, animation_type: "biped", reasons: [] },
};

function failedAtRig() {
  return makeRun("failed", {
    mesh: succeededStage("mesh-0001", 10, 0),
    check: checkedStage,
    texture: succeededStage("texture-0003", 10, 90_000),
    rig: {
      status: "failed",
      taskId: "rig-0004",
      creditCost: 0, // auto-refund
      error: "Pose estimation failed",
      errorCode: "model_not_riggable",
      startedAt: Date.now() - 60_000,
      completedAt: Date.now() - 30_000,
    },
  });
}

test("rig failure: verbatim error, auto-refund note, explainer, retry economics", async ({
  page,
}) => {
  await seedRun(page, failedAtRig());
  await seedKey(page);
  await page.goto("/");

  const panel = page.getByTestId("stage-failure-rig");
  await expect(panel).toBeVisible();
  // Meshy's task_error verbatim — never rewritten.
  await expect(page.getByTestId("stage-error-rig")).toHaveText("Pose estimation failed");
  // The DevEx teaching moment appears with every failure.
  await expect(panel).toContainText("Failed tasks auto-refund. This stage cost 0 credits.");
  // An unriggable mesh is input-shaped, not a bug — and a retry reuses the mesh.
  await expect(page.getByTestId("stage-explainer-rig")).toContainText("A retry reuses that mesh.");
  // Retry economics, honestly: only the failed stage's credits, kept stages named.
  await expect(page.getByTestId("stage-retry-rig")).toHaveText("Retry rig — 5 credits.");
  await expect(page.getByTestId("stage-kept-rig")).toHaveText("Mesh, check, texture are kept.");
});

test("moderated prompt: says a retry sends the same words; nothing upstream to keep", async ({
  page,
}) => {
  await seedRun(
    page,
    makeRun(
      "failed",
      {
        mesh: {
          status: "failed",
          taskId: "mesh-0001",
          creditCost: 0,
          error: "The prompt was rejected by moderation.",
          errorCode: "moderation_blocked",
          startedAt: Date.now() - 60_000,
          completedAt: Date.now() - 50_000,
        },
      },
      { creditsSpent: 0 },
    ),
  );
  await seedKey(page);
  await page.goto("/");

  await expect(page.getByTestId("stage-error-mesh")).toHaveText(
    "The prompt was rejected by moderation.",
  );
  await expect(page.getByTestId("stage-explainer-mesh")).toContainText("same words");
  await expect(page.getByTestId("stage-retry-mesh")).toHaveText("Retry mesh — 10 credits.");
  // First stage — no kept line to render.
  await expect(page.getByTestId("stage-kept-mesh")).toHaveCount(0);
});

test("retry click re-creates only the failed stage, reusing upstream task ids", async ({
  page,
}) => {
  await seedRun(page, failedAtRig());
  await seedKey(page);

  const proxyCalls: string[] = [];
  await page.route("**/api/meshy/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/meshy", "");
    proxyCalls.push(`${request.method()} ${path}`);
    if (request.method() === "POST" && path === RIGGING_PATH) {
      await route.fulfill({ json: { id: "rig-9999", status: "PENDING", progress: 0 } });
      return;
    }
    if (request.method() === "GET" && path === `${TASKS_PATH}/rig-9999`) {
      await route.fulfill({
        json: { id: "rig-9999", status: "IN_PROGRESS", progress: 25 },
      });
      return;
    }
    await route.fulfill({ status: 500, json: { message: `unexpected call ${path}` } });
  });

  await page.goto("/");
  await expect(page.getByTestId("stage-row-rig")).toHaveAttribute("data-kind", "failed");

  await page.getByTestId("stage-retry-rig").click();

  // The rail flips out of "failed" on the click and the rig re-runs.
  await expect(page.getByTestId("stage-row-rig")).toHaveAttribute("data-kind", "running", {
    timeout: 15_000,
  });
  await expect(page.getByTestId("stage-failure-rig")).toHaveCount(0);
  // Upstream stages stay succeeded on screen — their results are reused.
  for (const stage of ["mesh", "check", "texture"] as const) {
    await expect(page.getByTestId(`stage-row-${stage}`)).toHaveAttribute(
      "data-kind",
      "succeeded",
    );
  }

  // The proxy saw the rig re-create and nothing upstream: no re-spend.
  expect(proxyCalls.filter((call) => call.startsWith("POST "))).toEqual([`POST ${RIGGING_PATH}`]);
});

test("rate limit: the active row backs off with visible mono seconds", async ({
  page,
}) => {
  await seedRun(
    page,
    makeRun(
      "running",
      {
        mesh: succeededStage("mesh-0001", 10, 0),
        check: checkedStage,
        texture: {
          status: "running",
          taskId: "texture-0003",
          progress: 30,
          startedAt: Date.now() - 60_000,
        },
      },
      // Backoff window still open — ticks no-op, no network in this test.
      { rateLimitBackoffMs: 16_000, nextPollAt: Date.now() + 600_000 },
    ),
  );
  await seedKey(page);
  await page.goto("/");

  const texture = page.getByTestId("stage-row-texture");
  await expect(texture).toHaveAttribute("data-kind", "backoff");
  await expect(texture).toContainText("backing off · 16s");
  // Only the active row carries the overlay.
  await expect(page.getByTestId("stage-row-mesh")).toHaveAttribute("data-kind", "succeeded");
});

test("task limit: queue-full on the blocked row, distinct from a queue position", async ({
  page,
}) => {
  await seedRun(
    page,
    makeRun(
      "running",
      {
        mesh: succeededStage("mesh-0001", 10, 0),
        check: checkedStage,
        texture: succeededStage("texture-0003", 10, 90_000),
        // rig create bounced off the account's task limit — no task yet.
      },
      { waitingForQueue: true, nextPollAt: Date.now() + 600_000 },
    ),
  );
  await seedKey(page);
  await page.goto("/");

  const rig = page.getByTestId("stage-row-rig");
  await expect(rig).toHaveAttribute("data-kind", "queue-full");
  await expect(rig).toContainText("queue full — waiting");
  // Distinct state from US-03b's per-task queue position ("queued") by contract:
  // different data-kind, different glyph, different copy.
  await expect(rig).not.toContainText("in queue");
});

test("failure panel is axe-clean (WCAG 2.1 AA)", async ({ page }) => {
  // Reduced motion strips the entrance transitions so axe never samples a
  // row mid-fade (semi-transparent text blends toward the backdrop and
  // false-fails contrast). Colors are identical in both motion modes.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seedRun(page, failedAtRig());
  await seedKey(page);
  await page.goto("/");
  await expect(page.getByTestId("stage-failure-rig")).toBeVisible();

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .include('[data-testid="live-pipeline"]')
    .analyze();

  expect(results.violations).toEqual([]);
});
