/**
 * Pure presentation logic for stage rows (US-03b). The machine's StageState
 * maps to exactly one visual kind; copy rules follow DESIGN.md voice (numbers
 * are copy, mono) and the architecture review's advisories: a queue position is
 * a position, not a count of tasks ahead, and account-cap waiting (waitingForQueue)
 * is a run-level concern that never leaks into per-stage meta.
 */

import { describe, expect, it } from "vitest";

import { createEmptyRun } from "../../lib/meshy/pipeline";
import { STAGE_CREDITS } from "../../lib/meshy/types";
import type { PipelineRun, RigCheck, StageId, StageState } from "../../lib/meshy/types";
import {
  backpressure,
  failureCopy,
  rowPresentation,
} from "../../components/pipeline/stage-meta";

const BIPED: RigCheck = {
  riggable: true,
  animatable: true,
  animation_type: "biped",
  reasons: [],
};
const BLOB: RigCheck = {
  riggable: false,
  animatable: false,
  animation_type: "other",
  reasons: [{ code: "no_limbs", message: "No limbs found." }],
};

function state(overrides: Partial<StageState> = {}): StageState {
  return {
    stage: "mesh",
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
    ...overrides,
  };
}

/** A running run with the listed stages succeeded (task ids kept) and the next stage optionally shaped. */
function runWith(
  succeededStages: StageId[],
  overrides: Partial<PipelineRun> = {},
  stageOverrides: Partial<Record<StageId, Partial<StageState>>> = {},
): PipelineRun {
  const run = createEmptyRun("a brave knight");
  run.status = "running";
  for (const [index, stage] of succeededStages.entries()) {
    Object.assign(run.stages[stage], {
      status: "succeeded",
      taskId: `${stage}-000${String(index + 1)}`,
      progress: 100,
      creditCost: STAGE_CREDITS[stage],
      startedAt: 0,
      completedAt: 1000,
    });
  }
  for (const [stage, patch] of Object.entries(stageOverrides) as [StageId, Partial<StageState>][]) {
    Object.assign(run.stages[stage], patch);
  }
  return { ...run, ...overrides };
}

describe("rowPresentation", () => {
  it("pending: dim row, no meta text", () => {
    const row = rowPresentation(state());
    expect(row.kind).toBe("pending");
    expect(row.meta).toBe("");
  });

  it("running with progress: percent as mono copy", () => {
    const row = rowPresentation(state({ status: "running", progress: 42 }));
    expect(row.kind).toBe("running");
    expect(row.meta).toBe("42%");
  });

  it("running but PENDING in Meshy's queue: a position, never a count of tasks ahead", () => {
    const at = (precedingTasks: number | null) =>
      rowPresentation(state({ status: "running", progress: 0, precedingTasks }));
    expect(at(477)).toEqual({ kind: "queued", meta: "#477 in queue" });
    expect(at(1)).toEqual({ kind: "queued", meta: "next in queue" });
    // null is a task that has left the queue: the ring takes over at 0%.
    expect(at(null)).toEqual({ kind: "running", meta: "0%" });
  });

  it("progress kills stale queue copy even if precedingTasks lingers in the snapshot", () => {
    const row = rowPresentation(
      state({ status: "running", progress: 12, precedingTasks: 3 }),
    );
    expect(row.kind).toBe("running");
    expect(row.meta).toBe("12%");
  });

  it("succeeded: real credits and duration from the stage's own timestamps", () => {
    const row = rowPresentation(
      state({
        status: "succeeded",
        progress: 100,
        creditCost: 10,
        startedAt: 60_000,
        completedAt: 142_000,
      }),
    );
    expect(row.kind).toBe("succeeded");
    expect(row.meta).toBe("10c · 1:22");
  });

  it("succeeded with auto-refund shows 0c honestly", () => {
    const row = rowPresentation(
      state({ status: "succeeded", creditCost: 0, startedAt: 0, completedAt: 4_000 }),
    );
    expect(row.meta).toBe("0c · 0:04");
  });

  it("the check row leads with its verdict, and a no is not a green tick", () => {
    const checked = (rigCheck: RigCheck) =>
      rowPresentation(
        state({
          stage: "check",
          status: "succeeded",
          creditCost: 1,
          startedAt: 0,
          completedAt: 8_000,
          rigCheck,
        }),
      );
    expect(checked(BIPED)).toEqual({ kind: "succeeded", meta: "riggable · 1c · 0:08" });
    expect(checked(BLOB)).toEqual({ kind: "refused", meta: "can't rig · 1c · 0:08" });
    expect(checked({ ...BIPED, animation_type: "quadruped" })).toEqual({
      kind: "refused",
      meta: "not a biped · 1c · 0:08",
    });
  });

  it("failed: failed kind; the verbatim error is surfaced separately, not in meta", () => {
    const row = rowPresentation(
      state({ status: "failed", error: "Pose estimation failed", creditCost: 0 }),
    );
    expect(row.kind).toBe("failed");
    expect(row.meta).toBe("failed");
  });
});

