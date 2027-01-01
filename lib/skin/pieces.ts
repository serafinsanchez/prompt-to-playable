import { strongest } from "./rows";
import { eachPose, type PointSkin } from "./stretch";
import { PointGrid, type Topology } from "./topology";
import type { Pose } from "./types";

export interface Fit {
  bone: number;
  /** How far the piece would move from where it is now if it followed only that bone. */
  drift: number;
  /** The same for the bone that fits it best of all, swinging ones included. */
  leastDrift: number;
  /** The two bones with the biggest share of it. */
  top: [number, number];
  /** Share of arm and leg bones. */
  limbs: number;
}

/** The single bone that best reproduces where the piece already goes, one that doesn't swing if it has any. */
export function bestBone(
  rest: Float32Array,
  skin: PointSkin,
  piece: Uint32Array,
  poses: readonly Pose[],
  limb: readonly boolean[],
  swings: readonly boolean[],
): Fit {
  const share = new Float32Array(skin.bones);
  for (const p of piece) for (let b = 0; b < skin.bones; b++) share[b] += skin.rows[p * skin.bones + b] / piece.length;
  const sample = piece.length > 60 ? piece.filter((_, i) => i % Math.ceil(piece.length / 60) === 0) : piece;
  const candidates = [...share.keys()].filter((b) => share[b] > 0.05);
  const error = new Float64Array(candidates.length);
  eachPose(rest, skin, poses, sample, (at, index) => {
    const pose = poses[index];
    candidates.forEach((b, c) => {
      const m = b * 16;
      for (const p of sample) {
        const [x, y, z] = [rest[p * 3], rest[p * 3 + 1], rest[p * 3 + 2]];
        for (let axis = 0; axis < 3; axis++) {
          const there = pose[m + axis] * x + pose[m + 4 + axis] * y + pose[m + 8 + axis] * z + pose[m + 12 + axis];
          error[c] += (there - at[p * 3 + axis]) ** 2;
        }
      }
    });
  });
  const closest = (bones: number[]) => bones.reduce((best, c) => (error[c] < error[best] ? c : best));
  const all = [...candidates.keys()];
  const steady = all.filter((c) => !swings[candidates[c]]);
  // A sleeve or a boot has nothing steady near it. It won't go solid either way.
  const best = closest(steady.length > 0 ? steady : all);
  const drift = (c: number) => Math.sqrt(error[c] / (sample.length * poses.length));
  const [first, second] = strongest(share, 2);
  return {
    bone: candidates[best],
    drift: drift(best),
    leastDrift: drift(closest(all)),
    top: [first, second],
    limbs: share.reduce((sum, w, b) => sum + (limb[b] ? w : 0), 0),
  };
}

function bounds(rest: Float32Array, piece: Uint32Array): { low: number[]; high: number[] } {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const p of piece) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], rest[p * 3 + axis]);
      high[axis] = Math.max(high[axis], rest[p * 3 + axis]);
    }
  }
  return { low, high };
}

/** Diagonal of the piece's bounding box, in metres. */
export function size(rest: Float32Array, piece: Uint32Array): number {
  const { low, high } = bounds(rest, piece);
  return Math.hypot(...low.map((value, axis) => high[axis] - value));
}

/** Does `small` sit within `big`'s bounds, give or take its thickness? */
export function inside(rest: Float32Array, small: Uint32Array, big: Uint32Array): boolean {
  const margin = 0.02;
  const [a, b] = [bounds(rest, small), bounds(rest, big)];
  return a.low.every((low, axis) => low >= b.low[axis] - margin && a.high[axis] <= b.high[axis] + margin);
}

/** Points of different pieces this close in the bind pose are in contact. */
const TOUCH = 0.015;

/** For every piece, the points where it touches other pieces: [own, other] pairs by other piece. */
export function findContacts(rest: Float32Array, topology: Topology): Map<number, [number, number][]>[] {
  const owner = new Uint32Array(topology.vertex.length);
  topology.pieces.forEach((piece, i) => piece.forEach((p) => (owner[p] = i)));
  const grid = new PointGrid(rest, TOUCH);
  for (let p = 0; p < owner.length; p++) grid.add(p);
  const contacts = topology.pieces.map(() => new Map<number, [number, number][]>());
  for (let p = 0; p < owner.length; p++) {
    const nearest = new Map<number, [number, number]>();
    grid.near(p, (q, distance) => {
      if (owner[q] === owner[p]) return;
      if (distance < (nearest.get(owner[q])?.[1] ?? Infinity)) nearest.set(owner[q], [q, distance]);
    });
    for (const [other, [q]] of nearest) {
      const pairs = contacts[owner[p]].get(other);
      if (pairs) pairs.push([p, q]);
      else contacts[owner[p]].set(other, [[p, q]]);
    }
  }
  return contacts;
}

/**
 * How far a piece comes away from each thing it touches, in metres, averaged
 * over the contact, at the worst moment.
 */
export function gaps(
  rest: Float32Array,
  skin: PointSkin,
  contacts: Map<number, [number, number][]>,
  poses: readonly Pose[],
): number[] {
  return [...contacts.values()].map((pairs) => {
    let widest = 0;
    eachPose(rest, skin, poses, pairs.flat(), (at) => {
      let sum = 0;
      for (const [p, q] of pairs) {
        sum += Math.hypot(at[p * 3] - at[q * 3], at[p * 3 + 1] - at[q * 3 + 1], at[p * 3 + 2] - at[q * 3 + 2]);
      }
      widest = Math.max(widest, sum / pairs.length);
    });
    return widest;
  });
}

/** Sort pieces into groups that touch each other, directly or through one another. */
export function clusters(pieces: readonly number[], contacts: readonly Map<number, unknown>[]): number[][] {
  const left = new Set(pieces);
  const groups: number[][] = [];
  for (const first of pieces) {
    if (!left.delete(first)) continue;
    const group = [first];
    for (const i of group) for (const o of contacts[i].keys()) if (left.delete(o)) group.push(o);
    groups.push(group);
  }
  return groups;
}
