/**
 * Spike runner: one biped character through the real pipeline
 * (mesh → check → texture → rig → animate), driven by the same lib/meshy
 * state machine the product uses. 41 credits.
 *
 * Usage:
 *   MESHY_API_KEY=msy_... npx tsx scripts/spike/run-pipeline.ts [--prompt "..."]
 *
 * Every GLB is downloaded into spike-output/ the moment its stage hits
 * SUCCEEDED (signed URLs die after 3 days — never trust them later).
 * Prints per-stage credits, timings, poly counts, and balance before/after.
 */

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { NodeIO } from "@gltf-transform/core";

import { createMeshyClient } from "../../lib/meshy/client";
import { createPipeline, POLL_INTERVAL_MS } from "../../lib/meshy/pipeline";
import { createDirectTransport } from "../../lib/meshy/transport";
import { PIPELINE_STAGES, type PipelineRun, type StageId } from "../../lib/meshy/types";
import { countTriangles, createGalleryIO, splitClips } from "../pregen/optimize";

const DEFAULT_PROMPT =
  "low-poly knight in full plate armor";
const OUTPUT_DIR = join(process.cwd(), "spike-output");
/** The /spike harness fetches rig + clip GLBs from here (gitignored). */
const HARNESS_DIR = join(process.cwd(), "public", "spike");

function parseArgs(argv: string[]): { prompt: string } {
  const promptIndex = argv.indexOf("--prompt");
  const prompt = promptIndex !== -1 ? argv[promptIndex + 1] : undefined;
  if (promptIndex !== -1 && !prompt) throw new Error("--prompt needs a value");
  return { prompt: prompt ?? DEFAULT_PROMPT };
}

function resolveKey(): string {
  const key = process.env.MESHY_API_KEY;
  if (!key) {
    console.error("MESHY_API_KEY is not set. Export it; a full run costs 41 credits.");
    process.exit(1);
  }
  return key;
}

async function download(url: string, stage: StageId): Promise<{ bytes: number; file: string }> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`download failed for ${stage}: HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  const file = join(OUTPUT_DIR, `${stage}.glb`);
  writeFileSync(file, buffer);
  return { bytes: buffer.byteLength, file };
}

/** /spike loads one file per clip, so give it the split the gallery ships. */
async function writeHarnessClips(io: NodeIO, animateFile: string): Promise<void> {
  const clips = await splitClips(io, new Uint8Array(readFileSync(animateFile)));
  for (const [clip, glb] of Object.entries(clips)) {
    writeFileSync(join(HARNESS_DIR, `animate-${clip}.glb`), glb);
  }
}

function formatMs(ms: number): string {
  return ms >= 60_000 ? `${(ms / 60_000).toFixed(1)}m` : `${(ms / 1000).toFixed(0)}s`;
}

async function main(): Promise<void> {
  const { prompt } = parseArgs(process.argv.slice(2));
  const apiKey = resolveKey();
  mkdirSync(OUTPUT_DIR, { recursive: true });
  mkdirSync(HARNESS_DIR, { recursive: true });

  const transport = createDirectTransport({ apiKey });
  const client = createMeshyClient(transport);
  const clock = { now: () => Date.now() };
  const io = await createGalleryIO();
  const pipeline = createPipeline({ client, clock });

  const balanceBefore = await client.getBalance().catch((error: unknown) => {
    console.warn(`balance check failed (${String(error)}) — continuing`);
    return null;
  });
  console.log(`prompt: ${prompt}`);
  console.log(`balance before: ${balanceBefore ?? "unknown"}`);

  const downloaded = new Set<StageId>();
  const downloads: Partial<Record<StageId, { bytes: number; file: string; triangles: number }>> = {};
  const reported = new Map<StageId, string>();
  let fatal: unknown = null;

  /** Log stage transitions and pull down every fresh GLB (URLs die in 3 days). */
  const harvest = async (run: PipelineRun): Promise<void> => {
    for (const stage of PIPELINE_STAGES) {
      const state = run.stages[stage];
      const line = `${state.status}${state.progress ? ` ${state.progress}%` : ""}`;
      if (reported.get(stage) !== line && state.status !== "pending") {
        reported.set(stage, line);
        console.log(`[${new Date().toISOString()}] ${stage}: ${line}`);
      }
      if (state.status === "succeeded" && state.modelUrl && !downloaded.has(stage)) {
        downloaded.add(stage); // mark first — never retry a paid download loop
        const { bytes, file } = await download(state.modelUrl, stage);
        const triangles = countTriangles(await io.read(file));
        downloads[stage] = { bytes, file, triangles };
        if (stage === "animate") {
          // The body comes from here too: the rig task's skeleton is turned 90
          // degrees from this one, so these clips would tip that body over.
          copyFileSync(file, join(HARNESS_DIR, "rig.glb"));
          await writeHarnessClips(io, file);
        }
        console.log(
          `  ↳ saved ${stage}.glb (${(bytes / 1024 / 1024).toFixed(2)} MB, ${triangles.toLocaleString()} tris)`,
        );
      }
    }
    // Task ids are the resume currency — persist them on every change.
    writeFileSync(join(OUTPUT_DIR, "run.json"), JSON.stringify(run, null, 2));
  };

  pipeline.start(prompt);

  let run: PipelineRun = pipeline.getRun();
  while (run.status === "running" && fatal === null) {
    try {
      run = await pipeline.tick();
    } catch (error) {
      // Non-429 API error. The machine preserves upstream results — harvest
      // them, then report and stop: a spike should show the first surprise.
      fatal = error;
      run = pipeline.getRun();
    }

    await harvest(run);
    if (run.waitingForQueue) console.log("  (Meshy queue full — waiting)");
    if (run.rateLimitBackoffMs) console.log(`  (rate-limited — backing off ${run.rateLimitBackoffMs}ms)`);

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS / 4));
  }

  const balanceAfter = await client.getBalance().catch(() => null);

  console.log("\n=== per-stage summary ===");
  for (const stage of PIPELINE_STAGES) {
    const state = run.stages[stage];
    const duration =
      state.startedAt !== null && state.completedAt !== null
        ? formatMs(state.completedAt - state.startedAt)
        : "—";
    const output = downloads[stage];
    console.log(
      [
        stage.padEnd(14),
        state.status.padEnd(10),
        `credits=${state.creditCost ?? "—"}`,
        `time=${duration}`,
        output ? `size=${(output.bytes / 1024 / 1024).toFixed(2)}MB tris=${output.triangles.toLocaleString()}` : "",
        state.error || state.haltReason ? `error=${state.error ?? state.haltReason ?? ""}` : "",
      ]
        .filter(Boolean)
        .join("  "),
    );
  }
  console.log(`\ncredits spent (task-reported): ${run.creditsSpent}`);
  console.log(`balance before: ${balanceBefore ?? "unknown"}  after: ${balanceAfter ?? "unknown"}`);
  if (balanceBefore !== null && balanceAfter !== null) {
    console.log(`balance delta: ${balanceBefore - balanceAfter}`);
  }

  if (fatal !== null) {
    console.error(`\nrun aborted: ${String(fatal)}`);
    process.exit(1);
  }
  if (run.status !== "succeeded") {
    console.error(`\nrun ${run.status} — see stage errors above`);
    process.exit(1);
  }
  console.log(`\nrun succeeded — GLBs in ${OUTPUT_DIR}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
