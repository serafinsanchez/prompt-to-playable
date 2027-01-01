/**
 * Gallery binding QA (TASK-06b) — the `scripts/spike/check-binding.mts`
 * pattern pointed at the committed gallery instead of spike-output/.
 *
 * For every manifest entry it verifies, offline and for free:
 *
 * - the rig GLB decodes (meshopt) and still carries its textures;
 * - each of the five clip GLBs holds exactly one animation whose channel
 *   target nodes ALL exist in the rig skeleton (zero missing = clips bind);
 * - each clip's skeleton sits in the same frame as the rig's (else he lies down);
 * - walk and run travel along +Z, in the clip files and in the merged download
 *   (anything else plays as sideways foot slide);
 * - an API v2 character still has its metallic-roughness and normal maps;
 * - no edge of the skin stretches past MAX_STRETCH in any clip, sampled at twice
 *   the repair's own rate so it can't pass by landing between samples, and no
 *   part comes away from everything it touches;
 * - clip durations, flagging the short run loop (~0.77s — strobe QA note).
 *
 * Run: npx tsx scripts/pregen/check-gallery.mts
 * Exits non-zero if anything above fails.
 */

import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  LOCOMOTION_CLIPS,
  MAX_TRAVEL_YAW_DEGREES,
  offAxisClips,
  travelYawDegrees,
} from "../../lib/glb/gait";
import { frameMismatch } from "../../lib/glb/merge";
import { readClip, readRig, readSkin } from "../../lib/glb/skin";
import { ANIMATION_CLIPS } from "../../lib/meshy/types";
import { measureSkin } from "../../lib/skin/measure";
import { SAMPLE_RATE, samplePoses, type SkinClip } from "../../lib/skin/poses";
import { assertValidManifest } from "./manifest";
import { createGalleryIO } from "./optimize";
import { MAX_LOOSE, MAX_STRETCH, MAX_STRETCHED_EDGES } from "./repair-rig";

/** Another gallery (say, a fresh one waiting for review) can be passed as the argument. */
const GALLERY_DIR = resolve(process.argv[2] ?? join("public", "gallery"));

/** Manifest paths are URL paths (/gallery/...); map them onto GALLERY_DIR. */
function diskPath(urlPath: string): string {
  return join(GALLERY_DIR, ...urlPath.split("/").filter(Boolean).slice(1));
}

const manifest: unknown = JSON.parse(readFileSync(join(GALLERY_DIR, "manifest.json"), "utf8"));
assertValidManifest(manifest);

const io = await createGalleryIO();
let failures = 0;

