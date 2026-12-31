import { Document, type Node } from "@gltf-transform/core";
import * as THREE from "three";
import { describe, expect, it } from "vitest";

import { offAxisClips, travelYawDegrees } from "../gait";

interface WalkerOptions {
  /** Direction of travel, degrees from +Z. */
  yaw: number;
  /** Bone namespace, as in Mixamo rigs. */
  prefix?: string;
  /** Scale on the armature: 0.01 mimics v1's centimeter rigs, 1 is v2's meters. */
  armatureScale?: number;
  /** Pelvis turned against the direction of travel. */
  hipTwist?: number;
  /** Hips travel through the world instead of walking in place. */
  rootMotion?: boolean;
}

/** Two feet cycling under a pelvis: back while low (planted), forward while high. */
function makeWalker(options: WalkerOptions): Document {
  const { yaw, prefix = "", armatureScale = 1, hipTwist = 0, rootMotion = false } = options;
  const document = new Document();
  const buffer = document.createBuffer();
  const up = new THREE.Vector3(0, 1, 0);
  const twist = new THREE.Quaternion().setFromAxisAngle(up, THREE.MathUtils.degToRad(hipTwist));
  const bone = (name: string) => document.createNode(`${prefix}${name}`);

  // Feet hang off the hips and need the twist undone to land where intended.
  const armature = document.createNode("Armature").setScale([armatureScale, armatureScale, armatureScale]);
  const hips = bone("Hips").setRotation(twist.toArray());
  const feet = [bone("LeftFoot"), bone("RightFoot")];
  document.createScene().addChild(armature);
  armature.addChild(hips);
  for (const foot of feet) hips.addChild(foot);

  const animation = document.createAnimation("walk");
  const steps = 40;
  const times = Array.from({ length: steps + 1 }, (_, i) => i / steps);
  const addTrack = (node: Node, points: THREE.Vector3[]) => {
    const sampler = document
      .createAnimationSampler()
      .setInput(document.createAccessor().setType("SCALAR").setArray(new Float32Array(times)).setBuffer(buffer))
      .setOutput(
        document
          .createAccessor()
          .setType("VEC3")
          .setArray(new Float32Array(points.flatMap((p) => p.toArray())))
          .setBuffer(buffer),
      );
    animation.addSampler(sampler).addChannel(
      document.createAnimationChannel().setTargetNode(node).setTargetPath("translation").setSampler(sampler),
    );
  };

  const heading = new THREE.Vector3(0, 0, 1).applyAxisAngle(up, THREE.MathUtils.degToRad(yaw));
  const local = (world: THREE.Vector3) => world.divideScalar(armatureScale);
  for (const [side, foot] of feet.entries()) {
    addTrack(
      foot,
      times.map((t) => {
        const phase = 2 * Math.PI * t + side * Math.PI;
        const world = heading.clone().multiplyScalar(0.3 * Math.cos(phase));
        world.y = -0.9 - 0.1 * Math.sin(phase); // low while cos falls: planted, moving back
        return local(world).applyQuaternion(twist.clone().invert());
      }),
    );
  }
  if (rootMotion) addTrack(hips, times.map((t) => local(heading.clone().multiplyScalar(t * 1.2))));
  return document;
}

const walkYaw = (options: WalkerOptions): number => {
  const document = makeWalker(options);
  return travelYawDegrees(document, document.getRoot().listAnimations()[0]);
};

describe("travelYawDegrees", () => {
  it("reads the direction of travel, sign included", () => {
    expect(walkYaw({ yaw: 0 })).toBeCloseTo(0, 1);
    expect(walkYaw({ yaw: -40 })).toBeCloseTo(-40, 1);
    expect(walkYaw({ yaw: 90 })).toBeCloseTo(90, 1);
    expect(Math.abs(walkYaw({ yaw: 180 }))).toBeCloseTo(180, 1); // moonwalk
  });

  it("ignores a turned pelvis — the mistake that skewed the old downloads", () => {
    expect(walkYaw({ yaw: 0, hipTwist: -40 })).toBeCloseTo(0, 1);
  });

  it("works on v1 and v2 rigs: any unit, prefixed bone names, root motion or none", () => {
    expect(walkYaw({ yaw: 25, armatureScale: 0.01 })).toBeCloseTo(25, 1);
    expect(walkYaw({ yaw: 25, prefix: "mixamorig:" })).toBeCloseTo(25, 1);
    expect(walkYaw({ yaw: 25, rootMotion: true })).toBeCloseTo(25, 1);
  });

  it("leaves the rest pose as it found it", () => {
    const document = makeWalker({ yaw: 10, hipTwist: 30 });
    const pose = () =>
      document.getRoot().listNodes().map((n) => [n.getTranslation(), n.getRotation(), n.getScale()]);
    const before = pose();
    travelYawDegrees(document, document.getRoot().listAnimations()[0]);
    expect(pose()).toEqual(before);
  });

  it("refuses to guess when a joint is missing", () => {
    const document = makeWalker({ yaw: 0 });
    document.getRoot().listNodes().find((n) => n.getName() === "LeftFoot")?.setName("Paw");
    expect(() => travelYawDegrees(document, document.getRoot().listAnimations()[0])).toThrow(/LeftFoot/);
  });
});

describe("offAxisClips", () => {
  it("names a skewed clip and a missing one", () => {
    expect(offAxisClips(makeWalker({ yaw: -40 }))).toEqual(["walk travels -40.0° off +Z", 'no "run" clip']);
  });
});
