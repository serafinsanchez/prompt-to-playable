/**
 * Pure presentation mapping for stage rail rows (US-03b). One StageState in,
 * one visual kind + mono meta line out — the components stay markup-only.
 *
 * "queued" is a machine-status "running" whose task is still PENDING behind
 * Meshy's shared queue (it has a queue position, no progress yet). It is
 * distinct from the run-level waitingForQueue flag (account task limit, task
 * not created yet) — those two must never merge (docs/ARCHITECTURE.md §4).
 */

import { isInputGone, isPlayable } from "../../lib/meshy/pipeline";
import {
  GATE_CREDITS,
  PIPELINE_STAGES,
  STAGE_CREDITS,
  TOTAL_CREDITS,
  type PipelineRun,
  type RigCheck,
  type StageId,
  type StageState,
} from "../../lib/meshy/types";

/** Visual state of a rail row — drives glyph, ring, and copy together (a11y: never color alone). */
export type RowKind =
  | "pending"
  | "queued"
  | "running"
  | "succeeded"
  /** The rig check ran fine and the answer is no — a green tick would read as a yes. */
  | "refused"
  | "failed"
  | "backoff"
  | "queue-full";

export interface RowPresentation {
  kind: RowKind;
  /** Right-aligned mono copy for the row; empty string renders nothing. */
  meta: string;
}

/** "1 credit", "36 credits" — numbers are copy (DESIGN.md voice). */
export function creditCount(credits: number): string {
  return `${String(credits)} credit${credits === 1 ? "" : "s"}`;
}

/** The rig check's answer, short enough for a rail row. */
export function rigVerdict(check: RigCheck): string {
  if (isPlayable(check)) return "riggable";
  return check.riggable && check.animation_type !== "biped" ? "not a biped" : "can't rig";
}

/** Stage duration from its own timestamps, as m:ss — truthful across refreshes. */
function formatDuration(startedAt: number, completedAt: number): string {
  const totalSeconds = Math.max(0, Math.floor((completedAt - startedAt) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes)}:${String(seconds).padStart(2, "0")}`;
}

export function rowPresentation(state: StageState): RowPresentation {
  if (state.status === "failed") return { kind: "failed", meta: "failed" };

  if (state.status === "succeeded") {
    const credits = `${String(state.creditCost ?? 0)}c`;
    const duration =
      state.startedAt !== null && state.completedAt !== null
        ? ` · ${formatDuration(state.startedAt, state.completedAt)}`
        : "";
    const meta = `${credits}${duration}`;
    if (state.rigCheck !== null) {
      return {
        kind: isPlayable(state.rigCheck) ? "succeeded" : "refused",
        meta: `${rigVerdict(state.rigCheck)} · ${meta}`,
      };
    }
    return { kind: "succeeded", meta };
  }

  if (state.status === "running") {
    // Queue copy only while the task is genuinely parked: no position, or any
    // real progress, means it's moving — show the ring, not the queue.
    if (state.progress === 0 && state.precedingTasks !== null) {
      return {
        kind: "queued",
        meta:
          state.precedingTasks === 1
            ? "next in queue"
            : `#${String(state.precedingTasks)} in queue`,
      };
    }
    return { kind: "running", meta: `${String(state.progress)}%` };
  }

  return { kind: "pending", meta: "" };
}

/**
 * US-06: the two run-level 429 flavors land on the ACTIVE row — the first
 * stage still doing (or waiting to do) work. They stay out of rowPresentation
 * so per-stage mapping remains pure; the rail overlays this on one row only.
 * Backoff (rate_limit_exceeded, auto-retries itself) wins over queue-full
 * (pending_task_limit_reached, normal cadence) when both flags linger.
 */
export function backpressure(
  run: PipelineRun,
): { stage: StageId; presentation: RowPresentation } | null {
  if (run.status !== "running") return null;
  const active = PIPELINE_STAGES.find((s) => run.stages[s].status !== "succeeded");
  if (active === undefined) return null;

  if (run.rateLimitBackoffMs !== null) {
    const seconds = Math.round(run.rateLimitBackoffMs / 1000);
    return {
      stage: active,
      presentation: { kind: "backoff", meta: `backing off · ${String(seconds)}s` },
    };
  }
  return run.waitingForQueue
    ? { stage: active, presentation: { kind: "queue-full", meta: "queue full — waiting" } }
    : null;
}

/** The common case — auto-refund is the DevEx teaching moment. */
export const AUTO_REFUND_COPY = "Failed tasks auto-refund. This stage cost 0 credits.";

