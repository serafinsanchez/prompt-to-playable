/**
 * No gallery character stretches, checked on the committed files. The browser
 * reads the same files through three.js, so that reader is held to the same
 * numbers here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Document, NodeIO } from "@gltf-transform/core";
import { beforeAll, describe, expect, it } from "vitest";
import type * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { readSkinSource } from "../../components/scene/skin-source";
import { readClip, readRig, readSkin } from "../../lib/glb/skin";
import { ANIMATION_CLIPS, type AnimationClip } from "../../lib/meshy/types";
import { inspectSkin } from "../../lib/skin/inspect";
import { measureSkin } from "../../lib/skin/measure";
import { ORIGINAL_JOINTS, ORIGINAL_WEIGHTS } from "../../lib/skin/original";
import { samplePoses } from "../../lib/skin/poses";
import { createGalleryIO } from "../../scripts/pregen/optimize";
import { MAX_LOOSE, MAX_STRETCH, MAX_STRETCHED_EDGES } from "../../scripts/pregen/repair-rig";

const PUBLIC = join(__dirname, "../../public");
interface ManifestEntry {
  slug: string;
  glbPath: string;
  clipPaths: Record<AnimationClip, string>;
}
const manifest = JSON.parse(readFileSync(join(PUBLIC, "gallery/manifest.json"), "utf8")) as ManifestEntry[];
const file = (path: string) => new Uint8Array(readFileSync(join(PUBLIC, path)));

let io: NodeIO;
beforeAll(async () => {
  io = await createGalleryIO();
});

async function open(entry: ManifestEntry) {
  const rig = await io.readBinary(file(entry.glbPath));
  const clips = [];
  for (const name of ANIMATION_CLIPS) {
    const clip = await io.readBinary(file(entry.clipPaths[name]));
    clips.push(readClip(rig, clip.getRoot().listAnimations()[0], name));
  }
  return { rig, clips };
}

function stretch(rig: Document, clips: Parameters<typeof samplePoses>[2], original = false) {
  const mesh = original ? readSkin(rig, { joints: ORIGINAL_JOINTS, weights: ORIGINAL_WEIGHTS }) : readSkin(rig);
  const skeleton = readRig(rig);
  const sampled = samplePoses(mesh, skeleton, clips);
  return measureSkin(sampled.mesh, skeleton.bones.length, sampled.poses);
}

describe.each(manifest.map((entry) => [entry.slug, entry] as const))("%s", (_, entry) => {
  it("moves without stretching, and keeps Meshy's weights to compare with", async () => {
    const { rig, clips } = await open(entry);
    const repaired = stretch(rig, clips);
    expect(repaired.worst).toBeLessThan(MAX_STRETCH);
    expect(repaired.edges).toBeLessThanOrEqual(MAX_STRETCHED_EDGES);
    expect(repaired.loosest).toBeLessThan(MAX_LOOSE);
    expect(stretch(rig, clips, true).edges).toBeGreaterThan(repaired.edges * 5);
  }, 30_000);
});

describe("the browser's reader", () => {
  it("finds in the puppet what the gallery build found, cut strand included", async () => {
    const entry = manifest.find(({ slug }) => slug === "clockwork-puppet")!;
    const { rig, clips } = await open(entry);
    // Images can't be decoded in Node, and the skin doesn't need them.
    for (const texture of rig.getRoot().listTextures()) texture.dispose();
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const load = async (glb: Uint8Array) => loader.parseAsync(new Uint8Array(glb).buffer, "");
    const { scene } = await load(await io.writeBinary(rig));
    const animations: Record<string, THREE.AnimationClip> = {};
    for (const name of ANIMATION_CLIPS) animations[name] = (await load(file(entry.clipPaths[name]))).animations[0];

    const source = readSkinSource(scene, animations)!;
    expect(source.shipsRepaired).toBe(true);
    const report = inspectSkin(source.original, source.rig, source.clips);
    const before = stretch(rig, clips, true);
    expect(report.cut).toHaveLength(1);
    expect(report.before.worst).toBeCloseTo(before.worst, 3);
    expect(report.after.worst).toBeLessThan(MAX_STRETCH);
  }, 30_000);

  it("has nothing to say about a model without a skin", async () => {
    const { Group } = await import("three");
    expect(readSkinSource(new Group(), {})).toBeNull();
  });
});
