/**
 * GLB optimizer — the programmatic @gltf-transform NodeIO pass that turns raw
 * Meshy downloads (megabytes each) into gallery assets that fit the <5s
 * first-frame budget (docs/ARCHITECTURE.md §1, §5).
 *
 * Two asset kinds, two treatments:
 *
 * - RIG GLB (rendered by the scene): dedup → prune → texture resize to
 *   2048px WebP → meshopt. Triangle count untouched.
 * - ANIMATE GLB (one per character, five clips): the app reads only its
 *   animations — it never renders it — yet it carries the full mesh and
 *   textures too. Split it into one file per clip, so the first frame waits
 *   for idle alone, and strip geometry, materials, and textures; keep the
 *   named node hierarchy the animation tracks target. ~35 KB per clip.
 *
 * Codec decision (ARCHITECTURE §5): the budget is the gate, not any specific
 * codec. meshopt + PNG resize already lands a full character (~2.6 MB, first
 * frame = rig + idle ≈ 2.5 MB) far under the raw 8.5 MB single-file budget,
 * so KTX2 — whose programmatic path needs the external `toktx` binary — is
 * NOT used. Revisit only if gallery characters outgrow the budget.
 * Decoders required by the output (both built into drei's `useGLTF`):
 * EXT_meshopt_compression + KHR_mesh_quantization.
 */

import { Logger, NodeIO, type Document } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, meshopt, prune, textureCompress } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import sharp from "sharp";

import { disposeAnimation } from "../../lib/glb/merge";
import { ANIMATION_CLIPS, type AnimationClip } from "../../lib/meshy/types";
import { repairRigGlb } from "./repair-rig";

/**
 * Max texture edge for gallery rigs; API v1 rigs carry 4096×4096 PNGs, v2 rigs what we ask for (2k).
 * 2048 is affordable because sharp encodes WebP — lossless PNG at 2048 was 8.1 MB, double the
 * 4 MB gallery budget the integration test enforces.
 */
export const GALLERY_TEXTURE_SIZE = 2048;

/** Quiet logger — the pregen script reports sizes itself. */
const SILENT = new Logger(Logger.Verbosity.ERROR);

/**
 * One NodeIO for reads and writes. The encoder produces
 * EXT_meshopt_compression; the decoder lets us (and the tests) re-read our
 * own output to verify it.
 */
export async function createGalleryIO(): Promise<NodeIO> {
  await MeshoptEncoder.ready;
  await MeshoptDecoder.ready;
  return new NodeIO()
    .setLogger(SILENT)
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ "meshopt.encoder": MeshoptEncoder, "meshopt.decoder": MeshoptDecoder });
}

/** Triangle count across every mesh primitive (indexed or not). */
export function countTriangles(document: Document): number {
  let triangles = 0;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const vertexCount =
        primitive.getIndices()?.getCount() ?? primitive.getAttribute("POSITION")?.getCount() ?? 0;
      triangles += Math.floor(vertexCount / 3);
    }
  }
  return triangles;
}

export interface OptimizedRig {
  glb: Uint8Array;
  /** Triangles in the optimized mesh — the manifest's polyCount receipt. */
  polyCount: number;
}

/**
 * Optimize the rigged character mesh. Keeps geometry, skin, and material;
 * drops the placeholder rest animation Meshy embeds in rig GLBs (clips ship
 * separately) and downscales the texture.
 */
export async function optimizeRigGlb(
  io: NodeIO,
  glb: Uint8Array,
  textureSize: number = GALLERY_TEXTURE_SIZE,
): Promise<OptimizedRig> {
  const document = await io.readBinary(glb);
  document.setLogger(SILENT);

  // The scene animates via the five clip GLBs; the rig's embedded rest clip
  // is dead weight.
  for (const animation of document.getRoot().listAnimations()) disposeAnimation(animation);

  await document.transform(
    dedup(),
    prune(),
    // sharp → WebP: the lossy step that lets 2048² fit the 4 MB budget.
    // Resize only shrinks — smaller textures pass through.
    textureCompress({ encoder: sharp, targetFormat: "webp", resize: [textureSize, textureSize] }),
    // Quantize + reorder + EXT_meshopt_compression on every buffer view.
    meshopt({ encoder: MeshoptEncoder }),
  );

  return { glb: await io.writeBinary(document), polyCount: countTriangles(document) };
}

