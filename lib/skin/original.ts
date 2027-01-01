/**
 * A repaired gallery file keeps Meshy's own weights next to the repaired ones,
 * so the app can show both. Engines ignore attributes that start with "_".
 */
export const ORIGINAL_JOINTS = "_MESHY_JOINTS";
export const ORIGINAL_WEIGHTS = "_MESHY_WEIGHTS";
/** Mesh extras key: triangles the repair took out, as [triangle, a, b, c, triangle, a, ...]. */
export const ORIGINAL_TRIANGLES = "meshyTriangles";

/** What `original` has and `repaired` lost, in the form ORIGINAL_TRIANGLES stores. */
export function removedTriangles(original: Uint32Array, repaired: Uint32Array): number[] {
  const removed: number[] = [];
  for (let i = 0; i < original.length; i += 3) {
    if (original[i + 1] !== repaired[i + 1] || original[i + 2] !== repaired[i + 2]) {
      removed.push(i / 3, original[i], original[i + 1], original[i + 2]);
    }
  }
  return removed;
}

export function restoreTriangles(repaired: Uint32Array, removed: readonly number[]): Uint32Array {
  const indices = repaired.slice();
  for (let i = 0; i < removed.length; i += 4) indices.set(removed.slice(i + 1, i + 4), removed[i] * 3);
  return indices;
}

/**
 * Weights as whole fractions that add up to exactly 1: rounding goes to
 * whoever lost the most by it. 8 bits hold Meshy's weights as the optimizer
 * left them. Repaired ones need 16: rounding to 8 moves a raised arm by
 * millimetres, which undid part of the repair.
 */
export function packWeights(weights: Float32Array, bits: 8 | 16): Uint8Array<ArrayBuffer> | Uint16Array<ArrayBuffer> {
  const one = 2 ** bits - 1;
  const out = bits === 8 ? new Uint8Array(weights.length) : new Uint16Array(weights.length);
  for (let i = 0; i < weights.length; i += 4) {
    let left = one;
    for (let k = 0; k < 4; k++) left -= out[i + k] = Math.floor(weights[i + k] * one);
    const order = [0, 1, 2, 3].sort((a, b) => ((weights[i + b] * one) % 1) - ((weights[i + a] * one) % 1));
    for (let k = 0; left > 0; k++, left--) out[i + order[k % 4]]++;
  }
  return out;
}
