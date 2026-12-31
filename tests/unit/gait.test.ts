import { describe, expect, it } from "vitest";
import { gaitClipTime, gaitSampleCount, measureGait, nativeSpeed } from "../../components/scene/gait";
import { probeSkeleton, sampleClip } from "../../components/scene/skeleton";
import {
  makeClip,
  makeRig,
  RUN_SPEC,
  stridePose,
  V1_LAYOUT,
  V2_LAYOUT,
  WALK_SPEC,
  type RigLayout,
  type StrideSpec,
} from "./synthetic-rig";

function gaitOf(layout: RigLayout, spec: StrideSpec) {
  const clip = makeClip("stride", layout, spec.period * spec.cycles, stridePose(spec));
  const probe = probeSkeleton(makeRig(layout));
  return measureGait(sampleClip(probe, clip, gaitSampleCount(clip.duration)));
}

describe.each([
  ["v1 rig (centimetres, plain names)", V1_LAYOUT],
  ["v2 rig (metres, mixamo names, rotated parent)", V2_LAYOUT],
])("measureGait on a %s", (_, layout) => {
  it("counts strides and reads the ground speed off the planted foot", () => {
    const walk = gaitOf(layout, WALK_SPEC)!;
    expect(walk.cycles).toBe(3);
    expect(walk.period).toBeCloseTo(WALK_SPEC.period, 3);
    expect(nativeSpeed(walk)).toBeCloseTo(WALK_SPEC.speed, 2);

    const run = gaitOf(layout, RUN_SPEC)!;
    expect(run.cycles).toBe(1);
    expect(nativeSpeed(run)).toBeCloseTo(RUN_SPEC.speed, 1);
  });

  it("finds the same point of the stride wherever the loop starts", () => {
    const base = { speed: 1, period: 1, duty: 0.5 };
    const early = gaitOf(layout, { ...base, cycles: 2, start: 0 })!;
    const late = gaitOf(layout, { ...base, cycles: 1, start: 0.3 })!;
    // Left foot is furthest forward at cycle 0; a loop starting 0.3 in reaches it 0.7 later.
    expect(early.peak % 1).toBeCloseTo(0, 1);
    expect(late.peak).toBeCloseTo(0.7, 1);
  });
});

describe("measureGait gives up honestly", () => {
  it("returns null when the feet never stride", () => {
    const still = makeClip("still", V1_LAYOUT, 1, () => stridePose(WALK_SPEC)(0));
    const probe = probeSkeleton(makeRig(V1_LAYOUT));
    expect(measureGait(sampleClip(probe, still, 60))).toBeNull();
  });

  it("returns null when the rig has no recognizable feet", () => {
    const rig = makeRig({ ...V1_LAYOUT, prefix: "" });
    rig.traverse((node) => {
      node.name = node.name.replace("ToeBase", "Paw");
    });
    const clip = makeClip("walk", V1_LAYOUT, 1.4, stridePose(WALK_SPEC));
    expect(measureGait(sampleClip(probeSkeleton(rig), clip, 60))).toBeNull();
  });
});

describe("sampleClip", () => {
  it("leaves the probe in its rest pose and never touches the live scene", () => {
    const scene = makeRig(V1_LAYOUT);
    const liveToe = scene.getObjectByName("LeftToeBase")!;
    const before = liveToe.position.clone();
    const probe = probeSkeleton(scene);
    sampleClip(probe, makeClip("walk", V1_LAYOUT, 1.4, stridePose(WALK_SPEC)), 30);

    expect(liveToe.position.distanceTo(before)).toBe(0);
    expect(probe.joints.leftToe!.position.distanceTo(before)).toBe(0);
  });
});

describe("gaitClipTime", () => {
  it("puts clips with different stride counts on the same foot", () => {
    const walk = { cycles: 3, peak: 0.13, stride: 1, period: 1.4 };
    const run = { cycles: 1, peak: 0.87, stride: 3, period: 0.73 };
    // Whole phases are "left foot forward": the peak, in each clip's own cycles.
    expect(gaitClipTime(walk, 0)).toBeCloseTo(0.13 * 1.4, 6);
    expect(gaitClipTime(walk, 1)).toBeCloseTo(1.13 * 1.4, 6);
    expect(gaitClipTime(walk, 3)).toBeCloseTo(0.13 * 1.4, 6);
    expect(gaitClipTime(run, 0)).toBeCloseTo(0.87 * 0.73, 6);
    expect(gaitClipTime(run, 5)).toBeCloseTo(0.87 * 0.73, 6);
  });

  it("stays inside the clip for any phase", () => {
    const gait = { cycles: 3, peak: 0.9, stride: 1, period: 1.4 };
    for (let phase = -2; phase < 9; phase += 0.13) {
      expect(gaitClipTime(gait, phase)).toBeGreaterThanOrEqual(0);
      expect(gaitClipTime(gait, phase)).toBeLessThan(4.2);
    }
  });
});
