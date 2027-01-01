/**
 * Derive one game-ready GLB per gallery character (US-10) from the assets
 * ALREADY in public/gallery/ — zero Meshy credits:
 *
 *   optimized rig  → meshopt decodes on read; dequantize() drops
 *                    KHR_mesh_quantization; WebP re-encodes to PNG/JPEG
 *   stripped clips → still carry their full animations; merge core grafts
 *                    them onto the rig skeleton by bone name. Their rotation
 *                    keys stay normalized shorts, which core glTF allows
 *
 * Output contract (enforced by check-gallery.mts): extensionsRequired
 * empty, PNG/JPEG textures only, five named clips, walk and run travel along
 * +Z, ≤ 8.5 MB.
 *
 * Run: npm run pregen:gameready   (rerun after any gallery regeneration)
 */
import { readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Document } from "@gltf-transform/core";
import { dequantize, textureCompress } from "@gltf-transform/functions";
import sharp from "sharp";

import { offAxisClips } from "../../lib/glb/gait";
import { mergeCharacter, normalizeMaterials } from "../../lib/glb/merge";
import { skinnedPrimitive } from "../../lib/glb/skin";
import { ANIMATION_CLIPS, type AnimationClip } from "../../lib/meshy/types";
import { ORIGINAL_JOINTS, ORIGINAL_WEIGHTS } from "../../lib/skin/original";
import { GALLERY_URL_PREFIX, hashedGlbName, readManifest, writeManifest } from "./manifest";
import { createGalleryIO, formatBytes } from "./optimize";

/** Another gallery (say, a fresh one waiting for review) can be passed as the argument. */
const GALLERY_DIR = resolve(process.argv[2] ?? join("public", "gallery"));
export const GAME_READY_MAX_BYTES = 8.5 * 1024 * 1024;

function diskPath(urlPath: string): string {
  return join(GALLERY_DIR, ...urlPath.split("/").filter(Boolean).slice(1));
}

/** The download carries one skin, the repaired one. Meshy's own is only for the app to compare. */
function dropOriginalSkin(rig: Document): void {
  const { node, primitive } = skinnedPrimitive(rig);
  primitive.setAttribute(ORIGINAL_JOINTS, null).setAttribute(ORIGINAL_WEIGHTS, null);
  node.getMesh()!.setExtras({});
}

// Wrapped in main() rather than top-level await: package.json has no
// "type": "module", so tsx compiles a plain .ts entry point as CJS, where
// top-level await is unsupported by esbuild's transform (matches index.ts's
// existing convention in this directory).
async function main(): Promise<void> {
  const io = await createGalleryIO();
  const manifest = readManifest(GALLERY_DIR);
  if (manifest.length === 0) {
    throw new Error("empty gallery manifest — run npm run pregen first");
  }

  for (const entry of manifest) {
    const rig = await io.read(diskPath(entry.glbPath));
    // meshopt decoded on read; quantization is stored data — undo it or the
    // output requires KHR_mesh_quantization and stock loaders reject it.
    await rig.transform(dequantize());
    dropOriginalSkin(rig);

    const clips = {} as Record<AnimationClip, Document>;
    for (const clip of ANIMATION_CLIPS) {
      clips[clip] = await io.read(diskPath(entry.clipPaths[clip]));
    }

    const merged = await mergeCharacter(rig, clips);
    normalizeMaterials(merged);

    // Core-glTF textures only. baseColor goes JPEG when every material is
    // opaque (spec size finding: PNG-2048 alone ran ~8 MB); anything else PNG.
    const opaque = merged
      .getRoot()
      .listMaterials()
      .every((material) => material.getAlphaMode() === "OPAQUE");
    await merged.transform(
      textureCompress({
        encoder: sharp,
        targetFormat: opaque ? "jpeg" : "png",
        quality: 90,
        slots: /baseColor/,
      }),
      // Normal and metallic-roughness maps have to stay lossless, and as 2048
      // PNGs the pair alone can break the size gate. 1024 holds up in-game.
      textureCompress({
        encoder: sharp,
        targetFormat: "png",
        resize: [1024, 1024],
        slots: /^(?!baseColor)/,
      }),
    );

    // Codec extensions are gone from the data; drop any lingering declarations.
    for (const extension of merged.getRoot().listExtensionsUsed()) {
      if (
        ["EXT_meshopt_compression", "KHR_mesh_quantization", "EXT_texture_webp"].includes(
          extension.extensionName,
        )
      ) {
        extension.dispose();
      }
    }

    const bytes = await io.writeBinary(merged);
    if (bytes.byteLength > GAME_READY_MAX_BYTES) {
      throw new Error(
        `${entry.slug}: game-ready GLB is ${formatBytes(bytes.byteLength)} — over the 8.5 MB gate`,
      );
    }
    const offAxis = offAxisClips(merged);
    if (offAxis.length > 0) throw new Error(`${entry.slug}: ${offAxis.join("; ")}`);

    const characterDir = join(GALLERY_DIR, entry.slug);
    for (const stale of readdirSync(characterDir).filter((name) => name.startsWith("character."))) {
      unlinkSync(join(characterDir, stale));
    }
    const filename = hashedGlbName("character", bytes);
    writeFileSync(join(characterDir, filename), bytes);
    entry.gameReadyPath = `${GALLERY_URL_PREFIX}/${entry.slug}/${filename}`;
    entry.gameReadySizeBytes = bytes.byteLength;
    console.log(`${entry.slug}: ${formatBytes(bytes.byteLength)} → ${filename}`);
  }

  writeManifest(GALLERY_DIR, manifest);
  console.log(`manifest updated — ${String(manifest.length)} game-ready GLBs`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
