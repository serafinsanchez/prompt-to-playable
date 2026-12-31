import * as THREE from "three";

/**
 * Read-only measurements of a rig: where its hips and feet are at rest and
 * throughout a clip. Everything the scene knows about gait, ground contact
 * and root position is measured from here instead of tuned per character.
 */

export type JointName = "hips" | "leftFoot" | "rightFoot" | "leftToe" | "rightToe";

/**
 * Matched by suffix: v1 rigs say `LeftFoot`, v2 mixamo rigs say
 * `mixamorig:LeftFoot`, which three's loader sanitizes to `mixamorigLeftFoot`.
 */
const JOINT_SUFFIX: Record<JointName, string> = {
  hips: "Hips",
  leftFoot: "LeftFoot",
  rightFoot: "RightFoot",
  leftToe: "LeftToeBase",
  rightToe: "RightToeBase",
};

const JOINT_NAMES = Object.keys(JOINT_SUFFIX) as JointName[];

export interface SkeletonProbe {
  /** Mesh-free copy of the node tree, always left in its rest pose. */
  root: THREE.Object3D;
  joints: Partial<Record<JointName, THREE.Object3D>>;
  /** Rest-pose positions, metres, in the rig's own space. */
  rest: Partial<Record<JointName, THREE.Vector3>>;
}

export interface JointSamples {
  duration: number;
  count: number;
  positions: Partial<Record<JointName, THREE.Vector3[]>>;
}

function copyNodes(source: THREE.Object3D): THREE.Object3D {
  const copy = new THREE.Object3D();
  copy.name = source.name;
  copy.position.copy(source.position);
  copy.quaternion.copy(source.quaternion);
  copy.scale.copy(source.scale);
  for (const child of source.children) copy.add(copyNodes(child));
  return copy;
}

/**
 * Copy a rig's node tree for measuring. Call it before the live scene is
 * first animated: the copy's pose at that moment is taken as the rest pose.
 */
export function probeSkeleton(rigScene: THREE.Object3D): SkeletonProbe {
  const root = copyNodes(rigScene);
  root.updateMatrixWorld(true);

  const joints: SkeletonProbe["joints"] = {};
  const rest: SkeletonProbe["rest"] = {};
  root.traverse((node) => {
    for (const joint of JOINT_NAMES) {
      if (joints[joint] || !node.name.endsWith(JOINT_SUFFIX[joint])) continue;
      joints[joint] = node;
      rest[joint] = node.getWorldPosition(new THREE.Vector3());
    }
  });
  return { root, joints, rest };
}

/** Names of the measured joints and all their ancestors; no other track can move them. */
function relevantNodes(probe: SkeletonProbe): Set<string> {
  const names = new Set<string>();
  for (const joint of Object.values(probe.joints)) {
    for (let node: THREE.Object3D | null = joint; node; node = node.parent) names.add(node.name);
  }
  return names;
}

/**
 * Joint positions at `count` even steps through one loop (the end is
 * excluded, since it is the start again). The probe is back at rest after.
 */
export function sampleClip(
  probe: SkeletonProbe,
  clip: THREE.AnimationClip,
  count: number,
): JointSamples {
  const relevant = relevantNodes(probe);
  const tracks = clip.tracks.filter((track) =>
    relevant.has(THREE.PropertyBinding.parseTrackName(track.name).nodeName),
  );
  const mixer = new THREE.AnimationMixer(probe.root);
  mixer.clipAction(new THREE.AnimationClip(clip.name, clip.duration, tracks)).play();

  const joints = Object.entries(probe.joints) as Array<[JointName, THREE.Object3D]>;
  const positions: JointSamples["positions"] = {};
  for (const [name] of joints) positions[name] = [];
  for (let i = 0; i < count; i++) {
    mixer.setTime((clip.duration * i) / count);
    probe.root.updateMatrixWorld(true);
    for (const [name, node] of joints) {
      positions[name]!.push(new THREE.Vector3().setFromMatrixPosition(node.matrixWorld));
    }
  }

  // Stopping hands every bone back its pre-animation transform.
  mixer.stopAllAction();
  probe.root.updateMatrixWorld(true);
  return { duration: clip.duration, count, positions };
}

/**
 * The parts that touch the ground, left then right. The ball of the foot
 * stays planted through push-off while the ankle already lifts, so toes are
 * the better witness; ankles are the fallback.
 */
export function groundPoints<T>(
  points: Partial<Record<JointName, T>>,
): { left: T; right: T } | null {
  if (points.leftToe && points.rightToe) return { left: points.leftToe, right: points.rightToe };
  if (points.leftFoot && points.rightFoot) return { left: points.leftFoot, right: points.rightFoot };
  return null;
}
