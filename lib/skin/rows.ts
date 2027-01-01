import type { PointSkin } from "./stretch";
import type { Topology } from "./topology";
import type { SkinMesh } from "./types";

export function readRows(mesh: SkinMesh, topology: Topology, bones: number): PointSkin {
  const rows = new Float32Array(topology.vertex.length * bones);
  topology.vertex.forEach((v, p) => {
    for (let k = 0; k < 4; k++) rows[p * bones + mesh.joints[v * 4 + k]] += mesh.weights[v * 4 + k];
  });
  return { bones, rows };
}

export function strongest(row: Float32Array, count: number): number[] {
  return [...row.keys()].sort((a, b) => row[b] - row[a]).slice(0, count);
}

export function keepFour({ bones, rows }: PointSkin, only: Uint8Array): void {
  for (let p = 0; p < only.length; p++) {
    if (!only[p]) continue;
    const row = rows.subarray(p * bones, (p + 1) * bones);
    const top = strongest(row, 4);
    const kept = top.map((b) => row[b]);
    const sum = kept.reduce((total, w) => total + w, 0);
    row.fill(0);
    top.forEach((b, k) => (row[b] = kept[k] / sum));
  }
}

export function writeRows({ bones, rows }: PointSkin, topology: Topology) {
  const joints = new Uint16Array(topology.point.length * 4);
  const weights = new Float32Array(topology.point.length * 4);
  const top = Array.from(topology.vertex, (_, p) => strongest(rows.subarray(p * bones, (p + 1) * bones), 4));
  topology.point.forEach((p, v) => {
    top[p].forEach((b, k) => {
      const w = rows[p * bones + b];
      joints[v * 4 + k] = w > 0 ? b : 0;
      weights[v * 4 + k] = w;
    });
  });
  return { joints, weights };
}

export function bindTo({ bones, rows }: PointSkin, piece: Uint32Array, bone: number): void {
  for (const p of piece) {
    rows.fill(0, p * bones, (p + 1) * bones);
    rows[p * bones + bone] = 1;
  }
}

/** Add the same change to every point of a piece, so it keeps its shape while it moves over. */
export function shiftRows(skin: PointSkin, piece: Uint32Array, shift: Float32Array): void {
  const only = new Uint8Array(skin.rows.length / skin.bones);
  for (const p of piece) {
    only[p] = 1;
    for (let b = 0; b < skin.bones; b++) {
      const at = p * skin.bones + b;
      skin.rows[at] = Math.max(0, skin.rows[at] + shift[b]);
    }
  }
  keepFour(skin, only);
}