describe("backpressure (US-06: run-level 429s land on the active row)", () => {
  it("returns null while the run is healthy or terminal", () => {
    expect(
      backpressure(runWith([], {}, { mesh: { status: "running", taskId: "mesh-0001" } })),
    ).toBeNull();
    expect(
      backpressure(runWith([], { status: "failed", rateLimitBackoffMs: 8000 })),
    ).toBeNull();
  });

  it("rate limit: the active row backs off with mono seconds", () => {
    const run = runWith(
      ["mesh", "check"],
      { rateLimitBackoffMs: 16_000 },
      { texture: { status: "running", taskId: "texture-0003" } },
    );
    expect(backpressure(run)).toEqual({
      stage: "texture",
      presentation: { kind: "backoff", meta: "backing off · 16s" },
    });
  });

  it("backoff also lands on a not-yet-created stage (throttled create)", () => {
    const run = runWith(["mesh"], { rateLimitBackoffMs: 8000 });
    expect(backpressure(run)?.stage).toBe("check");
    expect(backpressure(run)?.presentation.meta).toBe("backing off · 8s");
  });

  it("task limit: the blocked (uncreated) stage reads queue full — waiting", () => {
    const run = runWith(["mesh", "check", "texture"], { waitingForQueue: true });
    expect(backpressure(run)).toEqual({
      stage: "rig",
      presentation: { kind: "queue-full", meta: "queue full — waiting" },
    });
  });

  it("backoff wins when both flags are set — it is the stricter state", () => {
    const run = runWith(["mesh"], { waitingForQueue: true, rateLimitBackoffMs: 8000 });
    expect(backpressure(run)?.presentation.kind).toBe("backoff");
  });
});

/** Copy for a run that failed at `stage` with everything before it kept. */
function copyFor(before: StageId[], stage: StageId, patch: Partial<StageState>) {
  // A task that failed at Meshy has an id; cases without one pass it as null.
  const taskId = `${stage}-0001`;
  return failureCopy(
    runWith(before, { status: "failed" }, { [stage]: { status: "failed", taskId, ...patch } }),
  );
}

describe("failureCopy for a poll halt (the task may still be alive at Meshy)", () => {
  it("halted rig with a task id: no refund claim, no diagnosis, free re-check", () => {
    // Every Meshy-failure line would be false here: the task did not fail,
    // polling did. No auto-refund claim, no prompt diagnosis, no re-spend.
    expect(
      copyFor(["mesh", "check", "texture"], "rig", {
        haltReason: "Gave up after 5 failed checks. Last error: Task not found",
        taskId: "rig-0004",
      }),
    ).toEqual({
      refundLine: "The task may still be running at Meshy. Nothing extra was charged here.",
      explainer: null,
      retryLabel: "Check again — no new credits.",
      keptLine: "Mesh, check, texture are kept.",
    });
  });

  it("halted before the create succeeded (no task id): normal retry price, still no diagnosis", () => {
    const copy = copyFor([], "mesh", {
      haltReason: "Gave up after 5 failed checks. Last error: fetch failed",
      taskId: null,
    });
    // No task exists, so "may still be running" would be false too.
    expect(copy?.refundLine).toBe("Meshy never started this task. Nothing was charged.");
    expect(copy?.explainer).toBeNull(); // the prompt was never the problem
    expect(copy?.retryLabel).toBe("Retry mesh — 10 credits.");
  });
});

