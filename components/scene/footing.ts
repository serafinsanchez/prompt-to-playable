import { MathUtils } from "three";

/**
 * Where to draw the feet. ecctrl floats its capsule on a spring it pushes
 * once per rendered frame, so how high it rests depends on the frame rate:
 * about 0.86 m at 12 fps, 1.00 m at 60. A fixed offset can only suit one.
 * The stage floor is flat, so stand the character on it directly and use
 * the capsule only for how far a jump has carried it.
 */
export interface Footing {
  /** Capsule height while last standing, metres. */
  ride: number;
  /** Height of the soles above the floor, metres. */
  lift: number;
}

export const STANDING: Footing = { ride: 0, lift: 0 };

/** Catches the last few centimetres between ecctrl calling it landed and the floor (λ). */
const LANDING_DAMP = 25;

export function stepFooting(
  previous: Footing,
  capsuleHeight: number,
  airborne: boolean,
  delta: number,
): Footing {
  if (!airborne) {
    return { ride: capsuleHeight, lift: MathUtils.damp(previous.lift, 0, LANDING_DAMP, delta) };
  }
  return { ride: previous.ride, lift: Math.max(0, capsuleHeight - previous.ride) };
}
