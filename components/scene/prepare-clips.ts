import * as THREE from "three";
import { CLIP_NAMES, type ClipName } from "./clip-binding";
import { FALLBACK_GAIT, gaitSampleCount, measureGait, type Gait } from "./gait";
import { findFlight, type Flight } from "./jump";
import { anchorHips, groundShift, meanHips, trimLeadIn } from "./root-anchor";
import { probeSkeleton, sampleClip, type JointSamples, type SkeletonProbe } from "./skeleton";

type ClipSet = Record<ClipName, THREE.AnimationClip>;

/** Five clips that stand on one spot, plus what their feet do. */
export interface PreparedClips {
  clips: ClipSet;
  gaits: { walk: Gait; run: Gait };
  flight: Flight | null;
}

/** Steps for clips where only the average stance or the airtime matters. */
const COARSE_RATE = 15;
const JUMP_RATE = 60;

function sampleCount(name: ClipName, duration: number): number {
  if (name === "walk" || name === "run") return gaitSampleCount(duration);
  return Math.max(2, Math.round(duration * (name === "jump" ? JUMP_RATE : COARSE_RATE)));
}

function prepare(probe: SkeletonProbe, sources: ClipSet): PreparedClips {
  const trimmed = {} as ClipSet;
  const samples = {} as Record<ClipName, JointSamples>;
  for (const name of CLIP_NAMES) {
    trimmed[name] = trimLeadIn(sources[name]);
    samples[name] = sampleClip(probe, trimmed[name], sampleCount(name, trimmed[name].duration));
  }

  // Idle is the reference stance: every other clip is moved to where it stands.
  const stance = meanHips(samples.idle);
  const standingHeight = stance ? stance.y + groundShift(probe, samples.idle) : Infinity;
  const clips = {} as ClipSet;
  for (const name of CLIP_NAMES) {
    const hips = meanHips(samples[name]);
    const offset = new THREE.Vector3();
    if (stance && hips) offset.subVectors(stance, hips);
    offset.y = groundShift(probe, samples[name]);
    // Physics carries the body up in a jump; the clip only keeps its crouch.
    clips[name] = anchorHips(
      probe,
      trimmed[name],
      offset,
      name === "jump" ? standingHeight : Infinity,
    );
  }

  return {
    clips,
    gaits: {
      walk: measureGait(samples.walk) ?? FALLBACK_GAIT.walk(trimmed.walk.duration),
      run: measureGait(samples.run) ?? FALLBACK_GAIT.run(trimmed.run.duration),
    },
    flight: findFlight(samples.jump),
  };
}

/**
 * `useGLTF` hands back the same scene on every visit, still in whatever pose
 * it was last left. Probing once, before it is ever animated, is what makes
 * the rest pose trustworthy.
 */
const probes = new WeakMap<THREE.Object3D, SkeletonProbe>();
const prepared = new WeakMap<THREE.Object3D, { sources: ClipSet; result: PreparedClips }>();

/** Measure and re-seat a character's clips. Never touches the scene or the source clips. */
export function prepareClips(rigScene: THREE.Object3D, sources: ClipSet): PreparedClips {
  const cached = prepared.get(rigScene);
  if (cached && CLIP_NAMES.every((name) => cached.sources[name] === sources[name])) {
    return cached.result;
  }
  let probe = probes.get(rigScene);
  if (!probe) {
    probe = probeSkeleton(rigScene);
    probes.set(rigScene, probe);
  }
  const result = prepare(probe, sources);
  prepared.set(rigScene, { sources: { ...sources }, result });
  return result;
}
