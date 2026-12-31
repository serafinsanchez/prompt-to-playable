import { describe, expect, it } from "vitest";
import { ANIMATION_CLIPS, type AnimationClip } from "../../meshy/types";
import type { Document } from "@gltf-transform/core";
import { frameMismatch, mergeCharacter, normalizeMaterials } from "../merge";
import { addRotationClip, makeClipDoc, makeRigDoc } from "./fixtures";

function makeClips(): Record<AnimationClip, Document> {
  return Object.fromEntries(
    ANIMATION_CLIPS.map((clip, index) => [clip, makeClipDoc(index * 10)]),
  ) as Record<AnimationClip, Document>;
}

describe("mergeCharacter", () => {
  it("produces exactly the five named clips, one mesh, one skin", async () => {
    const merged = await mergeCharacter(makeRigDoc({ junkAnimation: true }), makeClips());
    const root = merged.getRoot();
    expect(root.listAnimations().map((a) => a.getName()).sort()).toEqual(
      [...ANIMATION_CLIPS].sort(),
    );
    expect(root.listMeshes()).toHaveLength(1);
    expect(root.listSkins()).toHaveLength(1);
  });

  it("strips the rig's junk rig-pose animation", async () => {
    const merged = await mergeCharacter(makeRigDoc({ junkAnimation: true }), makeClips());
    const names = merged.getRoot().listAnimations().map((a) => a.getName());
    expect(names).not.toContain("Armature|clip0|baselayer");
  });

  it("retargets every channel onto the rig's own nodes", async () => {
    const merged = await mergeCharacter(makeRigDoc(), makeClips());
    const rigNodes = new Set(merged.getRoot().listNodes());
    for (const animation of merged.getRoot().listAnimations()) {
      for (const channel of animation.listChannels()) {
        expect(rigNodes.has(channel.getTargetNode()!)).toBe(true);
      }
    }
  });

  it("throws a clear error on a bone the rig doesn't have", async () => {
    const clips = makeClips();
    clips.walk = makeClipDoc(0, { boneName: "Pelvis" });
    await expect(mergeCharacter(makeRigDoc(), clips)).rejects.toThrow(
      /clip "walk".*"Pelvis".*missing/,
    );
  });

  // Meshy v2's rig and animate files: same bone names, roots 90 degrees apart.
  it("refuses a clip whose skeleton sits in another frame, instead of tipping the character over", async () => {
    const clips = makeClips();
    const armature = clips.idle.getRoot().listNodes().find((node) => node.getName() === "Armature");
    armature?.setRotation([Math.SQRT1_2, 0, 0, Math.SQRT1_2]);
    await expect(mergeCharacter(makeRigDoc(), clips)).rejects.toThrow(
      /clip "idle": clip skeleton is turned 90 degrees/,
    );
  });

  it("counts a skeleton at the scene root as unrotated", () => {
    const rooted = makeRigDoc();
    const nodes = rooted.getRoot().listNodes();
    const hips = nodes.find((node) => node.getName() === "Hips");
    if (hips) rooted.getRoot().listScenes()[0].addChild(hips);
    const turned = makeClips().idle;
    expect(frameMismatch(rooted, turned)).toBeNull();
    turned
      .getRoot()
      .listNodes()
      .find((node) => node.getName() === "Armature")
      ?.setRotation([Math.SQRT1_2, 0, 0, Math.SQRT1_2]);
    expect(frameMismatch(rooted, turned)).toMatch(/90 degrees/);
  });

  it("throws when a clip document has more than one animation", async () => {
    const clips = makeClips();
    const walk = makeClipDoc(0);
    addRotationClip(walk, "second", 5); // a second animation in one clip file
    clips.walk = walk;
    await expect(mergeCharacter(makeRigDoc(), clips)).rejects.toThrow(/expected exactly 1/);
  });
});

describe("normalizeMaterials", () => {
  it("clears the emissive viewer hack and drops KHR_materials_specular", () => {
    const rig = makeRigDoc({ emissiveHack: true });
    normalizeMaterials(rig);
    const material = rig.getRoot().listMaterials()[0];
    expect(material.getEmissiveFactor()).toEqual([0, 0, 0]);
    expect(material.getEmissiveTexture()).toBeNull();
    expect(material.getExtension("KHR_materials_specular")).toBeNull();
    const used = rig.getRoot().listExtensionsUsed().map((e) => e.extensionName);
    expect(used).not.toContain("KHR_materials_specular");
  });
});
