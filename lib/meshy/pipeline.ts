/**
 * Pure pipeline state machine: mesh → check → [gate] → texture → rig → animate
 * (ARCHITECTURE.md §4). UI-agnostic — emits plain PipelineRun snapshots via
 * subscribe; components/pipeline/store.ts mirrors them into Zustand.
 *
 * All timing flows through the injected clock; the machine is advanced
 * externally by calling tick() (the app drives it on an interval, tests
 * drive it manually). One tick performs at most one poll plus the follow-up
 * create for the next stage, so every network interaction stays inside the
 * tick's typed-error envelope:
 *
 * - rate_limit_exceeded        → back off (Retry-After, else doubling)
 * - pending_task_limit_reached → keep polling at normal cadence, flag waitingForQueue
 * - task FAILED                → halt the run, surface task_error verbatim,
 *                                preserve upstream results/task ids for retry reuse
 * - create refused (400/402/403/404/422) → same halt, with Meshy's words and code
 */

import { stageRequests, taskGlbUrl, type MeshyClient, type StageRequest } from "./client";
import {
  MeshyApiError,
  PIPELINE_STAGES,
  RateLimitExceededError,
  STAGE_CREDITS,
  TaskLimitReachedError,
  type MeshyTask,
  type PipelineRun,
  type RigCheck,
  type StageId,
  type StageState,
} from "./types";

/** Injected time source — never Date.now() (isomorphic + deterministic tests). */
export interface Clock {
  now(): number;
}

/** Matches the `Retry-After: 5` Meshy sends on unfinished tasks. */
export const POLL_INTERVAL_MS = 5000;
/**
 * The next poll is due this much early. Callers tick on a timer of the same
 * length, and one that fires a few ms short would otherwise skip a whole beat.
 */
export const TIMER_SLACK_MS = 250;
export const RATE_LIMIT_BASE_BACKOFF_MS = 8000;
export const RATE_LIMIT_MAX_BACKOFF_MS = 60_000;
/**
 * Consecutive unexpected tick failures (not 429s) before the machine gives
 * up and fails the run. Without a cap, a resumed run whose task ids no
 * longer exist (Meshy retention is ~3 days) 404s every tick forever with no
 * retry or start-over affordance — the UI is bricked until localStorage is
 * cleared by hand. A success or 429 (the API is alive) resets the count.
 */
export const MAX_CONSECUTIVE_TICK_FAILURES = 5;

export interface CreatePipelineOptions {
  client: MeshyClient;
  clock: Clock;
  /** Restored PipelineRun (from storage.ts) to resume instead of starting fresh. */
  run?: PipelineRun;
  /**
   * Pause at "awaiting-review" once the mesh and its rig check are in, until
   * approveMesh() or rerollMesh(). That's 11 credits; everything after is 30
   * more — the gate lets the visitor kill a broken mesh before paying for it.
   * Default off: Node runners (pregen, spike) loop on "running" and must
   * never deadlock on a question no one is there to answer. Ungated, a mesh
   * that can't be rigged fails the run at `check` instead.
   */
  gateMesh?: boolean;
}

export interface Pipeline {
  /** Deep-copied snapshot of the current run. */
  getRun(): PipelineRun;
  /** Snapshot emitted after every state change; returns an unsubscribe. */
  subscribe(listener: (run: PipelineRun) => void): () => void;
  /** Initialize a fresh run for the prompt; the first tick creates the mesh task. */
  start(prompt: string): PipelineRun;
  /** Advance the machine once. No-ops before nextPollAt or on a terminal run. */
  tick(): Promise<PipelineRun>;
  /** Wave the gated mesh through — the next tick creates texture. Throws off-gate or on a failed rig check. */
  approveMesh(): PipelineRun;
  /** Discard the gated mesh (its credits stay counted) and re-create it. Throws off-gate. */
  rerollMesh(): PipelineRun;
}

/** True when the five clips will work on this mesh: riggable, and on two legs. */
export function isPlayable(check: RigCheck): boolean {
  return check.riggable && check.animatable && check.animation_type === "biped";
}

function emptyStage(stage: StageId): StageState {
  return {
    stage,
    status: "pending",
    taskId: null,
    progress: 0,
    precedingTasks: null,
    creditCost: null,
    modelUrl: null,
    thumbnailUrl: null,
    startedAt: null,
    completedAt: null,
    error: null,
    errorCode: null,
    rigCheck: null,
    haltReason: null,
  };
}

