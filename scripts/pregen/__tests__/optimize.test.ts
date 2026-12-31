import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { Document, NodeIO } from "@gltf-transform/core";

import { makeAnimateDoc, writeFixtureGlb } from "../../../lib/glb/__tests__/fixtures";
import { ANIMATION_CLIPS } from "../../../lib/meshy/types";
import {
  countTriangles,
  createGalleryIO,
  optimizeCharacter,
  optimizeClipGlb,
  optimizeRigGlb,
  splitClips,
} from "../optimize";

/**
 * 4×4 noise PNG. Deliberately NOT a solid color: prune() correctly folds
 * single-color textures into material factors, and this test needs the
 * texture to survive optimization the way real Meshy textures do.
 */
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAT0lEQVQImQFEALv/AAmwluQCvp7GajfHZCvhewgABkrQTFNGHciZ1ttMkwXFQwBn0h00wSvuJuzovDhKVbUkAAebUbh4m3XWBfGeXQ19Ntr+EB4xyGWl1gAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * Synthetic stand-in for a Meshy character GLB: skinned-ish node tree, a
 * textured mesh with plenty of f32 geometry (so compression has something to
 * chew on), and one long animation — mirrors what rig/animate downloads
 * contain, at a fraction of the size.
 */
async function makeCharacterGlb(withAnimation: boolean): Promise<Uint8Array> {
  const document = new Document();
  const buffer = document.createBuffer();
  const scene = document.createScene("Scene");

  const triangleCount = 512;
  const positions = new Float32Array(triangleCount * 3 * 3).map(() => Math.random());
  const position = document
    .createAccessor("POSITION")
    .setType("VEC3")
    .setArray(positions)
    .setBuffer(buffer);
  const texcoord = document
    .createAccessor("TEXCOORD_0")
    .setType("VEC2")
    .setArray(new Float32Array(triangleCount * 3 * 2).map(() => Math.random()))
    .setBuffer(buffer);

  const texture = document.createTexture("texture_0").setImage(TINY_PNG).setMimeType("image/png");
  const material = document.createMaterial("Material_1").setBaseColorTexture(texture);
  const primitive = document
    .createPrimitive()
    .setAttribute("POSITION", position)
    .setAttribute("TEXCOORD_0", texcoord)
    .setMaterial(material);
  const mesh = document.createMesh("char").addPrimitive(primitive);

  const hips = document.createNode("Hips");
  const spine = document.createNode("Spine");
  hips.addChild(spine);
  const body = document.createNode("char1").setMesh(mesh);
  scene.addChild(hips);
  scene.addChild(body);

  if (withAnimation) {
    const keyframes = 240;
    const input = document
      .createAccessor("times")
      .setType("SCALAR")
      .setArray(new Float32Array(keyframes).map((_, i) => i / 30))
      .setBuffer(buffer);
    const output = document
      .createAccessor("rotations")
      .setType("VEC4")
      .setArray(new Float32Array(keyframes * 4).map(() => Math.random()))
      .setBuffer(buffer);
    const sampler = document.createAnimationSampler().setInput(input).setOutput(output);
    const channel = document
      .createAnimationChannel()
      .setTargetNode(spine)
      .setTargetPath("rotation")
      .setSampler(sampler);
    document.createAnimation("Armature|Idle|baselayer").addSampler(sampler).addChannel(channel);
  }

  return new NodeIO().writeBinary(document);
}

describe("optimizeRigGlb", () => {
  it("emits a smaller GLB that re-parses with the same triangle count", async () => {
    const io = await createGalleryIO();
    const raw = await makeCharacterGlb(true);

    const { glb, polyCount } = await optimizeRigGlb(io, raw);
    expect(glb.byteLength).toBeLessThan(raw.byteLength);
    expect(polyCount).toBe(512);

    const reread = await io.readBinary(glb); // throws if the output is invalid glTF
    expect(countTriangles(reread)).toBe(512);
    // The rig's embedded rest animation is dropped — clips ship separately.
    expect(reread.getRoot().listAnimations()).toHaveLength(0);
    expect(reread.getRoot().listTextures().length).toBeGreaterThan(0);
  });
});

describe("optimizeClipGlb", () => {
  it("strips mesh, material, and texture but keeps the named animation targets", async () => {
    const io = await createGalleryIO();
    const raw = await makeCharacterGlb(true);

    const glb = await optimizeClipGlb(io, raw);
    expect(glb.byteLength).toBeLessThan(raw.byteLength);

    const reread = await io.readBinary(glb);
    const root = reread.getRoot();
    expect(root.listMeshes()).toHaveLength(0);
    expect(root.listTextures()).toHaveLength(0);
    expect(root.listAnimations()).toHaveLength(1);
    expect(root.listAnimations()[0].getName()).toBe("Armature|Idle|baselayer");
    // three.js binds clip tracks onto the rig's scene graph by node NAME.
    expect(root.listNodes().map((node) => node.getName())).toContain("Spine");
  });

  it("refuses a GLB with no animation instead of emitting an empty file", async () => {
    const io = await createGalleryIO();
    const raw = await makeCharacterGlb(false);
    await expect(optimizeClipGlb(io, raw)).rejects.toThrow(/no animation/);
  });
});

