/**
 * Which way does a locomotion clip travel? Meshy's clips face +Z and the app
 * steers them as if they do, so a walk or run that reads anything but ~0
 * degrees here slides sideways across the ground in every engine.
 *
 * Measured at the feet, not the hips: a pelvis turns with the stance (idle
 * stands about 40 degrees bladed), while a planted foot has to move straight
 * back under the body. Units and bone prefixes don't matter, so v1 rigs
 * (centimeters, "LeftFoot") and v2 rigs (meters, "mixamorig:LeftFoot") both work.
 */
import type { Animation, Document, Node } from "@gltf-transform/core";
import * as THREE from "three";

/** Clips that move the character, and so must travel along +Z. */
export const LOCOMOTION_CLIPS = ["walk", "run"] as const;

/** Off-axis travel past this is visible foot slide. Meshy's raw clips measure under 1. */
export const MAX_TRAVEL_YAW_DEGREES = 5;

const SAMPLES_PER_SECOND = 60;

/** Joint by bone name, ignoring any namespace prefix ("mixamorig:LeftFoot"). */
function findJoint(document: Document, bone: string): Node {
  const node = document
    .getRoot()
    .listNodes()
    .find((candidate) => candidate.getName().replace(/^.*:/, "") === bone);
  if (!node) throw new Error(`cannot measure travel: no "${bone}" joint`);
  return node;
}

/** Pose the document's nodes at a time; returns the clip's length in seconds. */
function createPoser(animation: Animation): { duration: number; pose: (time: number) => void } {
  const tracks = animation.listChannels().flatMap((channel) => {
    const node = channel.getTargetNode();
    const path = channel.getTargetPath();
    const input = channel.getSampler()?.getInput();
    const output = channel.getSampler()?.getOutput();
    if (!node || !input || !output || path === null || path === "weights") return [];

    const times = Float32Array.from({ length: input.getCount() }, (_, i) => input.getScalar(i));
    // getElement decodes normalized integers; the raw array wouldn't.
    const values = Float32Array.from(
      Array.from({ length: output.getCount() }, (_, i) => output.getElement(i, [])).flat(),
    );
    const interpolant =
      path === "rotation"
        ? new THREE.QuaternionLinearInterpolant(times, values, 4)
        : new THREE.LinearInterpolant(times, values, 3);
    return [{ node, path, interpolant, end: times[times.length - 1] ?? 0 }];
  });

  return {
    duration: Math.max(0, ...tracks.map((track) => track.end)),
    pose: (time) => {
      for (const { node, path, interpolant } of tracks) {
        const value = Array.from<number>(interpolant.evaluate(time));
        if (path === "rotation") node.setRotation(value as [number, number, number, number]);
        else if (path === "translation") node.setTranslation(value as [number, number, number]);
        else node.setScale(value as [number, number, number]);
      }
    },
  };
}

/**
 * Signed angle, in degrees, between +Z and the clip's direction of travel.
 * 0 is straight ahead, +-180 is moonwalking.
 */
export function travelYawDegrees(document: Document, animation: Animation): number {
  const nodes = document.getRoot().listNodes();
  const rest = nodes.map((node) => ({
    t: node.getTranslation(),
    r: node.getRotation(),
    s: node.getScale(),
  }));
  const hips = findJoint(document, "Hips");
  const feet = [findJoint(document, "LeftFoot"), findJoint(document, "RightFoot")];
  const { duration, pose } = createPoser(animation);

  const travel = { x: 0, z: 0 };
  let previous: { foot: number; x: number; z: number }[] = [];
  const steps = Math.max(1, Math.round(duration * SAMPLES_PER_SECOND));
  for (let step = 0; step <= steps; step += 1) {
    pose((step / steps) * duration);
    const [hipX, , hipZ] = hips.getWorldTranslation();
    const positions = feet.map((foot) => foot.getWorldTranslation());
    // Relative to the hips, so in-place clips and root motion read the same.
    const current = positions.map(([x, , z], foot) => ({ foot, x: x - hipX, z: z - hipZ }));
    const planted = positions[0][1] <= positions[1][1] ? 0 : 1;
    if (previous.length > 0) {
      travel.x -= current[planted].x - previous[planted].x;
      travel.z -= current[planted].z - previous[planted].z;
    }
    previous = current;
  }

  for (const [i, node] of nodes.entries()) {
    node.setTranslation(rest[i].t).setRotation(rest[i].r).setScale(rest[i].s);
  }
  return THREE.MathUtils.radToDeg(Math.atan2(travel.x, travel.z));
}

/** One line per locomotion clip that is missing or strays from +Z; empty = good. */
export function offAxisClips(document: Document): string[] {
  const animations = document.getRoot().listAnimations();
  return LOCOMOTION_CLIPS.flatMap((clip) => {
    const animation = animations.find((candidate) => candidate.getName() === clip);
    if (!animation) return [`no "${clip}" clip`];
    const yaw = travelYawDegrees(document, animation);
    return Math.abs(yaw) > MAX_TRAVEL_YAW_DEGREES
      ? [`${clip} travels ${yaw.toFixed(1)}° off +Z`]
      : [];
  });
}
