/**
 * Pipeline runner — drives ONE character through the shared five-stage state
 * machine (`lib/meshy/pipeline.ts`): mesh → check → texture → rig → animate.
 * The app's mesh gate stays off here: nobody is watching to answer it, so a
 * mesh that can't be rigged fails the run at `check`, 11 credits in. This is the teaching artifact for integrating Meshy from Node:
 * the exact code the browser app runs, driven on a plain interval with the
 * direct transport instead of the proxy.
 *
 * Two operational rules the Meshy API imposes, both handled here:
 *
 * - RESUMABILITY: every snapshot is persisted via `saveRun` after every tick.
 *   Task ids are the resume currency — a crashed run restarts from its stored
 *   `PipelineRun` and keeps polling the same tasks instead of re-spending
 *   credits (a full character costs 41).
 * - DOWNLOAD IMMEDIATELY: Meshy's signed asset URLs expire after 3 days. The
 *   moment the stage the gallery needs (animate) reports SUCCEEDED,
 *   its GLB is fetched — never stored as a URL.
 *
 * Everything with a side effect (clock, sleep, fetch, state file, logging) is
 * injected, so tests drive the whole runner against the fixture transport
 * with zero network and fake time.
 */

import {
  createPipeline,
  POLL_INTERVAL_MS,
  retryFailedStage,
  type Clock,
} from "../../lib/meshy/pipeline";
import type { MeshyClient } from "../../lib/meshy/client";
import { PIPELINE_STAGES, type PipelineRun, type StageId } from "../../lib/meshy/types";
import type { GalleryPrompt } from "./prompts";

/**
 * The stage whose GLB the gallery ships. The animate file holds the whole
 * character: mesh, textures, skeleton, clips. The rig file is left alone on
 * purpose, because its skeleton sits under an unrotated root while animate's is
 * turned 90 degrees, so clips from one lay the other flat on its back.
 */
export const GALLERY_GLB_STAGES = ["animate"] as const satisfies readonly StageId[];

export interface RunnerDeps {
  client: MeshyClient;
  clock: Clock;
  /** Real runs sleep; tests advance the fake clock instead. */
  sleep: (ms: number) => Promise<void>;
  /** Download a signed GLB URL to bytes. */
  fetchGlb: (url: string) => Promise<Uint8Array>;
  /** Load a previously persisted run for this slug, if any. */
  loadRun: (slug: string) => PipelineRun | null;
  /** Persist the latest snapshot (called after every tick). */
  saveRun: (slug: string, run: PipelineRun) => void;
  log: (line: string) => void;
}

export interface RawCharacter {
  run: PipelineRun;
  /** The animate GLB: the textured, rigged mesh plus five clips in ANIMATION_CLIPS order. */
  character: Uint8Array;
}

/**
 * Run (or resume) one character to completion and return its raw GLB.
 * Throws on stage failure with the reason verbatim — failed tasks auto-refund,
 * and upstream task ids stay persisted for the next attempt.
 */
export async function generateCharacter(
  spec: GalleryPrompt,
  deps: RunnerDeps,
): Promise<RawCharacter> {
  const restored = restoreRun(spec, deps);
  const pipeline = createPipeline({
    client: deps.client,
    clock: deps.clock,
    ...(restored ? { run: restored } : {}),
  });
  if (!restored) {
    pipeline.start(spec.prompt);
    deps.saveRun(spec.slug, pipeline.getRun());
  }

  const downloads = new Map<StageId, Uint8Array>();
  const reported = new Map<StageId, string>();

  /** Log fresh stage transitions; download every newly succeeded gallery GLB now. */
  const harvest = async (run: PipelineRun): Promise<void> => {
    for (const stage of PIPELINE_STAGES) {
      const state = run.stages[stage];
      const line = `${state.status}${state.progress ? ` ${String(state.progress)}%` : ""}`;
      if (state.status !== "pending" && reported.get(stage) !== line) {
        reported.set(stage, line);
        deps.log(`[${spec.slug}] ${stage}: ${line}`);
      }
    }
    for (const stage of GALLERY_GLB_STAGES) {
      const state = run.stages[stage];
      if (state.status === "succeeded" && state.modelUrl !== null && !downloads.has(stage)) {
        downloads.set(stage, await deps.fetchGlb(state.modelUrl));
        deps.log(`[${spec.slug}] ${stage}: downloaded GLB (URLs expire in 3 days)`);
      }
    }
  };

  let run = pipeline.getRun();
  await harvest(run); // a resumed run may already hold succeeded stages

  while (run.status === "running") {
    try {
      run = await pipeline.tick();
    } catch (error) {
      // Non-429 API or network error. The machine counts these and fails the
      // run itself after five in a row, so one dropped request isn't fatal.
      const message = error instanceof Error ? error.message : String(error);
      deps.log(`[${spec.slug}] request failed, trying again: ${message}`);
      run = pipeline.getRun();
    }
    deps.saveRun(spec.slug, run);
    await harvest(run);

    if (run.waitingForQueue) deps.log(`[${spec.slug}] Meshy queue full — waiting`);
    if (run.rateLimitBackoffMs !== null) {
      deps.log(`[${spec.slug}] rate-limited — backing off ${String(run.rateLimitBackoffMs)}ms`);
    }
    if (run.status === "running") await deps.sleep(POLL_INTERVAL_MS);
  }

  if (run.status !== "succeeded") {
    const failed = PIPELINE_STAGES.map((stage) => run.stages[stage]).find(
      (state) => state.status === "failed",
    );
    throw new Error(
      `[${spec.slug}] pipeline ${run.status} at ${failed?.stage ?? "?"}: ` +
        `${failed?.error ?? failed?.haltReason ?? "no reason given"} (task ids kept for resume)`,
    );
  }

  return {
    run,
    character: takeDownload(downloads, "animate", spec.slug),
  };
}

/** A stored run only counts if it belongs to this prompt — else start fresh. */
function restoreRun(spec: GalleryPrompt, deps: RunnerDeps): PipelineRun | null {
  const restored = deps.loadRun(spec.slug);
  if (restored === null) return null;
  if (restored.prompt !== spec.prompt) {
    deps.log(
      `[${spec.slug}] stored run is for a different prompt — starting fresh (old tasks stay paid-for but unused)`,
    );
    return null;
  }
  if (restored.status === "failed") {
    // Same rules as the app's retry button: succeeded stages keep their task
    // ids, and only what failed is bought again. After a failed rig check
    // that means a new mesh, since the same mesh would get the same answer.
    deps.log(`[${spec.slug}] resuming a failed run — keeping every stage that succeeded`);
    return retryFailedStage(restored);
  }
  deps.log(`[${spec.slug}] resuming stored run (status: ${restored.status})`);
  return restored;
}

function takeDownload(downloads: Map<StageId, Uint8Array>, stage: StageId, slug: string): Uint8Array {
  const bytes = downloads.get(stage);
  if (!bytes) throw new Error(`[${slug}] ${stage} succeeded but its GLB was never downloaded`);
  return bytes;
}
