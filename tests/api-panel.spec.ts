import { test, expect, type Page } from "@playwright/test";

import { createEmptyRun } from "../lib/meshy/pipeline";
import { STORAGE_KEY as RUN_STORAGE_KEY, STORAGE_VERSION } from "../lib/meshy/storage";
import { PIPELINE_STAGES } from "../lib/meshy/types";

// US-04 acceptance: any stage row expands (click AND keyboard) to the real
// request behind it — proxy-relative path, chained task ids from the run
// snapshot, masked key header — and the copy button puts a
// runnable curl on the clipboard with inline feedback, no toast.

async function seedChainedRun(page: Page): Promise<void> {
  const base = Date.now() - 300_000;
  const run = createEmptyRun("a bronze knight with a tower shield");
  PIPELINE_STAGES.forEach((stage, i) => {
    // modelUrl stays null: keep thumbnails out of this spec's way.
    Object.assign(run.stages[stage], {
      status: "succeeded",
      taskId: `${stage}-000${String(i + 1)}`,
      progress: 100,
      creditCost: 5,
      startedAt: base + i * 10_000,
      completedAt: base + i * 10_000 + 8_000,
    });
  });
  Object.assign(run, {
    status: "succeeded",
    startedAt: base,
    completedAt: base + 240_000,
    creditsSpent: 25,
  });
  await page.addInitScript(
    ([key, envelope]) => {
      window.localStorage.setItem(key, envelope);
    },
    [RUN_STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, run })] as const,
  );
}

test("texture row expands to the real call with the chained mesh task id", async ({ page }) => {
  await seedChainedRun(page);
  await page.goto("/");

  // Collapsed by default.
  await expect(page.getByTestId("api-panel-texture")).toHaveCount(0);

  const toggle = page.getByTestId("stage-toggle-texture");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  const panel = page.getByTestId("api-panel-texture");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("POST /api/meshy/openapi/v2/retexture");
  await expect(panel).toContainText('"input_task_id": "mesh-0001"');
  await expect(panel).toContainText('"enable_pbr": true');
  // The key never appears — masked header only.
  await expect(panel).toContainText("x-meshy-key: •••");
  await expect(panel).toContainText("5 credits consumed");

  // Collapse again.
  await toggle.click();
  await expect(page.getByTestId("api-panel-texture")).toHaveCount(0);
});

test("the animate row is one call carrying all five action ids", async ({ page }) => {
  await seedChainedRun(page);
  await page.goto("/");

  await page.getByTestId("stage-toggle-animate").click();
  const panel = page.getByTestId("api-panel-animate");
  await expect(panel).toContainText("POST /api/meshy/openapi/v2/animations");
  await expect(panel).toContainText('"rig_task_id": "rig-0004"');
  await expect(panel).toContainText(/"action_ids": \[\s*0,\s*30,\s*14,\s*466,\s*28\s*\]/);
});

test("keyboard expansion + copy curl with inline feedback", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await seedChainedRun(page);
  await page.goto("/");

  // Keyboard path: focus the toggle and open with Enter.
  await page.getByTestId("stage-toggle-mesh").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("api-panel-mesh")).toBeVisible();

  await page.getByTestId("api-copy-mesh").click();
  await expect(page.getByTestId("api-panel-mesh")).toContainText("copied.");

  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard).toContain("curl -X POST https://api.meshy.ai/openapi/v2/text-to-3d");
  expect(clipboard).toContain('-H "Authorization: Bearer $MESHY_API_KEY"');
  expect(clipboard).toContain("a bronze knight with a tower shield");
  // No-toast rule: the "copied." feedback is asserted inline inside the panel
  // above; no toast library exists in this app (no-new-packages constraint).
  // A DOM-wide "no toast" selector is not assertable in dev — Next's dev
  // overlay itself renders a `nextjs-toast` element.
});
