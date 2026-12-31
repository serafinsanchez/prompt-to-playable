/**
 * Shared types for the Meshy client and character pipeline.
 *
 * API behavior source of truth: https://docs.meshy.ai (API v2). Every endpoint
 * this app calls is v2: v1 and the two-step preview/refine flow shut down on
 * 2027-03-15. Isomorphic: no window/process access anywhere in lib/meshy/.
 */

// ---------------------------------------------------------------------------
// Meshy task model
// ---------------------------------------------------------------------------

export const TASK_STATUSES = [
  "PENDING",
  "IN_PROGRESS",
  "SUCCEEDED",
  "FAILED",
  "CANCELED",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface MeshyTaskError {
  /** Stable, documented identifier — branch on this, never on the message. */
  code?: string | null;
  message: string;
  doc_url?: string | null;
}

export type RigAnimationType = "biped" | "quadruped" | "other";

/** One reason a mesh can't be rigged. Meshy may add codes; unknown ones keep their message. */
export interface RigCheckReason {
  code: string;
  message: string;
}

/** Output of a Rigging Check task. */
export interface RigCheck {
  riggable: boolean;
  animatable: boolean;
  animation_type: RigAnimationType;
  reasons: RigCheckReason[];
}

/**
 * v2 puts every task family's results under `output`; which keys are present
 * depends on the task type. Missing values are `null`, and Meshy asks clients
 * to ignore fields they don't know.
 */
export interface MeshyTaskOutput extends Partial<RigCheck> {
  /** Text to 3D and Retexture. */
  model_urls?: Partial<Record<"glb" | "fbx" | "obj" | "usdz" | "stl", string | null>> | null;
  thumbnail_url?: string | null;
  /** Rigging. */
  rigged_character_glb_url?: string | null;
  /** Animation: with `action_ids`, one file holding one clip per action. */
  animation_glb_url?: string | null;
}

/** Mirror of Meshy's v2 task object — the subset the pipeline reads. */
export interface MeshyTask {
  id: string;
  status: TaskStatus;
  /** 0–100 */
  progress: number;
  /** Queue position of a PENDING task: 1 is next, 0 once it has left the queue. */
  preceding_tasks?: number | null;
  /** 0 on FAILED tasks — Meshy auto-refunds. */
  consumed_credits?: number | null;
  task_error?: MeshyTaskError | null;
  /** null until the task produces something. */
  output?: MeshyTaskOutput | null;
}

// ---------------------------------------------------------------------------
// Pipeline stages
// ---------------------------------------------------------------------------

export const ANIMATION_CLIPS = ["idle", "walk", "run", "jump", "emote"] as const;

export type AnimationClip = (typeof ANIMATION_CLIPS)[number];

/**
 * mesh → check → texture → rig → animate. The order puts the 1-credit rig
 * check before texturing, so a mesh that can't be rigged costs 11 credits to
 * discover instead of 21. The five clips are ONE animate task (`action_ids`).
 */
export const PIPELINE_STAGES = ["mesh", "check", "texture", "rig", "animate"] as const;

export type StageId = (typeof PIPELINE_STAGES)[number];

/** Published credit price per stage — 41 total. */
export const STAGE_CREDITS: Record<StageId, number> = {
  mesh: 10,
  check: 1,
  texture: 10,
  rig: 5,
  animate: 3 * ANIMATION_CLIPS.length,
};

/** What a whole character costs. */
export const TOTAL_CREDITS = PIPELINE_STAGES.reduce((sum, stage) => sum + STAGE_CREDITS[stage], 0);

/** Spent by the time the visitor sees the mesh gate — also the price of a re-roll. */
export const GATE_CREDITS = STAGE_CREDITS.mesh + STAGE_CREDITS.check;

export type StageStatus = "pending" | "running" | "succeeded" | "failed";

export interface StageState {
  stage: StageId;
  status: StageStatus;
  taskId: string | null;
  /** 0–100, mirrored from the Meshy task. */
  progress: number;
  /** Queue position while PENDING (Meshy's preceding_tasks, 1 = next); null once moving or absent. */
  precedingTasks: number | null;
  /** Actual credits consumed, captured on the terminal status. */
  creditCost: number | null;
  modelUrl: string | null;
  /** Meshy's pre-rendered preview PNG (raw signed URL); null falls back to a GLB snapshot. */
  thumbnailUrl: string | null;
  /** Clock timestamps (ms) — captured via the injected clock, never Date.now(). */
  startedAt: number | null;
  completedAt: number | null;
  /**
   * Why the stage failed, in Meshy's words: task_error, or the refusal of a
   * create. A rig check that says no without a reason gets our own line.
   */
  error: string | null;
  /** Meshy's error code for the same failure — what failure copy branches on. */
  errorCode: string | null;
  /** The verdict, on a succeeded `check` stage; null everywhere else. */
  rigCheck: RigCheck | null;
  /**
   * OUR give-up prose when the machine stopped polling (poll-failure cap) —
   * never Meshy's words, never rendered as if it were. The task itself may still
   * be alive at Meshy, so retry re-polls instead of re-spending.
   */
  haltReason: string | null;
}

/**
 * "awaiting-review" is the mesh gate (gated machines only): the mesh and its
 * rig check are in, and the machine paused for the visitor to approve or
 * re-roll before the other 30 credits are spent. Node runners never see it.
 */
export type PipelineStatus = "idle" | "running" | "awaiting-review" | "succeeded" | "failed";

/**
 * One generation attempt. Plain serializable data: this is exactly what
 * storage.ts persists and what UI snapshots expose. (docs/ARCHITECTURE.md §2)
 */
export interface PipelineRun {
  prompt: string;
  status: PipelineStatus;
  stages: Record<StageId, StageState>;
  startedAt: number | null;
  completedAt: number | null;
  /** Sum of creditCost across terminal stages (failed stages auto-refund to 0). */
  creditsSpent: number;
  /** True while Meshy reports pending_task_limit_reached — "queue full, waiting". */
  waitingForQueue: boolean;
  /** Current rate_limit_exceeded back-off; null when healthy. */
  rateLimitBackoffMs: number | null;
  /** Next tick at or after this clock time actually polls; earlier ticks no-op. */
  nextPollAt: number | null;
  /**
   * True once the visitor approved the mesh at the gate; the gate never
   * re-fires. Absent on Node runs, which have no gate.
   */
  meshApproved?: boolean;
  /**
   * Credits consumed by re-rolled meshes whose stages were reset. Folded
   * into creditsSpent so the total never understates real spend.
   */
  discardedCredits?: number;
}

// ---------------------------------------------------------------------------
// Typed errors — the two 429 flavors need different handling
// ---------------------------------------------------------------------------

export class MeshyApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, code: string | null, message: string) {
    super(message);
    this.name = "MeshyApiError";
    this.status = status;
    this.code = code;
  }
}

/** 429 `rate_limit_exceeded`: too many requests per second — back off and retry. */
export class RateLimitExceededError extends MeshyApiError {
  /** Meshy's `Retry-After`, in ms; null when the response carried none. */
  readonly retryAfterMs: number | null;

  constructor(message: string, retryAfterMs: number | null = null) {
    super(429, "rate_limit_exceeded", message);
    this.name = "RateLimitExceededError";
    this.retryAfterMs = retryAfterMs;
  }
}

/** 429 `pending_task_limit_reached`: the account's task slots are full — keep polling until one frees. */
export class TaskLimitReachedError extends MeshyApiError {
  constructor(message: string, code = "pending_task_limit_reached") {
    super(429, code, message);
    this.name = "TaskLimitReachedError";
  }
}