/**
 * Reduce an animation GLB to one clip: drop the other clips, meshes, skins,
 * materials, and textures, keep the named nodes the animation's tracks target
 * (three.js binds tracks to the RIG's scene graph by node name at play time).
 */
export async function optimizeClipGlb(io: NodeIO, glb: Uint8Array, index = 0): Promise<Uint8Array> {
  const document = await io.readBinary(glb);
  document.setLogger(SILENT);
  const root = document.getRoot();

  if (root.listAnimations().length <= index) {
    throw new Error(`clip GLB has no animation at index ${String(index)} — refusing to strip it to nothing`);
  }
  for (const [i, animation] of root.listAnimations().entries()) {
    if (i !== index) disposeAnimation(animation);
  }
  for (const node of root.listNodes()) {
    node.setMesh(null);
    node.setSkin(null);
  }
  for (const skin of root.listSkins()) skin.dispose();
  for (const mesh of root.listMeshes()) mesh.dispose();

  await document.transform(
    // keepLeaves: animation tracks target leaf joints; never garbage-collect them.
    prune({ keepLeaves: true }),
    meshopt({ encoder: MeshoptEncoder }),
  );
  return io.writeBinary(document);
}

/**
 * Split Meshy's one animate GLB into five animation-only GLBs. Clips are taken
 * by position: Meshy promises `action_ids` order, while clip names are library
 * keys that say nothing about our slots. Any other count means the mapping
 * would be a guess, so it throws.
 */
export async function splitClips(
  io: NodeIO,
  glb: Uint8Array,
): Promise<Record<AnimationClip, Uint8Array>> {
  const count = (await io.readBinary(glb)).getRoot().listAnimations().length;
  if (count !== ANIMATION_CLIPS.length) {
    throw new Error(
      `animate GLB holds ${String(count)} clips, expected ${String(ANIMATION_CLIPS.length)} (${ANIMATION_CLIPS.join(", ")})`,
    );
  }
  const clips = {} as Record<AnimationClip, Uint8Array>;
  for (const [index, clip] of ANIMATION_CLIPS.entries()) {
    clips[clip] = await optimizeClipGlb(io, glb, index);
  }
  return clips;
}

/** Raw downloads: v2's one animate GLB, or the v1 spike's rig plus one GLB per clip. */
export type RawGlbs = Uint8Array | { rig: Uint8Array; clips: Record<AnimationClip, Uint8Array> };

export interface OptimizedCharacter {
  rig: Uint8Array;
  clips: Record<AnimationClip, Uint8Array>;
  polyCount: number;
  /** Before/after bytes, for honest logging. `clips` totals all five. */
  stats: Record<"rig" | "clips", { bytesIn: number; bytesOut: number }>;
}

/** Run the full per-character pass: one rig + five clips, with the rig's skin repaired against them. */
export async function optimizeCharacter(io: NodeIO, raw: RawGlbs): Promise<OptimizedCharacter> {
  const rawRig = raw instanceof Uint8Array ? raw : raw.rig;
  const { glb: optimized, polyCount } = await optimizeRigGlb(io, rawRig);

  let clips: Record<AnimationClip, Uint8Array>;
  if (raw instanceof Uint8Array) {
    clips = await splitClips(io, raw);
  } else {
    clips = {} as Record<AnimationClip, Uint8Array>;
    for (const clip of ANIMATION_CLIPS) clips[clip] = await optimizeClipGlb(io, raw.clips[clip]);
  }

  const { glb: rig } = await repairRigGlb(io, optimized, clips);
  const rawClips = raw instanceof Uint8Array ? [raw] : Object.values(raw.clips);
  return {
    rig,
    clips,
    polyCount,
    stats: {
      rig: { bytesIn: rawRig.byteLength, bytesOut: rig.byteLength },
      clips: { bytesIn: totalBytes(rawClips), bytesOut: totalBytes(Object.values(clips)) },
    },
  };
}

function totalBytes(files: Uint8Array[]): number {
  return files.reduce((sum, file) => sum + file.byteLength, 0);
}

export function formatBytes(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(2)} MB`
    : `${(bytes / 1024).toFixed(1)} KB`;
}