export function createEmptyRun(prompt: string): PipelineRun {
  return {
    prompt,
    status: "idle",
    stages: Object.fromEntries(
      PIPELINE_STAGES.map((stage) => [stage, emptyStage(stage)]),
    ) as PipelineRun["stages"],
    startedAt: null,
    completedAt: null,
    creditsSpent: 0,
    waitingForQueue: false,
    rateLimitBackoffMs: null,
    nextPollAt: null,
  };
}

function recomputeCredits(run: PipelineRun): void {
  run.creditsSpent =
    (run.discardedCredits ?? 0) +
    Object.values(run.stages).reduce((sum, stage) => sum + (stage.creditCost ?? 0), 0);
}

/** Throw away the mesh and its verdict; both were really paid for, so both stay counted. */
function discardMesh(run: PipelineRun): void {
  for (const stage of ["mesh", "check"] as const) {
    run.discardedCredits = (run.discardedCredits ?? 0) + (run.stages[stage].creditCost ?? 0);
    run.stages[stage] = emptyStage(stage);
  }
}

/** Put a run back in "running" with clean pacing; the next tick acts immediately. */
function revive(run: PipelineRun): void {
  run.status = "running";
  run.completedAt = null;
  run.waitingForQueue = false;
  run.rateLimitBackoffMs = null;
  run.nextPollAt = null;
}

/**
 * Revive a failed run for a user-clicked retry (US-06): reset the failed
 * stage — and nothing upstream — to factory-pending, and put the run back in
 * "running" so createPipeline({run}) resumes it. Upstream stages keep their
 * task ids, so the recreated stage chains off them and re-spends only its own
 * credits. Pure: returns a new snapshot, never mutates the input.
 */
export function retryFailedStage(run: PipelineRun): PipelineRun {
  // At most one stage can be "failed": applyTask halts the run on the first
  // failure and tick() no-ops on a non-running run, so `find` is exhaustive.
  const failedStage = PIPELINE_STAGES.find((stage) => run.stages[stage].status === "failed");
  if (run.status !== "failed" || failedStage === undefined) {
    throw new Error("retryFailedStage: run has no failed stage");
  }

  const next = clone(run);
  const failed = next.stages[failedStage];
  revive(next);

  // A poll-halt with a live task id is not a Meshy failure — the task may
  // still be running. "Check again" resumes polling the SAME task: no
  // re-create, no re-spend. (A halt before the create succeeded has no task
  // id to re-poll; it falls through to the normal reset below.)
  if (failed.haltReason !== null && failed.taskId !== null) {
    failed.status = "running";
    failed.haltReason = null;
    failed.completedAt = null;
    return next;
  }

  if (isInputGone(failed.errorCode)) {
    // Meshy deleted the task this one builds on, and everything before it is
    // older still. Only a new mesh gets the run moving; the visitor judges it again.
    for (const stage of PIPELINE_STAGES) {
      next.discardedCredits = (next.discardedCredits ?? 0) + (next.stages[stage].creditCost ?? 0);
      next.stages[stage] = emptyStage(stage);
    }
    next.meshApproved = false;
  } else if (failed.rigCheck !== null) {
    // The check worked and said no. Asking again about the same mesh gets the
    // same answer — the mesh is what needs another try.
    discardMesh(next);
  } else {
    // Failed tasks normally auto-refund, but if Meshy reported real consumed
    // credits, keep them counted — the total must stay honest across a retry.
    next.discardedCredits = (next.discardedCredits ?? 0) + (failed.creditCost ?? 0);
    next.stages[failedStage] = emptyStage(failedStage);
  }
  recomputeCredits(next);
  return next;
}

