import { test, expect, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createEmptyRun } from '../lib/meshy/pipeline';
import { STORAGE_KEY as RUN_STORAGE_KEY, STORAGE_VERSION } from '../lib/meshy/storage';
import { PIPELINE_STAGES, STAGE_CREDITS, type PipelineRun, type RigCheck } from '../lib/meshy/types';

// Edit this list to cover your key routes.
const ROUTES = ['/'];

const VIEWPORTS = [
  { name: 'mobile', width: 375, height: 667 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1280, height: 720 },
];

async function setup(page: Page, route: string, viewport: { width: number; height: number }) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.goto(route);
  await page.waitForLoadState('networkidle');
}

for (const route of ROUTES) {
  for (const viewport of VIEWPORTS) {
    test(`a11y: ${route} @ ${viewport.name}`, async ({ page }) => {
      await setup(page, route, viewport);

      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();

      if (results.violations.length > 0) {
        console.error(
          `\n❌ a11y violations on ${route} @ ${viewport.name}:\n` +
            JSON.stringify(results.violations, null, 2)
        );
      }

      expect(results.violations).toEqual([]);
    });

    test(`keyboard focus indicators: ${route} @ ${viewport.name}`, async ({ page }) => {
      await setup(page, route, viewport);

      // Tab through up to 25 elements; verify each focused element has a visible indicator.
      let missingIndicator: string | null = null;

      for (let i = 0; i < 25; i++) {
        await page.keyboard.press('Tab');

        const result = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body) return null;
          const styles = window.getComputedStyle(el);
          const tag = el.tagName.toLowerCase();
          const text = (el.textContent || '').slice(0, 40).trim();

          const hasOutline = styles.outline !== 'none' && styles.outlineWidth !== '0px';
          const hasBoxShadow = styles.boxShadow !== 'none';
          const hasBorderChange = styles.borderWidth !== '0px';

          return {
            tag,
            text,
            hasIndicator: hasOutline || hasBoxShadow || hasBorderChange,
          };
        });

        if (!result) break; // Reached end of tab order
        if (!result.hasIndicator) {
          missingIndicator = `<${result.tag}> "${result.text}"`;
          break;
        }
      }

      expect(missingIndicator, `Focusable element has no visible focus indicator: ${missingIndicator}`).toBeNull();
    });
  }
}

// The lightbox, the mesh gate, and the completion card only exist mid- or
// post-run, so the route-level scans above never see them. Seed a run into
// each state and scan the page there.
const STATE_VIEWPORTS = [
  { name: 'mobile', width: 375, height: 667 },
  { name: 'desktop', width: 1280, height: 720 },
];

const FIXTURE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO48kIbK2IYWhIAvMl5wfWTQdgAAAAASUVORK5CYII=';

const BIPED: RigCheck = {
  riggable: true,
  animatable: true,
  animation_type: 'biped',
  reasons: [],
};

/** A run with its first `landed` stages succeeded and the rest pending. */
function seededRun(
  status: PipelineRun['status'],
  landed: number,
  rigCheck: RigCheck = BIPED,
): PipelineRun {
  const completedAt = Date.now() - 60_000;
  const startedAt = completedAt - 360_000;
  const run = createEmptyRun('a bronze knight with a tower shield');
  PIPELINE_STAGES.slice(0, landed).forEach((stage, index) => {
    Object.assign(run.stages[stage], {
      status: 'succeeded',
      taskId: `${stage}-task`,
      progress: 100,
      creditCost: STAGE_CREDITS[stage],
      modelUrl: stage === 'check' ? null : `https://assets.meshy.test/${stage}.glb`,
      thumbnailUrl: stage === 'mesh' || stage === 'texture' ? FIXTURE_PNG : null,
      rigCheck: stage === 'check' ? rigCheck : null,
      startedAt: startedAt + index * 30_000,
      completedAt: startedAt + index * 30_000 + 25_000,
    });
  });
  return {
    ...run,
    status,
    startedAt,
    completedAt: status === 'succeeded' ? completedAt : null,
    creditsSpent: PIPELINE_STAGES.slice(0, landed).reduce((sum, id) => sum + STAGE_CREDITS[id], 0),
  };
}

async function setupRun(
  page: Page,
  run: PipelineRun,
  viewport: { width: number; height: number },
) {
  await page.addInitScript(
    ([key, envelope]) => {
      window.localStorage.setItem(key, envelope);
    },
    [RUN_STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, run })] as const,
  );
  await setup(page, '/', viewport);
}

async function expectAxeClean(page: Page, state: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();

  if (results.violations.length > 0) {
    console.error(`\n❌ a11y violations: ${state}:\n` + JSON.stringify(results.violations, null, 2));
  }

  expect(results.violations).toEqual([]);
}

for (const viewport of STATE_VIEWPORTS) {
  test(`a11y: artifact lightbox @ ${viewport.name}`, async ({ page }) => {
    await setupRun(page, seededRun('running', 3), viewport);

    await page.getByTestId('enlarge-mesh').click();
    await expect(page.getByTestId('artifact-lightbox')).toBeVisible();

    await expectAxeClean(page, `lightbox open @ ${viewport.name}`);
  });

  // The mesh gate only exists on a paused run, and its two verdicts render
  // different text colors and buttons.
  for (const riggable of [true, false]) {
    const verdict = riggable ? 'riggable' : 'refused';
    test(`a11y: mesh gate, ${verdict} @ ${viewport.name}`, async ({ page }) => {
      await setupRun(page, seededRun('awaiting-review', 2, { ...BIPED, riggable }), viewport);
      await expect(page.getByTestId('mesh-gate')).toBeVisible();
      await expectAxeClean(page, `mesh gate, ${verdict} @ ${viewport.name}`);
    });
  }

  // US-09: the completion card (playground CTA included) only renders for a
  // succeeded run.
  test(`a11y: completion card @ ${viewport.name}`, async ({ page }) => {
    await setupRun(page, seededRun('succeeded', 5), viewport);
    await expect(page.getByTestId('playground-cta')).toBeVisible();
    // Let the card's entrance fade finish — axe's contrast check reads
    // mid-transition opacity as a real violation.
    await expect(page.getByTestId('completion')).toHaveCSS('opacity', '1');

    await expectAxeClean(page, `completion card @ ${viewport.name}`);
  });
}
