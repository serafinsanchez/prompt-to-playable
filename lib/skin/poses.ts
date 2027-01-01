/**
 * Play a character's clips without three.js or a DOM, so the same sampler
 * feeds the repair in a browser worker and in the gallery scripts.
 */
import type { Pose, SkinMesh } from "./types";

type Mat4 = Float32Array;

export interface SkinRig {
  /** Every node the skeleton hangs from, parents before children. `parent` is -1 at the root. */
  nodes: { parent: number; translation: number[]; rotation: number[]; scale: number[] }[];
  /** Per bone: its node, its name, and (16 numbers each) its inverse bind matrix. */
  bones: { node: number; name: string }[];
  inverseBind: Float32Array;
}

export interface SkinClip {
  name: string;
  tracks: {
    node: number;
    path: "translation" | "rotation" | "scale";
    times: Float32Array;
    values: Float32Array;
  }[];
}

export interface SampledClips {
  poses: Pose[];
  /** Clip name of each pose. */
  clip: string[];
}

/** Steps per second. At 15, edges that were fine in every sample still overstretched in between. */
export const SAMPLE_RATE = 30;

function compose(t: ArrayLike<number>, r: ArrayLike<number>, s: ArrayLike<number>, out: Mat4): void {
  const [x, y, z, w] = [r[0], r[1], r[2], r[3]];
  out[0] = (1 - 2 * (y * y + z * z)) * s[0];
  out[1] = 2 * (x * y + z * w) * s[0];
  out[2] = 2 * (x * z - y * w) * s[0];
  out[4] = 2 * (x * y - z * w) * s[1];
  out[5] = (1 - 2 * (x * x + z * z)) * s[1];
  out[6] = 2 * (y * z + x * w) * s[1];
  out[8] = 2 * (x * z + y * w) * s[2];
  out[9] = 2 * (y * z - x * w) * s[2];
  out[10] = (1 - 2 * (x * x + y * y)) * s[2];
  out[12] = t[0];
  out[13] = t[1];
  out[14] = t[2];
  out[15] = 1;
}

/** out = a * b, for matrices whose last row is 0 0 0 1. */
function multiply(a: Mat4, b: Mat4, out: Mat4): void {
  for (let column = 0; column < 4; column++) {
    const c = column * 4;
    const last = column === 3 ? 1 : 0;
    for (let row = 0; row < 3; row++) {
      out[c + row] = a[row] * b[c] + a[4 + row] * b[c + 1] + a[8 + row] * b[c + 2] + a[12 + row] * last;
    }
    out[c + 3] = last;
  }
}

function invert(m: Mat4): Mat4 {
  const out = new Float32Array(16);
  const [a, b, c, d, e, f, g, h, i] = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  const det = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e);
  const inverse = [
    e * i - f * h, c * h - b * i, b * f - c * e,
    f * g - d * i, a * i - c * g, c * d - a * f,
    d * h - e * g, b * g - a * h, a * e - b * d,
  ].map((value) => value / det);
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 3; row++) out[column * 4 + row] = inverse[column * 3 + row];
  }
  for (let row = 0; row < 3; row++) {
    out[12 + row] = -(out[row] * m[12] + out[4 + row] * m[13] + out[8 + row] * m[14]);
  }
  out[15] = 1;
  return out;
}

/** Value of a linear track at `time`; rotations take the short way round. */
function sample(track: SkinClip["tracks"][number], time: number, out: number[]): void {
  const { times, values } = track;
  const width = track.path === "rotation" ? 4 : 3;
  let next = 1;
  while (next < times.length - 1 && times[next] < time) next++;
  const from = Math.min(next - 1, times.length - 1);
  const to = Math.min(next, times.length - 1);
  const span = times[to] - times[from];
  const f = span > 0 ? Math.min(1, Math.max(0, (time - times[from]) / span)) : 0;
  let dot = 0;
  for (let k = 0; k < width; k++) dot += values[from * width + k] * values[to * width + k];
  const sign = width === 4 && dot < 0 ? -1 : 1;
  for (let k = 0; k < width; k++) out[k] = values[from * width + k] * (1 - f) + sign * values[to * width + k] * f;
  if (width === 4) {
    const size = Math.hypot(out[0], out[1], out[2], out[3]) || 1;
    for (let k = 0; k < 4; k++) out[k] /= size;
  }
}

/** Skin matrices for the given node transforms, one 4x4 per bone. */
function skinMatrices(rig: SkinRig, local: SkinRig["nodes"], world: Mat4[]): Float32Array {
  const scratch = new Float32Array(16);
  local.forEach((node, n) => {
    compose(node.translation, node.rotation, node.scale, scratch);
    if (node.parent < 0) world[n].set(scratch);
    else multiply(world[node.parent], scratch, world[n]);
  });
  const out = new Float32Array(rig.bones.length * 16);
  rig.bones.forEach((bone, b) => {
    multiply(world[bone.node], rig.inverseBind.subarray(b * 16, b * 16 + 16), out.subarray(b * 16, b * 16 + 16));
  });
  return out;
}

/**
 * Sample every clip. File units differ (quantized gallery meshes, metres from
 * Meshy), so the mesh comes back in metres, with poses that expect it so.
 */
export function samplePoses(
  mesh: SkinMesh,
  rig: SkinRig,
  clips: readonly SkinClip[],
  rate: number = SAMPLE_RATE,
): { mesh: SkinMesh } & SampledClips {
  const world = rig.nodes.map(() => new Float32Array(16));
  // At rest every bone's matrix is the same one: the step from file units to metres.
  const toMetres = skinMatrices(rig, rig.nodes, world).slice(0, 16);
  const fromMetres = invert(toMetres);
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      positions[i + axis] =
        toMetres[axis] * mesh.positions[i] +
        toMetres[4 + axis] * mesh.positions[i + 1] +
        toMetres[8 + axis] * mesh.positions[i + 2] +
        toMetres[12 + axis];
    }
  }

  const poses: Pose[] = [];
  const clip: string[] = [];
  for (const { name, tracks } of clips) {
    const local = rig.nodes.map((node) => ({
      parent: node.parent,
      translation: [...node.translation],
      rotation: [...node.rotation],
      scale: [...node.scale],
    }));
    const duration = Math.max(0, ...tracks.map((track) => track.times[track.times.length - 1] ?? 0));
    const steps = Math.max(1, Math.ceil(duration * rate));
    for (let step = 0; step <= steps; step++) {
      for (const track of tracks) sample(track, (duration * step) / steps, local[track.node][track.path]);
      const pose = skinMatrices(rig, local, world);
      for (let b = 0; b < rig.bones.length; b++) {
        const matrix = pose.subarray(b * 16, b * 16 + 16);
        multiply(matrix.slice(), fromMetres, matrix);
      }
      poses.push(pose);
      clip.push(name);
    }
  }
  return { mesh: { ...mesh, positions }, poses, clip };
}