export interface FailureCopy {
  /** Credit outcome of the failure, derived from the stage's actual creditCost. */
  refundLine: string;
  /** Plain-words context for input-shaped failures; null when the error speaks for itself. */
  explainer: string | null;
  /** "Retry rig — 5 credits." — the published price of what the retry really re-runs. */
  retryLabel: string;
  /** "Mesh, check, texture are kept." — null when nothing upstream succeeded. */
  keptLine: string | null;
}

/** The create was refused or never landed: no task id, so no charge and no refund. */
const NOT_STARTED_COPY = "Meshy never started this task. Nothing was charged.";
const CREDITS_EXPLAINER =
  "Your Meshy account can't cover this stage. Top up at Meshy, then retry. Nothing is lost.";
const MODERATION_EXPLAINER =
  "Meshy's moderation turned the prompt down. A retry sends the same words. Start over to change them.";
const MESH_EXPLAINER =
  "Nothing was built, and the prompt is the only input. Start over to edit it, or retry as-is.";
const RIG_EXPLAINER =
  "The mesh passed its check and still wouldn't rig. A retry reuses that mesh. Start over for a new one: two legs, arms clear of the body.";

/** Branches on Meshy's stable error code, never on its message. */
function explain({ stage, taskId, errorCode }: StageState): string | null {
  // A prefix: the code comes in flavors for what was blocked.
  if (errorCode?.startsWith("moderation_blocked")) return MODERATION_EXPLAINER;
  if (errorCode === "insufficient_credits") return CREDITS_EXPLAINER;
  // Only a mesh task that ran blames the prompt; a refused create says why itself.
  if (stage === "mesh" && taskId !== null) return MESH_EXPLAINER;
  if (stage === "rig" && errorCode === "model_not_riggable") return RIG_EXPLAINER;
  return null;
}

/** US-06 failure panel copy for the run's failed stage; null if none failed. */
export function failureCopy(run: PipelineRun): FailureCopy | null {
  const failedStage = PIPELINE_STAGES.find((s) => run.stages[s].status === "failed");
  if (failedStage === undefined) return null;
  const failed = run.stages[failedStage];

  // The check worked and said no. Nothing failed at Meshy, so nothing was
  // refunded, and retryFailedStage goes back for a new mesh.
  if (failed.rigCheck !== null) {
    const spent = (run.stages.mesh.creditCost ?? 0) + (failed.creditCost ?? 0);
    return {
      refundLine: `The check did its job. Mesh and check cost ${creditCount(spent)}.`,
      explainer: null,
      retryLabel: `Retry mesh + check — ${creditCount(GATE_CREDITS)}.`,
      keptLine: null,
    };
  }

  if (isInputGone(failed.errorCode)) {
    return {
      refundLine: NOT_STARTED_COPY,
      explainer: "Meshy keeps files for 3 days, and the ones this run needs are gone.",
      retryLabel: `Rebuild from the mesh — ${creditCount(TOTAL_CREDITS)}.`,
      keptLine: null,
    };
  }

  const kept = PIPELINE_STAGES.filter((s) => run.stages[s].status === "succeeded");
  const keptLine =
    kept.length === 0
      ? null
      : `${capitalize(kept.join(", "))} ${kept.length === 1 ? "is" : "are"} kept.`;
  const retryLabel = `Retry ${failedStage} — ${creditCount(STAGE_CREDITS[failedStage])}.`;

  // Poll halt (haltReason) — OUR give-up, not a Meshy task failure. Every
  // Meshy-failure line would be false here: no auto-refund happened, the
  // prompt was never diagnosed, and with a live task id a retry re-polls
  // for free instead of re-spending.
  if (failed.haltReason !== null) {
    return failed.taskId !== null
      ? {
          refundLine: "The task may still be running at Meshy. Nothing extra was charged here.",
          explainer: null,
          retryLabel: "Check again — no new credits.",
          keptLine,
        }
      : {
          refundLine: NOT_STARTED_COPY,
          explainer: null,
          retryLabel,
          keptLine,
        };
  }

  // Honest accounting that keeps the teaching moment: auto-refund is the
  // rule, so a non-zero charge is stated as the exception — never silently
  // swapped for a blind "0 credits" claim, never dropped.
  const consumed = failed.creditCost ?? 0;
  return {
    refundLine:
      failed.taskId === null
        ? NOT_STARTED_COPY
        : consumed > 0
          ? `Failed tasks usually auto-refund. Meshy charged ${creditCount(consumed)} for this one.`
          : AUTO_REFUND_COPY,
    explainer: explain(failed),
    retryLabel,
    keptLine,
  };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
