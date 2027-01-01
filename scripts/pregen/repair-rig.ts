/**
 * Repair one rig GLB's skin weights. What goes wrong and what the repair does:
 * lib/skin/repair.ts. Meshy's own weights stay in the file, so the app can show
 * both, and repairing twice starts from them again.
 */
import type { Document, NodeIO } from "@gltf-transform/core";

import { readClip, readRig, readSkin, skinnedPrimitive } from "../../lib/glb/skin";
import { ANIMATION_CLIPS, type AnimationClip } from "../../lib/meshy/types";
import {
  ORIGINAL_JOINTS,
  ORIGINAL_TRIANGLES,
  ORIGINAL_WEIGHTS,
  packWeights,
  removedTriangles,
  restoreTriangles,
} from "../../lib/skin/original";
import { samplePoses } from "../../lib/skin/poses";
import { repairSkin } from "../../lib/skin/repair";
import type { SkinRepair } from "../../lib/skin/types";

/** Weights as Meshy made them, whether or not the file was repaired before. */
function readOriginal(rig: Document) {
  const { primitive, node } = skinnedPrimitive(rig);
  if (!primitive.getAttribute(ORIGINAL_WEIGHTS)) return readSkin(rig);
  const mesh = readSkin(rig, { joints: ORIGINAL_JOINTS, weights: ORIGINAL_WEIGHTS });
  const removed = (node.getMesh()!.getExtras()[ORIGINAL_TRIANGLES] as number[] | undefined) ?? [];
  return { ...mesh, indices: restoreTriangles(mesh.indices, removed) };
}

/**
 * What a gallery character may still do after the repair: how far its worst
 * edge may grow, in metres, and how many edges may be over their limit. Before
 * the repair the eight ran to 0.16 and 93 to 375.
 */
export const MAX_STRETCH = 0.035;
export const MAX_STRETCHED_EDGES = 20;
/** How far a part may stray from what holds it to the body, by its own size, or 20 cm if smaller (lib/skin/loose.ts). */
export const MAX_LOOSE = 0.3;

export interface RepairedRig {
  glb: Uint8Array;
  repair: SkinRepair;
  bones: string[];
}

export async function repairRigGlb(
  io: NodeIO,
  glb: Uint8Array,
  clips: Record<AnimationClip, Uint8Array>,
): Promise<RepairedRig> {
  const rig = await io.readBinary(glb);
  const original = readOriginal(rig);
  const skeleton = readRig(rig);
  const tracks = [];
  for (const name of ANIMATION_CLIPS) {
    const [animation] = (await io.readBinary(clips[name])).getRoot().listAnimations();
    tracks.push(readClip(rig, animation, name));
  }
  const sampled = samplePoses(original, skeleton, tracks);
  const bones = skeleton.bones.map((bone) => bone.name);
  const repair = repairSkin(sampled.mesh, bones, sampled.poses);

  const { node, primitive } = skinnedPrimitive(rig);
  const buffer = rig.getRoot().listBuffers()[0];
  const set = (name: string, array: Uint8Array<ArrayBuffer> | Uint16Array<ArrayBuffer>, normalized: boolean) => {
    const attribute = rig.createAccessor().setType("VEC4").setArray(array).setNormalized(normalized).setBuffer(buffer);
    primitive.getAttribute(name)?.dispose();
    primitive.setAttribute(name, attribute);
  };
  set(ORIGINAL_JOINTS, Uint8Array.from(original.joints), false);
  set(ORIGINAL_WEIGHTS, packWeights(original.weights, 8), true);
  set("JOINTS_0", Uint8Array.from(repair.joints), false);
  set("WEIGHTS_0", packWeights(repair.weights, 16), true);
  const indices = primitive.getIndices()!;
  indices.setArray(original.positions.length / 3 > 65535 ? repair.indices.slice() : Uint16Array.from(repair.indices));
  const mesh = node.getMesh()!;
  mesh.setExtras({ ...mesh.getExtras(), [ORIGINAL_TRIANGLES]: removedTriangles(original.indices, repair.indices) });
  return { glb: await io.writeBinary(rig), repair, bones };
}

/** One line on what was wrong and what was done. */
export function repairSummary({ repair, bones }: RepairedRig): string {
  const { before, after, stiffened, cut, smoothed } = repair;
  const cm = (metres: number) => `${(metres * 100).toFixed(1)} cm`;
  return [
    `${String(before.edges)} stretched edges (worst ${cm(before.worst)}) → ${String(after.edges)} (${cm(after.worst)})`,
    ...stiffened.map(({ bone, vertices }) => `${String(vertices)} points solid on ${bones[bone]}`),
    ...cut.map(({ bones: [a, b] }) => `strand between ${bones[a]} and ${bones[b]} cut`),
    `${String(smoothed)} points evened out`,
  ].join("; ");
}