describe("splitClips", () => {
  it("cuts the animate GLB into one animation-only file per clip, by position", async () => {
    const io = await createGalleryIO();
    const clips = await splitClips(io, await writeFixtureGlb(makeAnimateDoc()));

    const names: string[] = [];
    for (const clip of ANIMATION_CLIPS) {
      const root = (await io.readBinary(clips[clip])).getRoot();
      expect(root.listMeshes()).toHaveLength(0);
      expect(root.listAnimations()).toHaveLength(1);
      // One clip's times and rotations; the other four clips' keyframes are gone.
      expect(root.listAccessors()).toHaveLength(2);
      names.push(root.listAnimations()[0].getName());
    }
    expect(names).toEqual(["Idle", "Casual_Walk", "Run_02", "Regular_Jump", "Big_Wave_Hello"]);
  });

  it.each([4, 6])("refuses %i clips rather than guess which is which", async (count) => {
    const io = await createGalleryIO();
    const names = Array.from({ length: count }, (_, i) => `Take_${String(i)}`);
    const glb = await writeFixtureGlb(makeAnimateDoc(names));
    await expect(splitClips(io, glb)).rejects.toThrow(`holds ${String(count)} clips, expected 5`);
  });

  it("keeps Mixamo bone names and meter-scale motion intact", async () => {
    // v2 rigs: "mixamorig:" bones, and hip travel of centimeters written in
    // meters, which a fixed-precision codec could flatten.
    const io = await createGalleryIO();
    const document = makeAnimateDoc();
    const hips = document.getRoot().listNodes().find((node) => node.getName() === "Hips");
    if (!hips) throw new Error("fixture has no Hips");
    hips.setName("mixamorig:Hips");
    const buffer = document.getRoot().listBuffers()[0];
    const path = Array.from({ length: 60 }, (_, i) => [0.002 * Math.sin(i), 0.95 + 0.001 * i, 0.004 * i]);
    const sampler = document
      .createAnimationSampler()
      .setInput(
        document.createAccessor().setType("SCALAR").setArray(new Float32Array(path.map((_, i) => i / 30))).setBuffer(buffer),
      )
      .setOutput(document.createAccessor().setType("VEC3").setArray(new Float32Array(path.flat())).setBuffer(buffer));
    document.getRoot().listAnimations()[1].addSampler(sampler).addChannel(
      document.createAnimationChannel().setTargetNode(hips).setTargetPath("translation").setSampler(sampler),
    );

    const { walk } = await splitClips(io, await writeFixtureGlb(document));
    const [animation] = (await io.readBinary(walk)).getRoot().listAnimations();
    const channel = animation.listChannels().find((each) => each.getTargetPath() === "translation");
    expect(channel?.getTargetNode()?.getName()).toBe("mixamorig:Hips");
    const output = channel?.getSampler()?.getOutput();
    expect(output?.getCount()).toBe(path.length);
    for (const [i, point] of path.entries()) {
      for (const [axis, value] of (output?.getElement(i, []) ?? []).entries()) {
        expect(Math.abs(value - point[axis])).toBeLessThan(0.0005); // half a millimeter
      }
    }
  });
});

// Full-size integration pass against a real spike run. spike-output/ is
// gitignored, so this only runs where one exists. API v2 runs hold one animate
// GLB with five clips; the day-0 v1 run holds one file per clip.
const spikeDir = join(process.cwd(), "spike-output");
const spikeFile = (name: string) => new Uint8Array(readFileSync(join(spikeDir, name)));
const bundledRun = existsSync(join(spikeDir, "animate.glb"));
const perClipRun = existsSync(join(spikeDir, "animate-idle.glb"));
describe.skipIf(!bundledRun && !perClipRun)("spike GLBs (integration)", () => {
  it("optimizes the real character far under the raw file size", async () => {
    const io = await createGalleryIO();
    const raw = bundledRun
      ? spikeFile("animate.glb")
      : {
          rig: spikeFile("rig.glb"),
          clips: Object.fromEntries(
            ANIMATION_CLIPS.map((clip) => [clip, spikeFile(`animate-${clip}.glb`)]),
          ) as Record<(typeof ANIMATION_CLIPS)[number], Uint8Array>,
        };
    const triangles = countTriangles(await io.readBinary(raw instanceof Uint8Array ? raw : raw.rig));

    const optimized = await optimizeCharacter(io, raw);
    expect(optimized.polyCount).toBe(triangles);
    expect(optimized.rig.byteLength).toBeLessThan(4 * 1024 * 1024);
    for (const clip of ANIMATION_CLIPS) {
      expect(optimized.clips[clip].byteLength).toBeLessThan(300 * 1024);
    }

    // The renderable rig keeps its skinning and its (downscaled) texture.
    const rig = await io.readBinary(optimized.rig);
    expect(countTriangles(rig)).toBe(triangles);
    expect(rig.getRoot().listSkins()).toHaveLength(1);
    for (const texture of rig.getRoot().listTextures()) {
      expect(texture.getSize()).toEqual([2048, 2048]);
      // WebP is what makes 2048 affordable — PNG at this size was 8.1 MB.
      expect(texture.getMimeType()).toBe("image/webp");
    }
  }, 60_000);
});
