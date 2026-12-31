import { describe, expect, it } from "vitest";
import { CLIP_NAMES } from "../../components/scene/clip-binding";
import {
  GAIT_RATE_MAX,
  IDLE_FULL_SPEED,
  RUN_FULL_SPEED,
  WALK_FULL_SPEED,
  WALK_STRETCH_MAX,
} from "../../components/scene/controls";
import { nativeSpeed } from "../../components/scene/gait";
import {
  advanceGaitPhase,
  computeClipWeights,
  runBlend,
  type ClipWeights,
  type Gaits,
} from "../../components/scene/locomotion";

/** The knight, as measured at load. */
const GAITS: Gaits = {
  walk: { cycles: 3, peak: 0.15, stride: 1.0, period: 1.4 },
  run: { cycles: 1, peak: 0.89, stride: 3.0, period: 0.733 },
};
const SWEEP = Array.from({ length: 130 }, (_, i) => i * 0.05);

const sum = (weights: ClipWeights) => CLIP_NAMES.reduce((total, name) => total + weights[name], 0);
const blended = (key: "stride" | "period", run: number) =>
  GAITS.walk[key] + (GAITS.run[key] - GAITS.walk[key]) * run;

describe("computeClipWeights", () => {
  it("is pure idle at rest and under sub-threshold drift", () => {
    expect(computeClipWeights("locomotion", 0, GAITS).idle).toBe(1);
    expect(computeClipWeights("locomotion", IDLE_FULL_SPEED / 2, GAITS).idle).toBe(1);
  });

  it("is mostly walk at walk cruise, and all run at sprint cruise", () => {
    const walk = computeClipWeights("locomotion", WALK_FULL_SPEED, GAITS);
    expect(walk.idle).toBe(0);
    expect(walk.walk).toBeGreaterThan(0.6);
    expect(computeClipWeights("locomotion", RUN_FULL_SPEED, GAITS).run).toBeGreaterThan(0.9);
  });

  it("keeps weights normalized, in range, and run monotonic across the speed sweep", () => {
    let previousRun = 0;
    for (const speed of SWEEP) {
      const weights = computeClipWeights("locomotion", speed, GAITS);
      for (const name of CLIP_NAMES) {
        expect(weights[name]).toBeGreaterThanOrEqual(0);
        expect(weights[name]).toBeLessThanOrEqual(1);
      }
      expect(sum(weights)).toBeCloseTo(1, 6);
      expect(weights.run).toBeGreaterThanOrEqual(previousRun - 1e-9);
      previousRun = weights.run;
    }
  });

  it("hands the whole pose to the jump or the wave in their modes", () => {
    const air = computeClipWeights("airborne", RUN_FULL_SPEED, GAITS);
    expect(air.jump).toBe(1);
    expect(sum(air)).toBe(1);
    const wave = computeClipWeights("emote", 0, GAITS);
    expect(wave.emote).toBe(1);
    expect(sum(wave)).toBe(1);
  });
});

describe("runBlend", () => {
  it("mixes a gait whose own speed is within the stretch allowance of the ground speed", () => {
    for (const speed of SWEEP) {
      if (speed < nativeSpeed(GAITS.walk) || speed > nativeSpeed(GAITS.run)) continue;
      const run = runBlend(speed, GAITS);
      const own = blended("stride", run) / blended("period", run);
      expect(speed / own).toBeGreaterThan(0.999);
      expect(speed / own).toBeLessThanOrEqual(WALK_STRETCH_MAX + 1e-6);
    }
  });

  it("is pure walk up to the walk's own speed and pure run from the run's", () => {
    expect(runBlend(nativeSpeed(GAITS.walk), GAITS)).toBe(0);
    expect(runBlend(nativeSpeed(GAITS.run), GAITS)).toBeCloseTo(1, 6);
  });

  it("survives a pair with no room between the two speeds", () => {
    const flat: Gaits = { walk: GAITS.run, run: GAITS.run };
    for (const speed of SWEEP) expect([0, 1]).toContain(runBlend(speed, flat));
  });
});

describe("advanceGaitPhase", () => {
  it("advances by distance over stride, so ground covered and feet agree", () => {
    const dt = 1 / 60;
    for (const speed of [0.7, WALK_FULL_SPEED, 2.5, RUN_FULL_SPEED]) {
      const run = runBlend(speed, GAITS);
      const step = advanceGaitPhase(0, speed * dt, dt, run, GAITS);
      expect(step * blended("stride", run)).toBeCloseTo(speed * dt, 9);
    }
  });

  it("holds still when the body does, and caps a teleport", () => {
    expect(advanceGaitPhase(2.5, 0, 1 / 60, 0.3, GAITS)).toBe(2.5);
    expect(advanceGaitPhase(0, 50, 1 / 60, 0, GAITS)).toBeCloseTo(GAIT_RATE_MAX / 60 / 1.4, 9);
  });
});
