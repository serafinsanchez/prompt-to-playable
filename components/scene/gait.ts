import { groundPoints, type JointSamples } from "./skeleton";

/**
 * What a walk or run loop really does with its feet. Meshy's library clips
 * play in place and ship no metadata: the walk holds three stride cycles in
 * one loop, the run one, and each covers ground at a speed that depends on
 * the character's leg length. All of it can be read off the feet.
 */
export interface Gait {
  /** Stride cycles (left step + right step) in one loop of the clip. */
  cycles: number;
  /** Where in a cycle the left foot is furthest forward, 0 to 1. */
  peak: number;
  /** Ground covered per cycle, metres. */
  stride: number;
  /** Seconds per cycle at playback rate 1. */
  period: number;
}

/** Ground speed (m/s) at which the clip's planted foot stands still. */
export const nativeSpeed = (gait: Gait) => gait.stride / gait.period;

/** A foot within this height (m) of its lowest point is carrying weight. */
const CONTACT_BAND = 0.025;
/** Less front-to-back foot swing than this (m) is not a gait. */
const MIN_SWING = 0.05;
const MAX_CYCLES = 8;
/** Enough steps per loop to catch a run's short ground contact. */
const MIN_SAMPLES = 96;
const SAMPLE_RATE = 30;

export const gaitSampleCount = (duration: number) =>
  Math.max(MIN_SAMPLES, Math.round(duration * SAMPLE_RATE));

/** Gallery medians, for a rig whose feet can't be found by name. */
export const FALLBACK_GAIT: Record<"walk" | "run", (duration: number) => Gait> = {
  walk: (duration) => fallbackGait(duration, 3, 0.13, 0.7),
  run: (duration) => fallbackGait(duration, 1, 0.87, 4.1),
};

function fallbackGait(duration: number, cycles: number, peak: number, speed: number): Gait {
  const period = duration / cycles;
  return { cycles, peak, period, stride: speed * period };
}

const mod1 = (value: number) => ((value % 1) + 1) % 1;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * The strongest harmonic of how far the left foot leads the right. Its
 * frequency counts the strides and its phase lines two clips up foot for
 * foot, using the whole loop instead of one noisy contact frame.
 */
function swingHarmonic(lead: number[]): { cycles: number; peak: number; amplitude: number } {
  let best = { cycles: 1, peak: 0, amplitude: 0 };
  for (let cycles = 1; cycles <= MAX_CYCLES; cycles++) {
    let cos = 0;
    let sin = 0;
    lead.forEach((value, i) => {
      const angle = (2 * Math.PI * cycles * i) / lead.length;
      cos += value * Math.cos(angle);
      sin += value * Math.sin(angle);
    });
    const amplitude = (2 * Math.hypot(cos, sin)) / lead.length;
    if (amplitude > best.amplitude) {
      best = { cycles, peak: mod1(Math.atan2(sin, cos) / (2 * Math.PI)), amplitude };
    }
  }
  return best;
}

/**
 * Measure a loop that faces +Z (every Meshy clip does). Null when there are
 * no feet to follow or they don't stride.
 */
export function measureGait({ positions, duration, count }: JointSamples): Gait | null {
  const feet = groundPoints(positions);
  if (!feet) return null;

  const swing = swingHarmonic(feet.left.map((left, i) => left.z - feet.right[i].z));
  if (swing.amplitude < MIN_SWING) return null;

  // In place, a planted foot travels backward exactly as fast as the body
  // would travel forward. Median, because heel strike and toe-off smear it.
  const step = duration / count;
  const plantedSpeeds: number[] = [];
  for (const foot of [feet.left, feet.right]) {
    const floor = Math.min(...foot.map((point) => point.y));
    foot.forEach((point, i) => {
      if (point.y > floor + CONTACT_BAND) return;
      const before = foot[(i + count - 1) % count];
      const after = foot[(i + 1) % count];
      plantedSpeeds.push((before.z - after.z) / (2 * step));
    });
  }
  const speed = median(plantedSpeeds);
  if (!(speed > 0)) return null;

  const period = duration / swing.cycles;
  return { cycles: swing.cycles, peak: swing.peak, period, stride: speed * period };
}

/**
 * Clip time for a shared gait phase, counted in cycles. The same phase puts
 * every gait's left foot at the same point of its step.
 */
export function gaitClipTime(gait: Gait, phase: number): number {
  return mod1((phase + gait.peak) / gait.cycles) * gait.cycles * gait.period;
}
