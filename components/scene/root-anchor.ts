import * as THREE from "three";
import { groundPoints, type JointSamples, type SkeletonProbe } from "./skeleton";

/**
 * Meshy's library clips were captured separately: each stands on its own
 * spot at its own height (the walk and the wave float about 8 cm up, the
 * wave also stands 40 cm off to the side). These helpers re-seat a clip so
 * physics alone decides where the character is.
 *
 * All of them return new clips. `useGLTF` caches the originals, so editing
 * in place would shift a character further on every visit to the stage.
 */

/** Largest believable height correction (m); past it the measurement is wrong, not the clip. */
const MAX_GROUND_SHIFT = 0.2;

/**
 * Meshy's first key sits one frame in, which holds the pose for that frame
 * on every loop: a visible hitch in a 0.73s run cycle.
 */
export function trimLeadIn(clip: THREE.AnimationClip): THREE.AnimationClip {
  const trimmed = clip.clone();
  const start = Math.min(...trimmed.tracks.map((track) => track.times[0]));
  if (!(start > 0)) return trimmed;
  for (const track of trimmed.tracks) track.shift(-start);
  trimmed.duration -= start;
  return trimmed;
}

/** Mean hips position over a clip: where the clip "stands". */
export function meanHips(samples: JointSamples): THREE.Vector3 | null {
  const hips = samples.positions.hips;
  if (!hips?.length) return null;
  return hips
    .reduce((sum, point) => sum.add(point), new THREE.Vector3())
    .divideScalar(hips.length);
}

/**
 * How far to move a clip vertically so its lowest foot contact sits where
 * the feet sit at rest, which is how the mesh was modelled to stand.
 */
export function groundShift(probe: SkeletonProbe, samples: JointSamples): number {
  const rest = groundPoints(probe.rest);
  const feet = groundPoints(samples.positions);
  if (!rest || !feet) return 0;
  const lowest = Math.min(...feet.left.map((p) => p.y), ...feet.right.map((p) => p.y));
  const shift = Math.min(rest.left.y, rest.right.y) - lowest;
  return Math.abs(shift) <= MAX_GROUND_SHIFT ? shift : 0;
}

/**
 * Move a clip's hips by `offset`, then hold them at or below `ceiling`.
 * Both are in rig space (metres, Y up), while the keys live in the hips'
 * parent space, which may be scaled (v1 rigs: centimetres) or rotated.
 */
export function anchorHips(
  probe: SkeletonProbe,
  clip: THREE.AnimationClip,
  offset: THREE.Vector3,
  ceiling = Infinity,
): THREE.AnimationClip {
  const hips = probe.joints.hips;
  if (!hips?.parent) return clip;
  const trackName = `${hips.name}.position`;
  const toRig = hips.parent.matrixWorld;
  const toParent = toRig.clone().invert();
  const point = new THREE.Vector3();

  const tracks = clip.tracks.map((track) => {
    // Cubic tracks interleave tangents with values; Meshy never exports them.
    if (track.name !== trackName || track.values.length !== track.times.length * 3) return track;
    const moved = track.clone();
    for (let i = 0; i < moved.values.length; i += 3) {
      point.fromArray(moved.values, i).applyMatrix4(toRig).add(offset);
      point.y = Math.min(point.y, ceiling);
      point.applyMatrix4(toParent).toArray(moved.values, i);
    }
    return moved;
  });
  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}
