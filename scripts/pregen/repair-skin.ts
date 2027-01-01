/**
 * Repair the skin of every gallery character, from the files already in
 * public/gallery/ and for zero credits. `npm run pregen` does this to new
 * characters by itself; run this after changing lib/skin/.
 *
 * Run: npm run pregen:skin, then npm run pregen:gameready
 */
import { readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { ANIMATION_CLIPS, type AnimationClip } from "../../lib/meshy/types";
import { GALLERY_URL_PREFIX, hashedGlbName, readManifest, writeManifest } from "./manifest";
import { createGalleryIO } from "./optimize";
import { repairRigGlb, repairSummary } from "./repair-rig";

async function main(): Promise<void> {
  const galleryDir = resolve(process.argv[2] ?? join("public", "gallery"));
  const disk = (urlPath: string) => join(galleryDir, ...urlPath.split("/").filter(Boolean).slice(1));
  const io = await createGalleryIO();
  const manifest = readManifest(galleryDir);
  for (const entry of manifest) {
    const clips = Object.fromEntries(
      ANIMATION_CLIPS.map((clip) => [clip, readFileSync(disk(entry.clipPaths[clip]))]),
    ) as unknown as Record<AnimationClip, Uint8Array>;
    const repaired = await repairRigGlb(io, readFileSync(disk(entry.glbPath)), clips);
    const dir = join(galleryDir, entry.slug);
    const name = hashedGlbName("rig", repaired.glb);
    writeFileSync(join(dir, name), repaired.glb);
    entry.glbPath = `${GALLERY_URL_PREFIX}/${entry.slug}/${name}`;
    // Old files go last, so a run that stops halfway leaves a working gallery.
    writeManifest(galleryDir, manifest);
    for (const file of readdirSync(dir)) {
      if (file.startsWith("rig.") && file !== name) unlinkSync(join(dir, file));
    }
    console.log(`${entry.slug}: ${repairSummary(repaired)}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
