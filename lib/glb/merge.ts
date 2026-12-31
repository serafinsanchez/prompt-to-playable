/**
 * Merge a rigged character with its five animation documents into one
 * game-ready document: five named clips on one mesh/skin/skeleton.
 *
 * Only the gallery needs this: it ships clips as separate small files, so its
 * single-file download has to be put back together. A live run doesn't, since
 * Meshy's v2 animate task already returns all five clips in one GLB.
 *
 * Meshy bone names match across every output of one character, so retargeting
 * is a by-name channel re-point, never a skeleton map. Clips are grafted as
 * they come: they already face +Z (lib/glb/gait.ts checks), so rotating them
 * here would only break them.
 */
import { PropertyType, type Animation, type Document, type Node } from "@gltf-transform/core";
import { mergeDocuments, prune, unpartition } from "@gltf-transform/functions";
import { ANIMATION_CLIPS, type AnimationClip } from "../meshy/types";

/**
 * Remove an animation and its keyframes. Disposing the animation alone leaves
 * its samplers behind, and those keep the keyframe data out of prune()'s reach.
 */
export function disposeAnimation(animation: Animation): void {
  for (const channel of animation.listChannels()) channel.dispose();
  for (const sampler of animation.listSamplers()) sampler.dispose();
  animation.dispose();
}

/** Past this, clip and rig disagree about which way is up. Float noise is far below it. */
const MAX_FRAME_DEGREES = 1;

/**
 * Bone tracks are relative to the bone's parent, so a clip only fits a rig
 * whose skeleton sits in the same frame. Matching bone names don't prove that:
 * Meshy's v2 rig and animate files name every bone alike, yet their roots differ
 * by 90 degrees. Returns the problem, or null when the clip fits.
 */
export function frameMismatch(rig: Document, clip: Document): string | null {
  const frame = (document: Document): [number, number, number, number] | null => {
    const hips = document.getRoot().listNodes().find((node) => /(^|:)Hips$/.test(node.getName()));
    if (!hips) return null;
    const parent = hips.getParentNode() as Node | null;
    return parent ? parent.getWorldRotation() : [0, 0, 0, 1]; // at the scene root: unrotated
  };
  const [a, b] = [frame(rig), frame(clip)];
  if (a === null || b === null) return null; // no Hips to compare: not a Mixamo skeleton
  const dot = Math.min(1, Math.abs(a.reduce((sum, value, i) => sum + value * b[i], 0)));
  const degrees = (2 * Math.acos(dot) * 180) / Math.PI;
  return degrees > MAX_FRAME_DEGREES
    ? `clip skeleton is turned ${degrees.toFixed(0)} degrees from the rig's`
    : null;
}

/**
 * Mutates and returns `rig`: strips its embedded rig-pose animation, grafts
 * each clip's single animation onto the rig skeleton, prunes the five
 * duplicate meshes the clip files carry, and folds everything into one
 * buffer (GLB requires it).
 */
export async function mergeCharacter(
  rig: Document,
  clips: Record<AnimationClip, Document>,
): Promise<Document> {
  // Meshy's rig task ships a rig-pose sanity clip — not a gameplay animation.
  for (const animation of rig.getRoot().listAnimations()) disposeAnimation(animation);

  const nodesByName = new Map(
    rig.getRoot().listNodes().map((node) => [node.getName(), node]),
  );

  for (const clip of ANIMATION_CLIPS) {
    const source = clips[clip];
    const animations = source.getRoot().listAnimations();
    if (animations.length !== 1) {
      throw new Error(
        `clip "${clip}": expected exactly 1 animation, got ${String(animations.length)}`,
      );
    }
    const mismatch = frameMismatch(rig, source);
    if (mismatch !== null) throw new Error(`clip "${clip}": ${mismatch}`);
    animations[0].setName(clip);

    const map = mergeDocuments(rig, source);
    const merged = map.get(animations[0]) as Animation;

    // Re-point every channel from the copied skeleton to the rig's own bones.
    for (const channel of merged.listChannels()) {
      const bone = channel.getTargetNode()?.getName() ?? "<unnamed>";
      const target = nodesByName.get(bone);
      if (!target) {
        throw new Error(`clip "${clip}" targets bone "${bone}" missing from the rig`);
      }
      channel.setTargetNode(target);
    }

    // The copied scene/node tree is now unreferenced by the animation;
    // dispose it so prune() can sweep the orphaned mesh/skin/material/texture.
    for (const [sourceProperty, copied] of map) {
      const type = sourceProperty.propertyType;
      if (type === PropertyType.SCENE || type === PropertyType.NODE) copied.dispose();
    }
  }

  await rig.transform(prune(), unpartition());
  return rig;
}

/**
 * Undo Meshy's rig-export viewer hacks so the file lights correctly in any
 * engine (runtime twin: components/scene/meshy-material.ts):
 * emissive = baseColor at factor [1,1,1] (self-glow) → cleared;
 * KHR_materials_specular specularColorFactor [2,2,2] → extension removed
 * (glTF defaults are the neutral values). Roughness is NOT touched — that
 * clamp is stage-lighting tuning, not asset repair.
 */
export function normalizeMaterials(document: Document): void {
  for (const material of document.getRoot().listMaterials()) {
    material.setEmissiveFactor([0, 0, 0]);
    material.setEmissiveTexture(null);
    material.setExtension("KHR_materials_specular", null);
  }
  for (const extension of document.getRoot().listExtensionsUsed()) {
    if (extension.extensionName === "KHR_materials_specular") extension.dispose();
  }
}
