/** Small skins with one known fault each. Two bones: a trunk that stays put and an arm that swings. */
import type { Pose, SkinMesh } from "../types";

export const BONES = ["mixamorig:Spine", "mixamorig:LeftArm", "mixamorig:RightArm"];
export const [SPINE, LEFT, RIGHT] = [0, 1, 2];

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** Trunk still, both arms moved sideways, away from each other. */
export const spread = (metres: number): Pose =>
  Float32Array.from([
    ...IDENTITY,
    ...[...IDENTITY.slice(0, 12), -metres, 0, 0, 1],
    ...[...IDENTITY.slice(0, 12), metres, 0, 0, 1],
  ]);

type Weigh = (x: number, y: number) => Partial<Record<number, number>>;

/** A flat grid of `columns` by `rows` points, `step` apart, from (x, y). */
export function sheet(x: number, y: number, z: number, columns: number, rows: number, step: number, weigh: Weigh): SkinMesh {
  const positions: number[] = [];
  const joints: number[] = [];
  const weights: number[] = [];
  const indices: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const at: [number, number] = [x + c * step, y + r * step];
      positions.push(...at, z);
      const shares = Object.entries(weigh(...at));
      for (let k = 0; k < 4; k++) {
        joints.push(Number(shares[k]?.[0] ?? 0));
        weights.push(shares[k]?.[1] ?? 0);
      }
      if (r === 0 || c === 0) continue;
      const i = r * columns + c;
      indices.push(i - columns - 1, i - columns, i, i - columns - 1, i, i - 1);
    }
  }
  return {
    positions: Float32Array.from(positions),
    joints: Uint16Array.from(joints),
    weights: Float32Array.from(weights),
    indices: Uint32Array.from(indices),
  };
}

export function join(...parts: SkinMesh[]): SkinMesh {
  let offset = 0;
  const indices: number[] = [];
  for (const part of parts) {
    for (const i of part.indices) indices.push(i + offset);
    offset += part.positions.length / 3;
  }
  return {
    positions: Float32Array.from(parts.flatMap((part) => [...part.positions])),
    joints: Uint16Array.from(parts.flatMap((part) => [...part.joints])),
    weights: Float32Array.from(parts.flatMap((part) => [...part.weights])),
    indices: Uint32Array.from(indices),
  };
}

/** A trunk big enough to be the body: 1 m by 1 m, all spine. */
export const trunk = (): SkinMesh => sheet(-0.5, 0, 0, 41, 41, 0.025, () => ({ [SPINE]: 1 }));
