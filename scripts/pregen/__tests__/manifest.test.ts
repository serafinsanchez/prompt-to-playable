import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createEmptyRun } from "../../../lib/meshy/pipeline";
import { ANIMATION_CLIPS, PIPELINE_STAGES, STAGE_CREDITS, TOTAL_CREDITS } from "../../../lib/meshy/types";
import { offAxisClips } from "../../../lib/glb/gait";
import {
  galleryEntryErrors,
  hashedGlbName,
  manifestErrors,
  readManifest,
  receiptsFromRun,
  upsertEntry,
  writeCharacterFiles,
  writeManifest,
  type GalleryEntry,
} from "../manifest";
import { KNIGHT_RECEIPTS } from "../offline";
import { createGalleryIO } from "../optimize";

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pregen-manifest-"));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function validEntry(overrides: Partial<GalleryEntry> = {}): GalleryEntry {
  return {
    slug: "knight",
    prompt: "a knight",
    glbPath: "/gallery/knight/rig.12345678.glb",
    clipPaths: Object.fromEntries(
      ANIMATION_CLIPS.map((clip) => [clip, `/gallery/knight/${clip}.12345678.glb`]),
    ) as GalleryEntry["clipPaths"],
    creditTotal: TOTAL_CREDITS,
    generationSeconds: 431,
    stageCredits: { ...STAGE_CREDITS },
    polyCount: 29015,
    ...overrides,
  };
}

describe("galleryEntryErrors", () => {
  it("accepts a fully-populated entry", () => {
    expect(galleryEntryErrors(validEntry())).toEqual([]);
  });

  it("rejects missing or empty core fields", () => {
    expect(galleryEntryErrors({ ...validEntry(), slug: "" })).not.toEqual([]);
    expect(galleryEntryErrors({ ...validEntry(), polyCount: -1 })).not.toEqual([]);
    expect(galleryEntryErrors(null)).toEqual(["entry is not an object"]);
  });

  it("requires every clip and every stage, and no extras", () => {
    const missingClip = validEntry();
    delete (missingClip.clipPaths as Record<string, string>).emote;
    expect(galleryEntryErrors(missingClip).join()).toContain('clipPaths is missing "emote"');

    const extraStage = validEntry();
    (extraStage.stageCredits as Record<string, number>).bonus = 1;
    expect(galleryEntryErrors(extraStage).join()).toContain('unknown key "bonus"');
  });

  it("accepts a v1 receipt whole, but never a mix of the two stage lists", () => {
    expect(galleryEntryErrors(validEntry({ ...KNIGHT_RECEIPTS }))).toEqual([]);

    const mixed = validEntry({ stageCredits: { ...KNIGHT_RECEIPTS.stageCredits, mesh: 5 }, creditTotal: 60 });
    expect(galleryEntryErrors(mixed).join()).toContain('unknown key "mesh"');

    const partial = validEntry({ ...KNIGHT_RECEIPTS, stageCredits: { preview: 20 } });
    expect(galleryEntryErrors(partial).join()).toContain('stageCredits is missing "refine"');
  });

  it("enforces the receipt invariant: creditTotal equals the stage sum", () => {
    expect(galleryEntryErrors(validEntry({ creditTotal: 35 })).join()).toContain(
      "creditTotal 35 != sum of stageCredits 41",
    );
  });
});

describe("manifestErrors", () => {
  it("accepts an array of valid entries and rejects duplicate slugs", () => {
    expect(manifestErrors([validEntry()])).toEqual([]);
    expect(manifestErrors([validEntry(), validEntry()])).toContain("duplicate slugs in manifest");
    expect(manifestErrors({})).toEqual(["manifest is not an array"]);
  });
});