for (const entry of manifest) {
  const rig = await io.read(diskPath(entry.glbPath));
  const rigNodes = new Set(rig.getRoot().listNodes().map((node) => node.getName()));
  const textures = rig.getRoot().listTextures();
  const triangles = rig
    .getRoot()
    .listMeshes()
    .flatMap((mesh) => mesh.listPrimitives())
    .reduce((sum, prim) => sum + (prim.getIndices()?.getCount() ?? 0) / 3, 0);

  const clipReports: string[] = [];
  const tracks: SkinClip[] = [];
  for (const clip of ANIMATION_CLIPS) {
    const doc = await io.read(diskPath(entry.clipPaths[clip]));
    const animations = doc.getRoot().listAnimations();
    if (animations.length !== 1) {
      clipReports.push(`${clip}: EXPECTED 1 ANIMATION, GOT ${String(animations.length)}`);
      failures += 1;
      continue;
    }
    const anim = animations[0];
    tracks.push(readClip(rig, anim, clip));
    const targets = new Set(
      anim.listChannels().map((channel) => channel.getTargetNode()?.getName() ?? "?"),
    );
    const missing = [...targets].filter((target) => !rigNodes.has(target));
    let duration = 0;
    for (const sampler of anim.listSamplers()) {
      const input = sampler.getInput();
      if (input) duration = Math.max(duration, input.getMax([0])[0] ?? 0);
    }
    if (missing.length > 0) failures += 1;
    const mismatch = frameMismatch(rig, doc);
    if (mismatch !== null) failures += 1;

    let travel = "";
    if ((LOCOMOTION_CLIPS as readonly string[]).includes(clip)) {
      const yaw = travelYawDegrees(doc, anim);
      const offAxis = Math.abs(yaw) > MAX_TRAVEL_YAW_DEGREES;
      if (offAxis) failures += 1;
      travel = ` travel=${yaw.toFixed(1)}°${offAxis ? " OFF +Z" : ""}`;
    }
    clipReports.push(
      `${clip} ${duration.toFixed(2)}s targets=${String(targets.size)}${travel}` +
        (missing.length > 0 ? ` MISSING=${missing.slice(0, 5).join(",")}` : "") +
        (mismatch !== null ? ` ${mismatch.toUpperCase()}` : ""),
    );
  }

  console.log(
    `${entry.slug}: rig nodes=${String(rigNodes.size)} tris=${String(Math.round(triangles))} ` +
      `textures=${String(textures.length)} | ${clipReports.join(" | ")}`,
  );
  const sampled = samplePoses(readSkin(rig), readRig(rig), tracks, SAMPLE_RATE * 2);
  const stretch = measureSkin(sampled.mesh, readRig(rig).bones.length, sampled.poses);
  const stretched = stretch.worst > MAX_STRETCH || stretch.edges > MAX_STRETCHED_EDGES;
  if (stretched) failures += 1;
  const loose = stretch.loosest > MAX_LOOSE;
  if (loose) failures += 1;
  console.log(`${entry.slug}: loosest part strays ${(stretch.loosest * 100).toFixed(0)}% of its size${loose ? " TOO FAR" : ""}`);
  console.log(
    `${entry.slug}: ${String(stretch.edges)} stretched edges, worst ${(stretch.worst * 100).toFixed(1)} cm` +
      (stretch.worst > 0 ? ` in ${sampled.clip[stretch.worstPose]}` : "") +
      (stretched ? " TOO MUCH: run npm run pregen:skin" : ""),
  );
  if (textures.length === 0) {
    console.log(`${entry.slug}: WARNING — rig has no textures (optimization stripped them?)`);
    failures += 1;
  }

  // Texture is a paid stage that makes PBR maps. Meshy's animate GLB has been
  // seen without them, and the character still looks plausible, just flat.
  if ("texture" in entry.stageCredits) {
    const flat = rig
      .getRoot()
      .listMaterials()
      .filter((m) => m.getMetallicRoughnessTexture() === null || m.getNormalTexture() === null);
    if (flat.length > 0) {
      console.log(`${entry.slug}: metallic-roughness or normal map MISSING`);
      failures += 1;
    }
  }

  // US-10: the game-ready single-file GLB, gated on the spec's contract.
  if (!entry.gameReadyPath || entry.gameReadySizeBytes === undefined) {
    console.log(`${entry.slug}: game-ready MISSING — run npm run pregen:gameready`);
    failures += 1;
  } else {
    const gameReadyProblems: string[] = [];
    let merged;
    try {
      merged = await io.read(diskPath(entry.gameReadyPath));
    } catch (err) {
      console.log(`${entry.slug}: game-ready FAIL — failed to decode: ${String(err)}`);
      failures += 1;
      continue;
    }
    const root = merged.getRoot();

    const required = root.listExtensionsRequired().map((e) => e.extensionName);
    if (required.length > 0) gameReadyProblems.push(`requires extensions: ${required.join(", ")}`);

    const names = root.listAnimations().map((a) => a.getName()).sort();
    const expected = [...ANIMATION_CLIPS].sort();
    if (JSON.stringify(names) !== JSON.stringify(expected)) {
      gameReadyProblems.push(`clips [${names.join(", ")}] != [${expected.join(", ")}]`);
    }
    if (root.listMeshes().length !== 1) gameReadyProblems.push(`${String(root.listMeshes().length)} meshes`);
    if (root.listSkins().length !== 1) gameReadyProblems.push(`${String(root.listSkins().length)} skins`);

    const badMime = root
      .listTextures()
      .map((t) => t.getMimeType())
      .filter((mime) => mime !== "image/png" && mime !== "image/jpeg");
    if (badMime.length > 0) gameReadyProblems.push(`non-core texture: ${badMime.join(", ")}`);

    gameReadyProblems.push(...offAxisClips(merged));

    const actualBytes = statSync(diskPath(entry.gameReadyPath)).size;
    if (actualBytes > 8.5 * 1024 * 1024) gameReadyProblems.push(`${String(actualBytes)} bytes > 8.5 MB`);
    if (actualBytes !== entry.gameReadySizeBytes) {
      gameReadyProblems.push(`manifest says ${String(entry.gameReadySizeBytes)} bytes, file is ${String(actualBytes)}`);
    }

    if (gameReadyProblems.length > 0) {
      console.log(`${entry.slug}: game-ready FAIL — ${gameReadyProblems.join("; ")}`);
      failures += gameReadyProblems.length;
    } else {
      console.log(`${entry.slug}: game-ready ok (${String(names.length)} clips, walk and run travel along +Z)`);
    }
  }
}

if (failures > 0) {
  console.error(`\n${String(failures)} QA failure(s)`);
  process.exit(1);
}
console.log(`\nall ${String(manifest.length)} characters pass binding QA`);
