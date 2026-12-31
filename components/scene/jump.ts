import { FALL_GRAVITY_SCALE, GRAVITY, JUMP_VELOCITY } from "./controls";
import { groundPoints, type JointSamples } from "./skeleton";

/** When a jump clip's feet are off the ground, in clip seconds. */
export interface Flight {
  takeoff: number;
  landing: number;
}

/** Both feet above this height (m) over their lowest point: airborne. */
const FLIGHT_CLEARANCE = 0.05;
/** Playback ceiling: past it a mismatched landing looks better than the speed does. */
const RATE_MAX = 2;

/** The longest stretch with both feet up, or null if the clip never leaves the ground. */
export function findFlight({ positions, duration, count }: JointSamples): Flight | null {
  const feet = groundPoints(positions);
  if (!feet) return null;
  const lowest = feet.left.map((left, i) => Math.min(left.y, feet.right[i].y));
  const floor = Math.min(...lowest);

  let best: [number, number] | null = null;
  let start = -1;
  for (let i = 0; i <= count; i++) {
    const airborne = i < count && lowest[i] > floor + FLIGHT_CLEARANCE;
    if (airborne && start < 0) start = i;
    if (!airborne && start >= 0) {
      if (!best || i - start > best[1] - best[0]) best = [start, i];
      start = -1;
    }
  }
  if (!best) return null;
  const step = duration / count;
  return { takeoff: best[0] * step, landing: best[1] * step };
}

/**
 * Seconds until a body `lift` metres up, moving at `verticalSpeed`, is back
 * on the floor. ecctrl falls under stronger gravity than it rises.
 */
export function timeToLand(verticalSpeed: number, lift: number): number {
  const rise = Math.max(0, verticalSpeed) / GRAVITY;
  const apex = Math.max(0, lift) + (rise * rise * GRAVITY) / 2;
  const gravity = GRAVITY * FALL_GRAVITY_SCALE;
  const fallSpeed = Math.max(0, -verticalSpeed);
  return rise + (Math.sqrt(fallSpeed * fallSpeed + 2 * gravity * apex) - fallSpeed) / gravity;
}

/**
 * Playback rate that brings the clip's feet down when the body lands. Asked
 * again every frame, because the arc isn't known at launch: ecctrl's float
 * spring drags on the body for as long as its ground ray still hits, so a
 * tapped jump rises about 0.2 m where a held one reaches 1.2.
 */
export function jumpRate(flight: Flight, clipTime: number, secondsLeft: number): number {
  // Already reaching for the floor: hold that pose until it arrives.
  if (clipTime >= flight.landing) return 0;
  return Math.min(RATE_MAX, (flight.landing - clipTime) / Math.max(secondsLeft, 1e-3));
}

export interface AirState {
  airborne: boolean;
  /** True for the single step in which the body left the ground. */
  launched: boolean;
  verticalSpeed: number;
}

export const GROUNDED: AirState = { airborne: false, launched: false, verticalSpeed: 0 };

/** Rising faster than this (m/s) is a jump, not the capsule's float spring settling. */
const LAUNCH_SPEED = JUMP_VELOCITY / 2;
/** The ground ray still hits for a few frames after takeoff; only a slow or falling body lands. */
const LANDING_SPEED = 0.5;

/**
 * Airborne or not, read from the physics body. ecctrl's own state machine
 * can't be trusted here: a tapped jump key is already up while its ground
 * ray still hits, so it falls back to idle before the character is off the
 * floor, and a held key re-jumps without ever leaving the "jump" state.
 */
export function stepAirState(
  previous: AirState,
  verticalSpeed: number,
  grounded: boolean,
): AirState {
  const launched = verticalSpeed > LAUNCH_SPEED && previous.verticalSpeed <= LAUNCH_SPEED;
  const landed = grounded && verticalSpeed <= LANDING_SPEED;
  return { launched, airborne: launched || (previous.airborne && !landed), verticalSpeed };
}