describe("receiptsFromRun", () => {
  it("sums real stage credits and stage times", () => {
    const run = createEmptyRun("a knight");
    run.status = "succeeded";
    for (const [i, stage] of PIPELINE_STAGES.entries()) {
      Object.assign(run.stages[stage], {
        status: "succeeded",
        creditCost: STAGE_CREDITS[stage],
        startedAt: i * 20_000,
        completedAt: i * 20_000 + 10_000, // the gaps between stages don't count
      });
    }

    expect(receiptsFromRun(run)).toEqual({
      creditTotal: 41,
      generationSeconds: 50,
      stageCredits: { mesh: 10, check: 1, texture: 10, rig: 5, animate: 15 },
    });
  });

  it("prices the character that shipped, not a mesh discarded on the way", () => {
    const run = createEmptyRun("a knight");
    for (const stage of PIPELINE_STAGES) {
      Object.assign(run.stages[stage], { creditCost: STAGE_CREDITS[stage], startedAt: 0, completedAt: 1000 });
    }
    run.discardedCredits = 11;
    expect(receiptsFromRun(run).creditTotal).toBe(41);
  });

  it("refuses an incomplete run rather than fabricating receipts", () => {
    const run = createEmptyRun("a knight");
    expect(() => receiptsFromRun(run)).toThrow(/no consumed_credits/);
  });
});

describe("manifest files on disk", () => {
  it("round-trips write → read and upserts by slug", () => {
    const dir = tempDir();
    expect(readManifest(dir)).toEqual([]); // missing file = empty gallery

    writeManifest(dir, [validEntry()]);
    const loaded = readManifest(dir);
    expect(loaded).toHaveLength(1);

    const updated = upsertEntry(loaded, validEntry({ polyCount: 30_000 }));
    expect(updated).toHaveLength(1);
    expect(updated[0].polyCount).toBe(30_000);

    const grown = upsertEntry(updated, validEntry({ slug: "goblin-scout" }));
    expect(grown).toHaveLength(2);
  });

  it("writes content-hashed character files and returns their URL paths", () => {
    const dir = tempDir();
    const rig = new Uint8Array([1, 2, 3]);
    const clips = Object.fromEntries(
      ANIMATION_CLIPS.map((clip, i) => [clip, new Uint8Array([i])]),
    ) as Record<(typeof ANIMATION_CLIPS)[number], Uint8Array>;

    const paths = writeCharacterFiles(dir, "knight", { rig, clips });
    expect(paths.glbPath).toBe(`/gallery/knight/${hashedGlbName("rig", rig)}`);
    expect(existsSync(join(dir, "knight", hashedGlbName("rig", rig)))).toBe(true);
    expect(existsSync(join(dir, "knight", hashedGlbName("idle", clips.idle)))).toBe(true);
    // Same bytes → same hash → idempotent re-run.
    expect(writeCharacterFiles(dir, "knight", { rig, clips })).toEqual(paths);
  });
});

describe("committed gallery", () => {
  const galleryDir = join(process.cwd(), "public", "gallery");

  it("public/gallery/manifest.json validates and carries the knight", () => {
    const manifest = readManifest(galleryDir); // throws if invalid
    const knight = manifest.find((entry) => entry.slug === "knight");
    expect(knight).toBeDefined();
    expect(knight?.creditTotal).toBe(41);

    // Every path in the manifest must exist on disk, and the rig must be
    // materially smaller than the ~8.5 MB raw download.
    for (const entry of manifest) {
      const files = [entry.glbPath, ...Object.values(entry.clipPaths)];
      for (const urlPath of files) {
        const filePath = join(process.cwd(), "public", urlPath.replace(/^\//, ""));
        expect(existsSync(filePath), `${urlPath} missing on disk`).toBe(true);
      }
      const rigBytes = readFileSync(
        join(process.cwd(), "public", entry.glbPath.replace(/^\//, "")),
      ).byteLength;
      expect(rigBytes).toBeLessThan(4 * 1024 * 1024);
    }
  });

  it("every download's walk and run travel the way the character faces", async () => {
    const io = await createGalleryIO();
    for (const entry of readManifest(galleryDir)) {
      const path = entry.gameReadyPath;
      if (path === undefined) throw new Error(`${entry.slug} has no game-ready file`);
      const document = await io.read(join(process.cwd(), "public", path));
      expect(offAxisClips(document), entry.slug).toEqual([]);
    }
  }, 30_000);
});
