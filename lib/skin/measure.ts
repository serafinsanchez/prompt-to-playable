import { loosest } from "./loose";
import { readRows } from "./rows";
import { measurePoints, toVertices } from "./stretch";
import { buildTopology } from "./topology";
import type { Pose, SkinMesh, Stretch } from "./types";

export interface SkinMeasure extends Stretch {
  /** How far the loosest part strays, by its own size (loose.ts). */
  loosest: number;
}

/** How much a skin stretches and comes apart in these poses, without changing anything. */
export function measureSkin(mesh: SkinMesh, bones: number, poses: readonly Pose[]): SkinMeasure {
  const topology = buildTopology(mesh);
  const rest = new Float32Array(topology.vertex.length * 3);
  topology.vertex.forEach((v, p) => rest.set(mesh.positions.subarray(v * 3, v * 3 + 3), p * 3));
  const skin = readRows(mesh, topology, bones);
  return { ...toVertices(measurePoints(rest, skin, topology, poses), topology), loosest: loosest(rest, skin, topology, poses) };
}
