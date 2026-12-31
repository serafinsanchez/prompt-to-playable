import { test, expect, type Page } from "@playwright/test";

// US-01b acceptance: keyboard input moves the character. The scene exposes
// the knight's world position on `window.__ptpCharacterPosition` as a test
// bridge (see controlled-character.tsx).
test("keyboard input moves the character and keeps the control hint visible", async ({
  page,
}) => {
  await page.goto("/");

  // Scene + physics ready: GLBs in, controller mounted, first frames rendered.
  await expect(page.getByTestId("scene-loading")).toHaveCount(0, { timeout: 120_000 });
  await page.waitForFunction(() => window.__ptpCharacterPosition !== undefined);

  await expect(page.getByTestId("control-hint")).toBeVisible();

  const before = await page.evaluate(() => [...window.__ptpCharacterPosition!]);

  await page.keyboard.down("KeyW");
  // Polled, not slept: the first press also turns the character away from the
  // camera, and software-rendered WebGL covers far less ground per second.
  await expect
    .poll(async () => {
      const now = await page.evaluate(() => [...window.__ptpCharacterPosition!]);
      return Math.hypot(now[0] - before[0], now[2] - before[2]);
    })
    .toBeGreaterThan(0.2);
  await page.keyboard.up("KeyW");

  const after = await page.evaluate(() => [...window.__ptpCharacterPosition!]);
  // Still on the stage — never fallen through the floor (US-01b req 4).
  expect(after[1]).toBeGreaterThan(-0.5);

  // Legend stays up after movement so visitors never lose the key map.
  await expect(page.getByTestId("control-hint")).toBeVisible();
});

test("jump lifts the character off the ground", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("scene-loading")).toHaveCount(0, { timeout: 120_000 });
  await page.waitForFunction(() => window.__ptpCharacterPosition !== undefined);

  // Wait for the capsule to settle on the floor (y stable and above the stage plane).
  await page.waitForFunction(
    () =>
      new Promise<boolean>((resolve) => {
        const y0 = window.__ptpCharacterPosition![1];
        setTimeout(() => {
          const y1 = window.__ptpCharacterPosition![1];
          resolve(y1 > -0.5 && Math.abs(y1 - y0) < 0.01);
        }, 300);
      }),
    undefined,
    { timeout: 30_000 },
  );

  const restY = await page.evaluate(() => window.__ptpCharacterPosition![1]);

  // Held as long as a human tap: ecctrl polls keys per frame, so a zero-length
  // press can fall between two slow frames and never register.
  await page.keyboard.press("Space", { delay: 120 });
  const peakY = await page.evaluate(async () => {
    let peak = -Infinity;
    const start = performance.now();
    while (performance.now() - start < 1200) {
      peak = Math.max(peak, window.__ptpCharacterPosition![1]);
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    return peak;
  });

  expect(peakY).toBeGreaterThan(restY + 0.3);
});

/**
 * Where the character looks (yaw in degrees, averaged over a window, read
 * off its shoulders), where it travelled meanwhile, and how low its feet got.
 */
async function observe(page: Page, ms: number) {
  return page.evaluate(async (duration) => {
    const scene = window.__ptpCharacterScene!;
    const joint = (name: string) => {
      let found = scene;
      scene.traverse((node) => {
        if (node.name.endsWith(name)) found = node;
      });
      return found;
    };
    const joints = ["LeftArm", "RightArm", "LeftToeBase", "RightToeBase"].map(joint);
    const from = [...window.__ptpCharacterPosition!];
    let [x, z, lowestToe] = [0, 0, Infinity];
    const start = performance.now();
    while (performance.now() - start < duration) {
      await new Promise(requestAnimationFrame);
      const [left, right, leftToe, rightToe] = joints.map((node) => {
        const e = node.matrixWorld.elements;
        return { x: e[12], y: e[13], z: e[14] };
      });
      x -= left.z - right.z;
      z += left.x - right.x;
      lowestToe = Math.min(lowestToe, leftToe.y, rightToe.y);
    }
    const to = window.__ptpCharacterPosition!;
    const degrees = (dx: number, dz: number) => (Math.atan2(dx, dz) * 180) / Math.PI;
    return {
      looks: degrees(x, z),
      travels: degrees(to[0] - from[0], to[2] - from[2]),
      lowestToe,
    };
  }, ms);
}

const angleBetween = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

test("the character greets the camera, then looks where it walks", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("scene-loading")).toHaveCount(0, { timeout: 120_000 });
  await page.waitForFunction(() => window.__ptpCharacterScene?.parent != null);

  // Over one idle loop (it glances around) the character faces −Z, where the camera is.
  const idle = await observe(page, 4000);
  expect(angleBetween(idle.looks, 180)).toBeLessThan(45);
  // Toe bones sit 3 to 4 cm up inside the foot: neither floating nor sunk.
  expect(idle.lowestToe).toBeGreaterThan(0);
  expect(idle.lowestToe).toBeLessThan(0.07);

  for (const key of ["KeyW", "KeyA"]) {
    await page.keyboard.down(key);
    await page.waitForTimeout(1000);
    const walking = await observe(page, 1500);
    await page.keyboard.up(key);
    // Was 50 degrees off while clips were rotated to match idle's bladed stance.
    expect(angleBetween(walking.looks, walking.travels)).toBeLessThan(15);
    await page.waitForTimeout(300);
  }
});
