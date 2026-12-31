/**
 * Gallery pregen CLI — `npm run pregen`.
 *
 * Modes:
 *
 *   npm run pregen -- --offline --out <dir>   Rebuild the retired v1 knight from spike-output/
 *                                 (no network, no credits). Seeds the knight.
 *   npm run pregen                LIVE generation of every prompt not already
 *                                 in the manifest. Needs MESHY_API_KEY in the
 *                                 environment (local only — never deployed,
 *                                 ARCHITECTURE.md §4 Secrets). 41
 *                                 credits per character.
 *   ... -- --only knight,astronaut  Just these characters.
 *   ... -- --out <dir>              Write somewhere other than public/gallery,
 *                                 to look at new characters before they
 *                                 replace the committed ones.
 *
 * Crashed live runs resume for free: every pipeline snapshot is persisted to
 * .pregen/runs/<slug>.json (versioned via lib/meshy/storage), so a restart
 * keeps polling the same paid task ids instead of re-creating them.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { createMeshyClient, MESH_AI_MODEL, MESH_TOPOLOGY } from "../../lib/meshy/client";
import { loadRun, saveRun, type StorageAdapter } from "../../lib/meshy/storage";
import { createDirectTransport } from "../../lib/meshy/transport";
import { TOTAL_CREDITS, type PipelineRun } from "../../lib/meshy/types";
import {
  readManifest,
  receiptsFromRun,
  upsertEntry,
  writeCharacterFiles,
  writeManifest,
  type GalleryEntry,
} from "./manifest";
import { seedKnightFromSpike } from "./offline";
import { createGalleryIO, formatBytes, optimizeCharacter } from "./optimize";
import { GALLERY_PROMPTS, inPromptOrder, type GalleryPrompt } from "./prompts";
import { generateCharacter, type RunnerDeps } from "./runner";

const SPIKE_DIR = join(process.cwd(), "spike-output");
const GALLERY_DIR = resolve(option("--out") ?? join("public", "gallery"));
/**
 * Local scratch — gitignored. Task ids live here between crashed runs, filed by
 * mesh model so a changed model never resumes a mesh the old one made.
 */
const STATE_DIR = join(process.cwd(), ".pregen", "runs", `${MESH_AI_MODEL}-${MESH_TOPOLOGY}`);

/** Characters generated at once. Each has one task in flight, well inside Meshy's queue limits. */
const CONCURRENCY = 4;

