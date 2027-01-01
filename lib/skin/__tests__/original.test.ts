import { describe, expect, it } from "vitest";
import { packWeights, removedTriangles, restoreTriangles } from "../original";

describe("packWeights", () => {
  it.each([8, 16] as const)("always adds up to exactly one at %i bits", (bits) => {
    const one = 2 ** bits - 1;
    const weights = Float32Array.from([1, 0, 0, 0, 1 / 3, 1 / 3, 1 / 3, 0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.5, 0, 0]);
    const packed = packWeights(weights, bits);
    for (let i = 0; i < packed.length; i += 4) {
      expect([...packed.subarray(i, i + 4)].reduce((sum, w) => sum + w, 0)).toBe(one);
    }
    packed.forEach((w, i) => expect(Math.abs(w / one - weights[i])).toBeLessThan(1 / one));
  });
});

describe("removed triangles", () => {
  it("come back exactly as they were", () => {
    const before = Uint32Array.from([0, 1, 2, 2, 1, 3, 4, 5, 6]);
    const after = Uint32Array.from([0, 1, 2, 2, 2, 2, 4, 5, 6]);
    expect([...restoreTriangles(after, removedTriangles(before, after))]).toEqual([...before]);
  });
  it("are none when nothing was cut", () => {
    const same = Uint32Array.from([0, 1, 2]);
    expect(removedTriangles(same, same.slice())).toHaveLength(0);
  });
});
