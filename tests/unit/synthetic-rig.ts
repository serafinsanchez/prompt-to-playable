import * as THREE from "three";
import { CLIP_NAMES, type ClipName } from "../../components/scene/clip-binding";

/**
 * A stick figure whose gait is known in advance, so measurements can be
 * checked against the truth. Two layouts mirror what Meshy ships: v1 rigs
 * (centimetre bones under a 0.01-scaled Armature, `LeftFoot`) and v2 rigs
 * (metres, `mixamorigLeftFoot`, here also under a rotated parent).
 */
export interface RigLayout {
  prefix: string;
  /** Rig units per metre. */
  unit: number;
  /** Rotation of the node above the hips. */
  parentTilt: number;
}

export const V1_LAYOUT: RigLayout = { prefix: "", unit: 100, parentTilt: 0 };
export const V2_LAYOUT: RigLayout = { prefix: "mixamorig", unit: 1, parentTilt: -Math.PI / 2 };

/** Rest pose, metres: hips at 1.0, toes 4 cm up. */
export const REST_HIPS_Y = 1;
export const REST_TOE_Y = 0.04;

export function makeRig({ prefix, unit, parentTilt }: RigLayout): THREE.Group {
  const scene = new THREE.Group();
  const armature = new THREE.Object3D();
  armature.name = "Armature";
  armature.scale.setScalar(1 / unit);
  armature.rotation.x = parentTilt;
  scene.add(armature);

  const joint = (name: string, parent: THREE.Object3D) => {
    const node = new THREE.Bone();
    node.name = `${prefix}${name}`;
    parent.add(node);
    return node;
  };
  const hips = joint("Hips", armature);
  hips.position.copy(toParent({ prefix, unit, parentTilt }, new THREE.Vector3(0, REST_HIPS_Y, 0)));
  // Undo the parent's tilt so toe keys below are plain rig-space offsets from the hips.
  hips.rotation.x = -parentTilt;
  for (const side of ["Left", "Right"]) {
    const toe = joint(`${side}ToeBase`, hips);
    toe.position.set((side === "Left" ? 0.1 : -0.1) * unit, (REST_TOE_Y - REST_HIPS_Y) * unit, 0);
  }
  return scene;
}

function toParent({ unit, parentTilt }: RigLayout, point: THREE.Vector3): THREE.Vector3 {
  return point.applyAxisAngle(new THREE.Vector3(1, 0, 0), -parentTilt).multiplyScalar(unit);
}

export interface Pose {
  hips: THREE.Vector3;
  /** World positions, metres. */
  left: THREE.Vector3;
  right: THREE.Vector3;
}

/** Bake poses (rig space, metres) into a clip in the layout's own units. */
export function makeClip(
  name: string,
  layout: RigLayout,
  duration: number,
  poseAt: (t: number) => Pose,
  { leadIn = 0, fps = 60 }: { leadIn?: number; fps?: number } = {},
): THREE.AnimationClip {
  const steps = Math.round(duration * fps);
  const times: number[] = [];
  const hips: number[] = [];
  const left: number[] = [];
  const right: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const pose = poseAt((duration * i) / steps);
    times.push(leadIn + (duration * i) / steps);
    left.push(...pose.left.clone().sub(pose.hips).multiplyScalar(layout.unit).toArray());
    right.push(...pose.right.clone().sub(pose.hips).multiplyScalar(layout.unit).toArray());
    hips.push(...toParent(layout, pose.hips.clone()).toArray());
  }
  const track = (joint: string, values: number[]) =>
    new THREE.VectorKeyframeTrack(`${layout.prefix}${joint}.position`, times, values);
  return new THREE.AnimationClip(name, duration + leadIn, [
    track("Hips", hips),
    track("LeftToeBase", left),
    track("RightToeBase", right),
  ]);
}

export interface StrideSpec {
  speed: number;
  period: number;
  cycles: number;
  /** Share of a cycle each foot is planted. */
  duty?: number;
  /** Cycle fraction the clip starts at. */
  start?: number;
  /** Extra height the whole clip floats at. */
  float?: number;
  offset?: [number, number];
}

/** In-place stride: a planted foot slides back at exactly `speed`, then swings forward. */
export function stridePose(spec: StrideSpec): (t: number) => Pose {
  const { speed, period, duty = 0.5, start = 0, float = 0, offset = [0, 0] } = spec;
  const reach = (speed * period * duty) / 2;
  const foot = (phase: number, x: number) => {
    const p = ((phase % 1) + 1) % 1;
    const planted = p < duty;
    const swing = (p - duty) / (1 - duty);
    const z = planted ? reach - (2 * reach * p) / duty : -reach + 2 * reach * swing;
    const y = REST_TOE_Y + (planted ? 0 : 0.15 * Math.sin(Math.PI * swing));
    return new THREE.Vector3(x + offset[0], y + float, z + offset[1]);
  };
  return (t) => {
    const phase = t / period + start;
    return {
      hips: new THREE.Vector3(offset[0], REST_HIPS_Y - 0.05 + float, offset[1]),
      left: foot(phase, 0.1),
      right: foot(phase + 0.5, -0.1),
    };
  };
}

const standing = (x = 0, z = 0, float = 0) => (): Pose => ({
  hips: new THREE.Vector3(x, REST_HIPS_Y - 0.02 + float, z),
  left: new THREE.Vector3(0.1 + x, REST_TOE_Y + float, z),
  right: new THREE.Vector3(-0.1 + x, REST_TOE_Y + float, z),
});

/** Crouch, leave the ground at 0.5s, peak half a metre up, touch down at 1.1s, recover. */
export function jumpPose(t: number): Pose {
  const airborne = t > 0.5 && t < 1.1;
  const height = airborne ? 0.5 * Math.sin((Math.PI * (t - 0.5)) / 0.6) : 0;
  const crouch = airborne ? 0 : 0.35 * Math.sin((Math.PI * Math.min(t, 1.6 - t)) / 0.5);
  return {
    hips: new THREE.Vector3(0, REST_HIPS_Y - 0.02 + height - Math.max(0, crouch), 0),
    left: new THREE.Vector3(0.1, REST_TOE_Y + height, 0),
    right: new THREE.Vector3(-0.1, REST_TOE_Y + height, 0),
  };
}

export const WALK_SPEC: StrideSpec = { speed: 0.75, period: 1.4, cycles: 3, duty: 0.6, start: 0.2, float: 0.08 };
export const RUN_SPEC: StrideSpec = { speed: 4, period: 0.72, cycles: 1, duty: 0.3, start: 0.7 };

export function makeClips(layout: RigLayout): Record<ClipName, THREE.AnimationClip> {
  const clips = {
    idle: makeClip("Idle", layout, 1, standing()),
    walk: makeClip("Walk", layout, WALK_SPEC.period * WALK_SPEC.cycles, stridePose(WALK_SPEC)),
    run: makeClip("Run", layout, RUN_SPEC.period, stridePose(RUN_SPEC)),
    jump: makeClip("Jump", layout, 1.6, jumpPose),
    // Stands off to the side and floats, like Meshy's wave.
    emote: makeClip("Wave", layout, 2, standing(0.35, -0.3, 0.08)),
  };
  return Object.fromEntries(CLIP_NAMES.map((name) => [name, clips[name]])) as Record<
    ClipName,
    THREE.AnimationClip
  >;
}