export function createPipeline(options: CreatePipelineOptions): Pipeline {
  const { client, clock, gateMesh = false } = options;
  let run: PipelineRun = options.run ? clone(options.run) : createEmptyRun("");
  const listeners = new Set<(run: PipelineRun) => void>();
  // Not persisted: a resumed machine starts its patience fresh.
  let consecutiveTickFailures = 0;

  const emit = (): PipelineRun => {
    for (const listener of listeners) listener(clone(run));
    return clone(run);
  };

  const requireTaskId = (stage: StageId): string => {
    const taskId = run.stages[stage].taskId;
    if (taskId === null) throw new Error(`stage ${stage} has no task id yet`);
    return taskId;
  };

  const requestFor = (stage: StageId): StageRequest => {
    switch (stage) {
      case "mesh":
        return stageRequests.mesh(run.prompt);
      case "check":
        return stageRequests.check(requireTaskId("mesh"));
      case "texture":
        return stageRequests.texture(requireTaskId("mesh"), run.prompt);
      case "rig":
        return stageRequests.rig(requireTaskId("texture"));
      case "animate":
        return stageRequests.animate(requireTaskId("rig"));
    }
  };

  const failRun = (state: StageState): void => {
    state.status = "failed";
    state.completedAt = clock.now();
    run.status = "failed";
    run.completedAt = clock.now();
  };

  /** Apply a polled task to its stage; halts the whole run on FAILED/CANCELED. */
  const applyTask = (stage: StageId, task: MeshyTask): void => {
    const state = run.stages[stage];
    state.progress = task.progress;
    // A position of 0 means the task has left the queue.
    state.precedingTasks = task.preceding_tasks || null;

    if (task.status === "SUCCEEDED") {
      state.status = "succeeded";
      // consumed_credits is authoritative; fall back to the published price.
      state.creditCost = task.consumed_credits ?? STAGE_CREDITS[stage];
      // Raw signed URL — state stays isomorphic (Node pregen/spike fetch it
      // directly); browser consumers proxy it at their boundary (assets.ts).
      state.modelUrl = taskGlbUrl(task);
      state.thumbnailUrl = task.output?.thumbnail_url ?? null;
      state.completedAt = clock.now();
      if (stage === "check") {
        const check = readRigCheck(task);
        state.rigCheck = check;
        // Gated runs carry a "no" to the visitor; nobody is watching this one.
        if (!gateMesh && !isPlayable(check)) {
          state.error = describeRigCheck(check);
          failRun(state);
        }
      }
      recomputeCredits(run);
    } else if (task.status === "FAILED" || task.status === "CANCELED") {
      state.creditCost = task.consumed_credits ?? 0; // failed tasks auto-refund
      state.error = task.task_error?.message ?? `task ${task.status}`;
      state.errorCode = task.task_error?.code ?? null;
      failRun(state);
      recomputeCredits(run);
    } else {
      state.status = "running";
    }
  };

  /**
   * One step of real work: at most one poll plus the follow-up create for the
   * next stage. Throws the typed 429s for tick() to translate into back-off /
   * keep-waiting state.
   */
  const advance = async (): Promise<void> => {
    for (const stage of PIPELINE_STAGES) {
      const state = run.stages[stage];
      if (state.status === "succeeded") continue;
      if (state.taskId === null) {
        // The mesh gate: texturing is where the remaining spend starts.
        if (stage === "texture" && gateMesh && run.meshApproved !== true) {
          run.status = "awaiting-review";
          return;
        }
        state.taskId = await client.createTask(requestFor(stage)); // may throw a 429 flavor
        state.status = "running";
        state.startedAt = clock.now();
        return;
      }
      applyTask(stage, await client.getTask(state.taskId));
      if (run.stages[stage].status !== "succeeded") return;
      // Stage just succeeded — fall through so the next stage is created this tick.
    }
    run.status = "succeeded";
    run.completedAt = clock.now();
  };

  const requireGate = (caller: string): void => {
    if (run.status !== "awaiting-review") throw new Error(`${caller}: run is not awaiting-review`);
  };

  return {
    getRun: () => clone(run),

    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    start: (prompt) => {
      run = createEmptyRun(prompt);
      run.status = "running";
      run.startedAt = clock.now();
      return emit();
    },

    approveMesh: () => {
      requireGate("approveMesh");
      const check = run.stages.check.rigCheck;
      if (check === null || !isPlayable(check)) {
        throw new Error("approveMesh: the rig check turned this mesh down");
      }
      run.meshApproved = true;
      revive(run);
      return emit();
    },

    rerollMesh: () => {
      requireGate("rerollMesh");
      discardMesh(run);
      revive(run);
      recomputeCredits(run);
      return emit();
    },

    tick: async () => {
      if (run.status !== "running") return clone(run);
      const now = clock.now();
      if (run.nextPollAt !== null && now < run.nextPollAt) return clone(run);

      try {
        await advance();
        consecutiveTickFailures = 0;
        run.waitingForQueue = false;
        run.rateLimitBackoffMs = null;
        run.nextPollAt = now + POLL_INTERVAL_MS - TIMER_SLACK_MS;
      } catch (error) {
        const active = PIPELINE_STAGES.map((stage) => run.stages[stage]).find(
          (state) => state.status !== "succeeded",
        );
        if (error instanceof RateLimitExceededError) {
          // Too many requests: slow down. Double per consecutive throttle up
          // to a cap, and never retry sooner than Meshy asked for.
          const doubled =
            run.rateLimitBackoffMs === null
              ? RATE_LIMIT_BASE_BACKOFF_MS
              : Math.min(run.rateLimitBackoffMs * 2, RATE_LIMIT_MAX_BACKOFF_MS);
          const backoff = Math.max(doubled, error.retryAfterMs ?? 0);
          run.rateLimitBackoffMs = backoff;
          run.nextPollAt = now + backoff;
          // The flavors are mutually exclusive in state, not just in copy.
          run.waitingForQueue = false;
          consecutiveTickFailures = 0; // throttled means the API is alive
        } else if (error instanceof TaskLimitReachedError) {
          // No free task slot: nothing wrong with our rate — keep the normal
          // cadence and let the UI say "queue full — waiting".
          run.waitingForQueue = true;
          run.rateLimitBackoffMs = null;
          run.nextPollAt = now + POLL_INTERVAL_MS - TIMER_SLACK_MS;
          consecutiveTickFailures = 0;
        } else if (isRefusal(error) && active?.taskId === null) {
          // Meshy read the create and said no (out of credits, moderation, a
          // bad parameter). Sending it again gets the same answer.
          active.error = error.message;
          active.errorCode = error.code;
          active.creditCost = 0; // no task exists, so nothing was charged
          failRun(active);
        } else if (consecutiveTickFailures + 1 < MAX_CONSECUTIVE_TICK_FAILURES) {
          consecutiveTickFailures += 1;
          emit();
          throw error; // surfaced as a transient tickError; cadence continues
        } else {
          // Patience exhausted: fail the active stage so the run goes
          // terminal and the retry / start-over affordances appear. The
          // give-up lands in haltReason, never in `error` — that field is
          // Meshy's verbatim words and this halt is ours; the task may in
          // fact still be running server-side.
          const message = error instanceof Error ? error.message : String(error);
          if (active !== undefined) {
            active.haltReason = `Gave up after ${MAX_CONSECUTIVE_TICK_FAILURES} failed checks. Last error: ${message}`;
            failRun(active);
          }
        }
      }

      return emit();
    },
  };
}

