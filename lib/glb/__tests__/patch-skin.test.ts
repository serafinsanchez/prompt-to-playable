import { NodeIO } from "@gltf-transform/core";
import { describe, expect, it } from "vitest";
import { patchSkin } from "../patch-skin";
import { addRotationClip, makeRigDoc } from "./fixtures";

const REPAIR = {
  joints: Uint16Array.from([0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
  weights: Float32Array.from([0.25, 0.75, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
  indices: Uint32Array.from([2, 1, 0]),
};

async function skinnedGlb(): Promise<Uint8Array> {
  const document = makeRigDoc();
  addRotationClip(document, "walk", 30);
  const buffer = document.getRoot().listBuffers()[0];
  const primitive = document.getRoot().listMeshes()[0].listPrimitives()[0];
  const accessor = (type: "VEC4" | "SCALAR", array: Uint16Array<ArrayBuffer> | Float32Array<ArrayBuffer>) =>
    document.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  primitive
    .setAttribute("JOINTS_0", accessor("VEC4", new Uint16Array(12)))
    .setAttribute("WEIGHTS_0", accessor("VEC4", Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])))
    .setIndices(accessor("SCALAR", Uint16Array.from([0, 1, 2])));
  return new NodeIO().writeBinary(document);
}

describe("patchSkin", () => {
  it("writes a GLB that reads back with the new weights and everything else intact", async () => {
    const glb = await skinnedGlb();
    const patched = await new NodeIO().readBinary(patchSkin(glb, REPAIR));
    const [primitive] = patched.getRoot().listMeshes()[0].listPrimitives();
    expect([...primitive.getAttribute("JOINTS_0")!.getArray()!]).toEqual([...REPAIR.joints]);
    expect([...primitive.getAttribute("WEIGHTS_0")!.getArray()!]).toEqual([...REPAIR.weights]);
    expect([...primitive.getIndices()!.getArray()!]).toEqual([2, 1, 0]);
    expect([...primitive.getAttribute("POSITION")!.getArray()!]).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(patched.getRoot().listAnimations()[0].getName()).toBe("walk");
    expect(patched.getRoot().listSkins()[0].listJoints()).toHaveLength(2);
  });

  it("reads from the middle of a bigger buffer, as a fetch may hand it over", async () => {
    const glb = await skinnedGlb();
    const roomy = new Uint8Array(glb.byteLength + 8);
    roomy.set(glb, 8);
    expect(patchSkin(roomy.subarray(8), REPAIR)).toEqual(patchSkin(glb, REPAIR));
  });

  it("refuses what is not a GLB instead of saving rubbish", () => {
    expect(() => patchSkin(new TextEncoder().encode('{"error":"expired"}'), REPAIR)).toThrow(/Not a GLB/);
    expect(() => patchSkin(new Uint8Array(0), REPAIR)).toThrow(/Not a GLB/);
  });
});