describe("failureCopy (US-06: honest retry economics + contextual explainers)", () => {
  it("unriggable mesh at rig: says the retry reuses it, prices only the rig", () => {
    const copy = copyFor(["mesh", "check", "texture"], "rig", {
      error: "Pose estimation failed",
      errorCode: "model_not_riggable",
      creditCost: 0,
    });
    expect(copy?.explainer).toMatch(/reuses that mesh.*two legs/);
    expect(copy?.retryLabel).toBe("Retry rig — 5 credits.");
    expect(copy?.keptLine).toBe("Mesh, check, texture are kept.");
    expect(copy?.refundLine).toBe("Failed tasks auto-refund. This stage cost 0 credits.");
  });

  it("any other rig failure is not blamed on the mesh", () => {
    expect(
      copyFor(["mesh", "check", "texture"], "rig", { error: "timed out", errorCode: "timeout" })
        ?.explainer,
    ).toBeNull();
  });

  it("refund copy derives from the stage's actual creditCost, never asserted blindly", () => {
    expect(copyFor(["mesh", "check"], "texture", { error: "x", creditCost: 2 })?.refundLine).toBe(
      "Failed tasks usually auto-refund. Meshy charged 2 credits for this one.",
    );
  });

  it("mesh failure: points at the prompt; nothing upstream to keep", () => {
    const copy = copyFor([], "mesh", { error: "too complex", creditCost: 0 });
    expect(copy?.explainer).toMatch(/prompt is the only input/);
    expect(copy?.retryLabel).toBe("Retry mesh — 10 credits.");
    expect(copy?.keptLine).toBeNull();
  });

  it("moderation, in any flavor and at any stage: a retry sends the same words", () => {
    for (const stage of ["mesh", "texture"] as const) {
      for (const errorCode of ["moderation_blocked", "moderation_blocked_text"]) {
        expect(copyFor([], stage, { error: "blocked", errorCode })?.explainer).toMatch(
          /moderation.*same words/,
        );
      }
    }
  });

  it("a refused create: no charge, no refund claim, and the reason is the account's or Meshy's", () => {
    const broke = copyFor(["mesh", "check"], "texture", {
      error: "Insufficient credits",
      errorCode: "insufficient_credits",
      taskId: null,
      creditCost: 0,
    });
    expect(broke?.refundLine).toBe("Meshy never started this task. Nothing was charged.");
    expect(broke?.explainer).toMatch(/Top up/);
    // A plan limit at mesh is not the prompt's fault.
    expect(
      copyFor([], "mesh", { error: "Upgrade", errorCode: "plan_upgrade_required", taskId: null })
        ?.explainer,
    ).toBeNull();
  });

  it("inputs Meshy deleted: nothing is kept, and the button prices a whole new run", () => {
    const copy = copyFor(["mesh", "check", "texture"], "rig", {
      error: "Files expired",
      errorCode: "input_task_expired",
      taskId: null,
    });
    expect(copy?.keptLine).toBeNull();
    expect(copy?.retryLabel).toBe("Rebuild from the mesh — 41 credits.");
    expect(copy?.explainer).toMatch(/3 days/);
  });

  it("check that failed to run: retries for its own credit, the mesh is kept", () => {
    expect(copyFor(["mesh"], "check", { error: "internal error", creditCost: 0 })).toEqual({
      refundLine: "Failed tasks auto-refund. This stage cost 0 credits.",
      explainer: null,
      retryLabel: "Retry check — 1 credit.",
      keptLine: "Mesh is kept.",
    });
  });

  it("check that answered no: the retry buys a new mesh too, and nothing was refunded", () => {
    const copy = copyFor(["mesh"], "check", {
      error: "No limbs found.",
      creditCost: 1,
      rigCheck: BLOB,
    });
    expect(copy).toEqual({
      refundLine: "The check did its job. Mesh and check cost 11 credits.",
      explainer: null,
      retryLabel: "Retry mesh + check — 11 credits.",
      keptLine: null,
    });
  });

  it("returns null when the run has no failed stage", () => {
    expect(failureCopy(runWith(["mesh"]))).toBeNull();
  });
});