/** 401 is not here: the store stops polling and asks for a new key. */
function isRefusal(error: unknown): error is MeshyApiError {
  return error instanceof MeshyApiError && [400, 402, 403, 404, 422].includes(error.status);
}

/** The task this stage builds on is gone: Meshy deletes files after 3 days. */
export function isInputGone(errorCode: string | null): boolean {
  return errorCode === "input_task_expired" || errorCode === "input_task_not_found";
}

/** Meshy types these as always present on a finished check; default to "no" if they aren't. */
function readRigCheck(task: MeshyTask): RigCheck {
  const { riggable, animatable, animation_type, reasons } = task.output ?? {};
  return {
    riggable: riggable ?? false,
    animatable: animatable ?? false,
    animation_type: animation_type ?? "other",
    reasons: reasons ?? [],
  };
}

/** Meshy's reasons when it gave any; otherwise the one case it doesn't explain — wrong leg count. */
export function describeRigCheck(check: RigCheck): string {
  if (check.reasons.length > 0) return check.reasons.map((reason) => reason.message).join(" ");
  return check.riggable && check.animation_type !== "biped"
    ? `This mesh reads as ${check.animation_type}. The five clips need a biped.`
    : "Meshy can't rig this mesh.";
}

function clone(run: PipelineRun): PipelineRun {
  return JSON.parse(JSON.stringify(run)) as PipelineRun;
}
