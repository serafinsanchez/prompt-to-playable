/**
 * The one place controls live (US-01b req 1). Key bindings, movement
 * speeds, and clip-blend tuning are all remapped here — nothing else
 * hardcodes a key or a velocity.
 */

/** drei <KeyboardControls> action names — ecctrl reads these five, we read the rest. */
export const CONTROL = {
  forward: "forward",
  backward: "backward",
  leftward: "leftward",
  rightward: "rightward",
  jump: "jump",
  run: "run",
  emote: "action1",
} as const;

/** KeyboardEvent codes per action. Arrows + WASD walk, Shift runs, Space jumps, E emotes. */
export const CONTROL_MAP = [
  { name: CONTROL.forward, keys: ["ArrowUp", "KeyW"] },
  { name: CONTROL.backward, keys: ["ArrowDown", "KeyS"] },
  { name: CONTROL.leftward, keys: ["ArrowLeft", "KeyA"] },
  { name: CONTROL.rightward, keys: ["ArrowRight", "KeyD"] },
  { name: CONTROL.jump, keys: ["Space"] },
  { name: CONTROL.run, keys: ["ShiftLeft", "ShiftRight"] },
  { name: CONTROL.emote, keys: ["KeyE"] },
];

/** Key codes that count as "the visitor moved" — the control hint fades on the first one. */
export const MOVEMENT_KEY_CODES = new Set(
  CONTROL_MAP.filter((entry) => entry.name !== CONTROL.emote).flatMap((entry) => entry.keys),
);

/**
 * Ground speeds (m/s) ecctrl holds, picked for what the clips can cover
 * without skating. Measured across the gallery, the walk loop covers about
 * 0.7 m/s and the run loop 3.8 to 4.3. Walking at 1.6 is a brisk one-second
 * stride with a third of the run mixed in; sprinting at 4.0 is the run clip
 * within a few percent of its own speed.
 */
export const WALK_FULL_SPEED = 1.6;
/** Sprint multiplier — ecctrl's `sprintMult`; run cruise = walk × this. */
export const SPRINT_MULT = 2.5;
/** Ground speed at full sprint. */
export const RUN_FULL_SPEED = WALK_FULL_SPEED * SPRINT_MULT;
/** Below this planar speed the character is standing — idle owns the pose. */
export const IDLE_FULL_SPEED = 0.15;
/** Planar speed at which the gait fully replaces idle: the walk clip's own pace. */
export const WALK_BLEND_IN_SPEED = 0.7;

/** How much faster than authored the walk may play before run is mixed in. */
export const WALK_STRETCH_MAX = 1.3;
/** Playback ceiling for any gait blend. */
export const GAIT_RATE_MAX = 1.5;

/** ecctrl jump impulse velocity. */
export const JUMP_VELOCITY = 3.6;
/** Rapier's default world gravity (m/s²). */
export const GRAVITY = 9.81;
/** ecctrl multiplies gravity by this on the way down, for a snappier landing. */
export const FALL_GRAVITY_SCALE = 2.5;

/** Square play-area half-extent (m) — invisible walls keep the knight on the lit stage. */
export const STAGE_BOUNDS = 8.5;

/** Camera: default and portrait follow distances (portrait pulls back, US-01a behavior). */
export const CAM_DISTANCE = 3.4;
export const CAM_DISTANCE_PORTRAIT = 4.4;
