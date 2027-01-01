import { keepFour } from "./rows";
import { measurePoints, type PointSkin } from "./stretch";
import type { Topology } from "./topology";
import type { Pose } from "./types";

/** Aim a little inside the limit, so rounding can't push an edge back over it. */
const RELAX_MARGIN = 0.9;
const RELAX_STEPS = 60;
const RELAX_ROUNDS = 6;

/**
 * Pull the weights at the two ends of every overstretched edge toward each
 * other, by just enough to bring that edge back to its limit, and repeat. The
 * slack travels outward until the whole area shares it. Edges within the limit
 * are left alone. Returns which points changed.
 */
export function relax(
  rest: Float32Array,
  skin: PointSkin,
  topology: Topology,
  poses: readonly Pose[],
  fixed: Uint8Array,
): Uint8Array {
  const { bones, rows } = skin;
  const { edges } = topology;
  const touched = new Uint8Array(fixed.length);
  const pull = new Float32Array(rows.length);
  const share = new Float32Array(fixed.length);
  const telling = new Set<Pose>();
  // Only edges on a point that has moved can change, so only those are re-measured.
  let region: Uint32Array | undefined;
  for (let round = 0; round < RELAX_ROUNDS; round++) {
    const all = measurePoints(rest, skin, topology, poses, region);
    if (all.edges === 0) break;
    for (const pose of all.telling) telling.add(pose);
    for (let step = 0; step < RELAX_STEPS; step++) {
      const now = step === 0 ? all : measurePoints(rest, skin, topology, [...telling], region);
      const moved: number[] = [];
      for (let e = 0; e < now.growth.length; e++) {
        if (now.growth[e] === 0) continue;
        const [p, q] = [edges[e * 2], edges[e * 2 + 1]];
        if (fixed[p]) continue;
        const excess = 1 - (RELAX_MARGIN * now.limit[e]) / now.growth[e];
        for (const [from, to] of [[p, q], [q, p]]) {
          if (share[from] === 0) moved.push(from);
          share[from] += 1;
          for (let b = 0; b < bones; b++) {
            pull[from * bones + b] += (excess / 2) * (rows[to * bones + b] - rows[from * bones + b]);
          }
        }
      }
      if (moved.length === 0) break;
      let grew = false;
      for (const p of moved) {
        for (let b = 0; b < bones; b++) {
          // Averaged over the edges that pull, with a push so long chains settle quickly.
          rows[p * bones + b] += (1.5 * pull[p * bones + b]) / Math.max(1.5, share[p]);
          pull[p * bones + b] = 0;
        }
        share[p] = 0;
        if (!touched[p]) grew = true;
        touched[p] = 1;
      }
      if (grew) region = edgesOn(edges, touched);
      if (step % 10 === 9) keepFour(skin, touched);
    }
    keepFour(skin, touched);
  }
  return touched;
}

function edgesOn(edges: Uint32Array, points: Uint8Array): Uint32Array {
  const on: number[] = [];
  for (let e = 0; e < edges.length / 2; e++) if (points[edges[e * 2]] || points[edges[e * 2 + 1]]) on.push(e);
  return Uint32Array.from(on);
}