/** `--name value`. Anything malformed stops here: the fallbacks spend credits or write to public/. */
function option(name: string): string | null {
  const index = process.argv.findIndex((arg) => arg === name || arg.startsWith(`${name}=`));
  if (index === -1) return null;
  const value = process.argv[index + 1];
  if (process.argv[index] !== name || !value || value.startsWith("--")) {
    throw new Error(`usage: ${name} <value>`);
  }
  return value;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const offline = args.includes("--offline");

  if (offline) {
    if (option("--out") === null) {
      throw new Error("offline mode rebuilds the retired v1 knight: say where with --out <dir>");
    }
    console.log("offline mode: rebuilding gallery from spike-output/ (no network, no credits)");
    const entry = await seedKnightFromSpike({
      spikeDir: SPIKE_DIR,
      galleryDir: GALLERY_DIR,
      log: (line) => { console.log(line); },
    });
    console.log(`done — ${entry.glbPath} + 5 clips + manifest.json`);
    return;
  }

  const apiKey = process.env.MESHY_API_KEY ?? "";
  if (apiKey === "") {
    console.error(
      `MESHY_API_KEY is not set. Export it for a live run (${String(TOTAL_CREDITS)} credits/character),\n` +
        "or use `npm run pregen -- --offline --out <dir>`, which costs nothing.",
    );
    process.exitCode = 1;
    return;
  }

  const client = createMeshyClient(createDirectTransport({ apiKey }));
  const io = await createGalleryIO();
  const deps: RunnerDeps = {
    client,
    clock: { now: () => Date.now() },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    fetchGlb: async (url) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`GLB download failed: HTTP ${String(response.status)}`);
      return new Uint8Array(await response.arrayBuffer());
    },
    loadRun: (slug) => loadRun(fileStorage(slug)),
    saveRun: (slug, run: PipelineRun) => { saveRun(fileStorage(slug), run); },
    log: (line) => { console.log(`[${new Date().toISOString()}] ${line}`); },
  };

  const balance = await client.getBalance().catch(() => null);
  console.log(`balance before: ${balance ?? "unknown"}`);

  let manifest = readManifest(GALLERY_DIR);
  const done = new Set(manifest.map((entry) => entry.slug));
  const only = option("--only")?.split(",");
  const unknown = only?.filter((slug) => !GALLERY_PROMPTS.some((prompt) => prompt.slug === slug));
  if (unknown?.length) throw new Error(`--only: no such character: ${unknown.join(", ")}`);
  const queue = GALLERY_PROMPTS.filter(
    (prompt) => !done.has(prompt.slug) && (only === undefined || only.includes(prompt.slug)),
  );
  console.log(`${String(queue.length)} of ${String(GALLERY_PROMPTS.length)} prompts to generate (${String(done.size)} already in manifest)`);

  const dropped: string[] = [];
  const generate = async (spec: GalleryPrompt): Promise<void> => {
    console.log(`\n=== ${spec.slug}: "${spec.prompt}"`);
    // Spike failure pattern (TASK-06b req 4): failed tasks auto-refund and the
    // snapshot keeps paid task ids, so attempt 2 resumes instead of re-spending.
    // After 2 failed attempts the character is dropped and logged, not fought —
    // and the rest of the queue still runs.
    const raw = await attemptCharacter(spec, deps);
    if (raw === null) {
      dropped.push(spec.slug);
      return;
    }

    const optimized = await optimizeCharacter(io, raw.character);
    for (const [name, { bytesIn, bytesOut }] of Object.entries(optimized.stats)) {
      console.log(`  ${name.padEnd(6)} ${formatBytes(bytesIn).padStart(9)} → ${formatBytes(bytesOut)}`);
    }
    if (raw.run.discardedCredits) {
      console.log(`  plus ${String(raw.run.discardedCredits)} credits on a mesh that couldn't be rigged (not in the receipt)`);
    }

    const paths = writeCharacterFiles(GALLERY_DIR, spec.slug, optimized);
    const entry: GalleryEntry = {
      slug: spec.slug,
      prompt: spec.prompt,
      glbPath: paths.glbPath,
      clipPaths: paths.clipPaths,
      ...receiptsFromRun(raw.run),
      polyCount: optimized.polyCount,
    };
    manifest = inPromptOrder(upsertEntry(manifest, entry));
    writeManifest(GALLERY_DIR, manifest);
    console.log(`  manifest: upserted "${spec.slug}" (${String(entry.creditTotal)} credits, ${String(entry.generationSeconds)}s)`);

    // The entry is safely in the gallery — drop the scratch state so a future
    // run doesn't resume a finished pipeline.
    rmSync(stateFile(spec.slug), { force: true });
  };
  const waiting = [...queue];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let spec = waiting.shift(); spec; spec = waiting.shift()) await generate(spec);
    }),
  );

  const balanceAfter = await client.getBalance().catch(() => null);
  console.log(`\nbalance after: ${balanceAfter ?? "unknown"}`);
  console.log(`gallery: ${String(manifest.length)} entries in ${GALLERY_DIR}`);
  if (dropped.length > 0) {
    console.log(`dropped after 2 failed attempts: ${dropped.join(", ")}`);
    process.exitCode = 1;
  }
}

/** Run one character with a single resume-retry; null = dropped after 2 failed attempts. */
async function attemptCharacter(
  spec: GalleryPrompt,
  deps: RunnerDeps,
): Promise<Awaited<ReturnType<typeof generateCharacter>> | null> {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      return await generateCharacter(spec, deps);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[${spec.slug}] attempt ${String(attempt)}/2 failed: ${message}`);
      if (attempt === 2) console.error(`[${spec.slug}] dropped (Meshy refunds failed tasks; finished ones stay paid for)`);
    }
  }
  return null;
}

function stateFile(slug: string): string {
  return join(STATE_DIR, `${slug}.json`);
}

/**
 * lib/meshy/storage is written against Web Storage; a five-line file adapter
 * makes its versioned envelope work for Node scratch files too.
 */
function fileStorage(slug: string): StorageAdapter {
  mkdirSync(STATE_DIR, { recursive: true });
  const path = stateFile(slug);
  return {
    getItem: () => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    setItem: (_key, value) => { writeFileSync(path, value); },
    removeItem: () => { rmSync(path, { force: true }); },
  };
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
