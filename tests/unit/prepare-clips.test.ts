import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { CLIP_NAMES } from "../../components/scene/clip-binding";
import { nativeSpeed } from "../../components/scene/gait";
import { prepareClips } from "../../components/scene/prepare-clips";
import { trimLeadIn } from "../../components/scene/root-anchor";
import { probeSkeleton, sampleClip } from "../../components/scene/skeleton";
import {
  makeClip,
  makeClips,
  makeRig,
  REST_TOE_Y,
  RUN_SPEC,
  stridePose,
  V1_LAYOUT,
  V2_LAYOUT,
  WALK_SPEC,
} from "./synthetic-rig";

/** Mean hips position, lowest toe and highest hips of a clip, in rig space. */
function stance(rig: THREE.Object3D, clip: THREE.AnimationClip) {
  const { positions } = sampleClip(probeSkeleton(rig), clip, 120);
  const hips = positions.hips!;
  return {
    x: hips.reduce((sum, p) => sum + p.x, 0) / hips.length,
    z: hips.reduce((sum, p) => sum + p.z, 0) / hips.length,
    top: Math.max(...hips.map((p) => p.y)),
    bottom: Math.min(...hips.map((p) => p.y)),
    toe: Math.min(...positions.leftToe!.map((p) => p.y), ...positions.rightToe!.map((p) => p.y)),
  };
}

describe.each([
  ["v1 rig", V1_LAYOUT],
  ["v2 rig under a rotated parent", V2_LAYOUT],
])("prepareClips on a %s", (_, layout) => {
  const rig = makeRig(layout);
  const { clips, gaits, flight } = prepareClips(rig, makeClips(layout));

  it("stands every clip on idle's spot, with its feet on the floor", () => {
    const idle = stance(rig, clips.idle);
    for (const name of CLIP_NAMES) {
      const at = stance(rig, clips[name]);
      expect(at.x, name).toBeCloseTo(idle.x, 3);
      expect(at.z, name).toBeCloseTo(idle.z, 3);
      expect(at.toe, name).toBeCloseTo(REST_TOE_Y, 2);
    }
  });

  it("takes the climb out of the jump and leaves the crouch in", () => {
    const idle = stance(rig, clips.idle);
    const jump = stance(rig, clips.jump);
    expect(jump.top).toBeCloseTo(idle.top, 3);
    expect(jump.bottom).toBeLessThan(idle.top - 0.3);
  });

  it("reports each loop's gait and when the jump is off the ground", () => {
    expect(nativeSpeed(gaits.walk)).toBeCloseTo(WALK_SPEC.speed, 1);
    expect(nativeSpeed(gaits.run)).toBeCloseTo(RUN_SPEC.speed, 1);
    expect(flight!.takeoff).toBeCloseTo(0.5, 1);
    expect(flight!.landing).toBeCloseTo(1.1, 1);
  });
});

describe("prepareClips and useGLTF's cache", () => {
  it("doesn't edit the source clips, so a second visit isn't shifted twice", () => {
    const sources = makeClips(V1_LAYOUT);
    const before = CLIP_NAMES.map((name) => sources[name].tracks.map((t) => [...t.values]));
    const first = prepareClips(makeRig(V1_LAYOUT), sources);
    const second = prepareClips(makeRig(V1_LAYOUT), sources);

    expect(CLIP_NAMES.map((name) => sources[name].tracks.map((t) => [...t.values]))).toEqual(before);
    for (const name of CLIP_NAMES) {
      expect(second.clips[name].tracks[0].values).toEqual(first.clips[name].tracks[0].values);
    }
  });

  it("measures once per scene, even after the scene was left mid-pose", () => {
    const rig = makeRig(V1_LAYOUT);
    const sources = makeClips(V1_LAYOUT);
    const first = prepareClips(rig, sources);
    rig.getObjectByName("LeftToeBase")!.position.y = 999;
    expect(prepareClips(rig, { ...sources })).toBe(first);

    // New clips on the same scene still measure against the untouched rest pose.
    const again = prepareClips(rig, makeClips(V1_LAYOUT));
    expect(again).not.toBe(first);
    expect(again.clips.walk.tracks[0].values).toEqual(first.clips.walk.tracks[0].values);
  });

  it("falls back to a usable gait when no bone name matches", () => {
    const rename = (name: string) => name.replace("ToeBase", "Paw").replace("Hips", "Root");
    const rig = makeRig(V1_LAYOUT);
    rig.traverse((node) => {
      node.name = rename(node.name);
    });
    const sources = makeClips(V1_LAYOUT);
    for (const clip of Object.values(sources)) {
      for (const track of clip.tracks) track.name = rename(track.name);
    }
    const { clips, gaits, flight } = prepareClips(rig, sources);
    expect(nativeSpeed(gaits.walk)).toBeGreaterThan(0);
    expect(nativeSpeed(gaits.run)).toBeGreaterThan(nativeSpeed(gaits.walk));
    expect(flight).toBeNull();
    expect(clips.walk.tracks[0].values).toEqual(sources.walk.tracks[0].values);
  });
});

describe("trimLeadIn", () => {
  it("drops the held frame before the first key and keeps the original intact", () => {
    const clip = makeClip("run", V1_LAYOUT, 0.72, stridePose(RUN_SPEC), { leadIn: 1 / 30 });
    const trimmed = trimLeadIn(clip);
    expect(trimmed.tracks[0].times[0]).toBeCloseTo(0, 6);
    expect(trimmed.duration).toBeCloseTo(0.72, 6);
    expect(clip.tracks[0].times[0]).toBeCloseTo(1 / 30, 6);
    expect(clip.duration).toBeCloseTo(0.72 + 1 / 30, 6);
  });
});
