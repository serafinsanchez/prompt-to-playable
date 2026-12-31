import type { ClipName } from "./clip-binding";
import {
  GAIT_RATE_MAX,
  IDLE_FULL_SPEED,
  WALK_BLEND_IN_SPEED,
  WALK_STRETCH_MAX,
} from "./controls";
import { nativeSpeed, type Gait } from "./gait";

/**
 * What the body is doing, coarsely. Locomotion blends idle/walk/run by
 * speed; airborne and emote hand the pose to their one-shot clip.
 */
export type MotionMode = "locomotion" | "airborne" | "emote";

/** Normalized blend weight per clip. Always sums to 1. */
export type ClipWeights = Record<ClipName, number>;

export interface Gaits {
  walk: Gait;
  run: Gait;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const lerp = (from: number, to: number, t: number) => from + (to - from) * t;

/** 0 below `from`, 1 above `to`, linear ramp between. */
const ramp = (value: number, from: number, to: number) =>
  clamp((value - from) / (to - from), 0, 1);

/**
 * How much run to mix into the walk so the blend covers ground at
 * `planarSpeed`. Stride length and cycle time both blend linearly with the
 * weight, so the blend's own speed is (stride) / (period); this solves that
 * for the weight.
 *
 * The walk is a stroll (about 0.7 m/s), so near it playback may run up to
 * WALK_STRETCH_MAX fast before run joins in. The allowance fades out toward
 * the run's own speed: a sprint is the run clip, played as authored.
 */
export function runBlend(planarSpeed: number, { walk, run }: Gaits): number {
  const walkSpeed = nativeSpeed(walk);
  const runSpeed = nativeSpeed(run);
  // A pair that isn't slow-then-fast has no blend space between them.
  if (runSpeed <= walkSpeed) return planarSpeed > walkSpeed ? 1 : 0;

  const stretch = lerp(
    WALK_STRETCH_MAX,
    1,
    ramp(planarSpeed, walkSpeed * WALK_STRETCH_MAX, runSpeed),
  );
  const target = clamp(planarSpeed / stretch, walkSpeed, runSpeed);
  return clamp(
    (target * walk.period - walk.stride) /
      (run.stride - walk.stride - target * (run.period - walk.period)),
    0,
    1,
  );
}

/**
 * Shared gait phase, in cycles, after the body moves `distance` metres over
 * `delta` seconds. Both clips read this one phase, so feet meet like for
 * like, and tying it to distance rather than time keeps a planted foot
 * planted through every acceleration.
 */
export function advanceGaitPhase(
  phase: number,
  distance: number,
  delta: number,
  runShare: number,
  { walk, run }: Gaits,
): number {
  const stride = lerp(walk.stride, run.stride, runShare);
  const period = lerp(walk.period, run.period, runShare);
  // The cap absorbs teleports and physics spikes, not normal movement.
  return phase + Math.min(distance / stride, (GAIT_RATE_MAX * delta) / period);
}

/** Pure clip-blend policy (US-01b req 2): who owns the pose, by mode and ground speed. */
export function computeClipWeights(
  mode: MotionMode,
  planarSpeed: number,
  gaits: Gaits,
): ClipWeights {
  const weights: ClipWeights = { idle: 0, walk: 0, run: 0, jump: 0, emote: 0 };
  if (mode === "airborne") {
    weights.jump = 1;
  } else if (mode === "emote") {
    weights.emote = 1;
  } else {
    const moving = ramp(planarSpeed, IDLE_FULL_SPEED, WALK_BLEND_IN_SPEED);
    const run = runBlend(planarSpeed, gaits);
    weights.idle = 1 - moving;
    weights.walk = moving * (1 - run);
    weights.run = moving * run;
  }
  return weights;
}
