import type { Topology } from "./topology";
import type { Pose, Stretch } from "./types";

/**
 * An edge counts as stretched when it grows by both of these at once. Length
 * alone would flag every bent knee; ratio alone would flag specks.
 */
export const STRETCH_METRES = 0.02;
export const STRETCH_RATIO = 1.6;

/** Skin weights per point: a full row of bones each, so smoothing can add bones freely. */
export interface PointSkin {
  bones: number;
  rows: Float32Array;
}

/** The bones each point actually follows, packed: most of a full row is zeros. */
interface Packed {
  start: Uint32Array;
  bone: Uint16Array;
  weight: Float32Array;
}

function pack({ bones, rows }: PointSkin, points: ArrayLike<number>): Packed {
  const start = new Uint32Array(points.length + 1);
  const bone: number[] = [];
  const weight: number[] = [];
  for (let i = 0; i < points.length; i++) {
    for (let b = 0; b < bones; b++) {
      const w = rows[points[i] * bones + b];
      if (w > 0) {
        bone.push(b);
        weight.push(w);
      }
    }
    start[i + 1] = bone.length;
  }
  return { start, bone: Uint16Array.from(bone), weight: Float32Array.from(weight) };
}

/** Visit each pose with the given points moved to where it puts them: xyz at `at[p * 3]`. */
export function eachPose(
  rest: Float32Array,
  skin: PointSkin,
  poses: readonly Pose[],
  points: ArrayLike<number>,
  visit: (at: Float32Array, pose: number) => void,
): void {
  const { start, bone, weight } = pack(skin, points);
  const at = new Float32Array(rest.length);
  poses.forEach((pose, index) => {
    for (let i = 0; i < points.length; i++) {
      const p = points[i] * 3;
      const x = rest[p];
      const y = rest[p + 1];
      const z = rest[p + 2];
      let ox = 0;
      let oy = 0;
      let oz = 0;
      for (let k = start[i]; k < start[i + 1]; k++) {
        const m = bone[k] * 16;
        const w = weight[k];
        ox += w * (pose[m] * x + pose[m + 4] * y + pose[m + 8] * z + pose[m + 12]);
        oy += w * (pose[m + 1] * x + pose[m + 5] * y + pose[m + 9] * z + pose[m + 13]);
        oz += w * (pose[m + 2] * x + pose[m + 6] * y + pose[m + 10] * z + pose[m + 14]);
      }
      at[p] = ox;
      at[p + 1] = oy;
      at[p + 2] = oz;
    }
    visit(at, index);
  });
}

function length(at: Float32Array, a: number, b: number): number {
  const x = at[a * 3] - at[b * 3];
  const y = at[a * 3 + 1] - at[b * 3 + 1];
  const z = at[a * 3 + 2] - at[b * 3 + 2];
  return Math.sqrt(x * x + y * y + z * z);
}

export interface PointStretch {
  perPoint: Float32Array;
  worst: number;
  worstPose: number;
  edges: number;
  /** Per edge: metres grown at its worst, or 0 when within its limit. */
  growth: Float32Array;
  /** Per edge: metres it may grow. */
  limit: Float32Array;
  /** Poses holding some edge's worst moment: enough to re-check a repair quickly. */
  telling: Pose[];
}

/**
 * Each edge, in every pose, against its own length in the bind pose. `only`
 * (edge numbers) narrows it to the edges that can have changed.
 */
export function measurePoints(
  rest: Float32Array,
  skin: PointSkin,
  topology: Topology,
  poses: readonly Pose[],
  only?: Uint32Array,
): PointStretch {
  const { edges, vertex } = topology;
  const tested = only ?? Uint32Array.from({ length: edges.length / 2 }, (_, e) => e);
  const points = only
    ? Uint32Array.from(new Set(Array.from(only).flatMap((e) => [edges[e * 2], edges[e * 2 + 1]])))
    : Uint32Array.from(vertex.keys());
  const growth = new Float32Array(edges.length / 2);
  const when = new Int32Array(edges.length / 2).fill(-1);
  const restLength = Float32Array.from(tested, (e) => length(rest, edges[e * 2], edges[e * 2 + 1]));
  const limit = new Float32Array(edges.length / 2);
  tested.forEach((e, i) => (limit[e] = Math.max(STRETCH_METRES, restLength[i] * (STRETCH_RATIO - 1))));

  eachPose(rest, skin, poses, points, (at, index) => {
    for (let i = 0; i < tested.length; i++) {
      const e = tested[i];
      const grown = length(at, edges[e * 2], edges[e * 2 + 1]) - restLength[i];
      if (grown > limit[e] && grown > growth[e]) {
        growth[e] = grown;
        when[e] = index;
      }
    }
  });

  const perPoint = new Float32Array(vertex.length);
  let worst = 0;
  let worstPose = -1;
  let count = 0;
  const telling = new Set<number>();
  for (let e = 0; e < growth.length; e++) {
    if (growth[e] === 0) continue;
    count++;
    telling.add(when[e]);
    if (growth[e] > worst) {
      worst = growth[e];
      worstPose = when[e];
    }
    for (const p of [edges[e * 2], edges[e * 2 + 1]]) perPoint[p] = Math.max(perPoint[p], growth[e]);
  }
  return { perPoint, worst, worstPose, edges: count, growth, limit, telling: [...telling].map((index) => poses[index]) };
}

export function toVertices({ perPoint, worst, worstPose, edges }: PointStretch, topology: Topology): Stretch {
  return { worst, worstPose, edges, perVertex: Float32Array.from(topology.point, (p) => perPoint[p]) };
}
