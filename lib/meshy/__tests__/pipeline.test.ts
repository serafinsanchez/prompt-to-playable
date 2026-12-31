import { describe, expect, it } from "vitest";

import {
  ANIMATIONS_PATH,
  createMeshyClient,
  RETEXTURE_PATH,
  RIG_CHECK_PATH,
  RIGGING_PATH,
  stageRequests,
  TASKS_PATH,
  TEXT_TO_3D_PATH,
} from "../client";
import {
  createEmptyRun,
  createPipeline,
  describeRigCheck,
  isPlayable,
  MAX_CONSECUTIVE_TICK_FAILURES,
  POLL_INTERVAL_MS,
  RATE_LIMIT_BASE_BACKOFF_MS,
  RATE_LIMIT_MAX_BACKOFF_MS,
  TIMER_SLACK_MS,
  retryFailedStage,
  type Pipeline,
} from "../pipeline";
import { loadRun, saveRun, type StorageAdapter } from "../storage";
import {
  GATE_CREDITS,
  MeshyApiError,
  PIPELINE_STAGES,
  RateLimitExceededError,
  STAGE_CREDITS,
  TaskLimitReachedError,
  TOTAL_CREDITS,
  type PipelineRun,
  type RigCheck,
  type StageId,
} from "../types";
import {
  animationSucceeded,
  checkSucceeded,
  created,
  failed,
  makeFixtureTransport,
  rigSucceeded,
  succeeded,
  task,
  type FixtureEntry,
  type FixtureTable,
} from "./fixtures";

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const PROMPT = "a brave knight";

const MESH_CREATE = `POST ${TEXT_TO_3D_PATH}`;
const CHECK_CREATE = `POST ${RIG_CHECK_PATH}`;
const TEXTURE_CREATE = `POST ${RETEXTURE_PATH}`;
const RIG_CREATE = `POST ${RIGGING_PATH}`;
const ANIMATE_CREATE = `POST ${ANIMATIONS_PATH}`;

/** Table key for reading one specific task. */
const read = (id: string) => `GET ${TASKS_PATH}/${id}`;

/** Every stage succeeds on its first poll. Tests override the entries they care about. */
const HAPPY_TABLE: FixtureTable = {
  [MESH_CREATE]: [{ body: created("mesh-0001") }],
  [read("mesh-0001")]: [{ body: succeeded("mesh-0001", 10) }],
  [CHECK_CREATE]: [{ body: created("check-0002") }],
  [read("check-0002")]: [{ body: checkSucceeded("check-0002") }],
  [TEXTURE_CREATE]: [{ body: created("texture-0003") }],
  [read("texture-0003")]: [{ body: succeeded("texture-0003", 10) }],
  [RIG_CREATE]: [{ body: created("rig-0004") }],
  [read("rig-0004")]: [{ body: rigSucceeded("rig-0004", 5) }],
  [ANIMATE_CREATE]: [{ body: created("animate-0005") }],
  [read("animate-0005")]: [{ body: animationSucceeded("animate-0005", 15) }],
};

interface HarnessOptions {
  gateMesh?: boolean;
  /** Resume this run instead of starting one. */
  run?: PipelineRun;
  /** Clock start (ms). */
  at?: number;
}

function harnessWith(table: FixtureTable, { gateMesh, run, at = 0 }: HarnessOptions = {}) {
  const { transport, calls } = makeFixtureTransport(table);
  let t = at;
  const pipeline = createPipeline({
    client: createMeshyClient(transport),
    clock: { now: () => t },
    ...(gateMesh !== undefined ? { gateMesh } : {}),
    ...(run ? { run } : {}),
  });
  return {
    pipeline,
    calls,
    set: (next: number) => (t = next),
    /** Jump to the next due poll and tick. */
    step: async () => {
      t = Math.max(t, pipeline.getRun().nextPollAt ?? t);
      return pipeline.tick();
    },
    creates: () => calls.filter((call) => call.key.startsWith("POST ")).map((call) => call.key),
  };
}

type Harness = ReturnType<typeof harnessWith>;

/** Start a run and step it until it stops being "running". */
async function runToRest(harness: Harness): Promise<PipelineRun> {
  if (harness.pipeline.getRun().status === "idle") harness.pipeline.start(PROMPT);
  for (let i = 0; i < 30; i += 1) {
    if (harness.pipeline.getRun().status !== "running") return harness.pipeline.getRun();
    await harness.step();
  }
  throw new Error("run never came to rest");
}

async function startAndStep(pipeline: Pipeline, step: Harness["step"], ticks: number) {
  pipeline.start(PROMPT);
  for (let i = 0; i < ticks; i += 1) await step();
  return pipeline.getRun();
}

/** A run that ended with this stage's task FAILED at Meshy. */
async function runFailedAt(stage: StageId, code: string | null = null): Promise<PipelineRun> {
  const id = {
    mesh: "mesh-0001",
    check: "check-0002",
    texture: "texture-0003",
    rig: "rig-0004",
    animate: "animate-0005",
  }[stage];
  const run = await runToRest(
    harnessWith({ ...HAPPY_TABLE, [read(id)]: [{ body: failed(id, `${stage} broke`, code) }] }),
  );
  if (run.stages[stage].status !== "failed") throw new Error(`seed did not fail at ${stage}`);
  return run;
}

function memoryStorage(): StorageAdapter {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

const NOT_RIGGABLE: Partial<RigCheck> = {
  riggable: false,
  animatable: false,
  animation_type: "other",
  reasons: [
    { code: "no_limbs", message: "No limbs were detected." },
    { code: "a_code_added_later", message: "The mesh has floating parts." },
  ],
};

/** Two legs too many, and Meshy has nothing to complain about. */
const QUADRUPED: Partial<RigCheck> = { animation_type: "quadruped" };

const checkAnswers = (verdict: Partial<RigCheck>): FixtureTable => ({
  ...HAPPY_TABLE,
  [read("check-0002")]: [{ body: checkSucceeded("check-0002", verdict) }],
});

// ---------------------------------------------------------------------------

describe("createEmptyRun", () => {
  it("starts idle with all five stages pending and nothing spent", () => {
    const run = createEmptyRun(PROMPT);

    expect(run.prompt).toBe(PROMPT);
    expect(run.status).toBe("idle");
    expect(Object.keys(run.stages)).toEqual(["mesh", "check", "texture", "rig", "animate"]);
    expect(run.creditsSpent).toBe(0);
    for (const stage of PIPELINE_STAGES) {
      expect(run.stages[stage]).toEqual({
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
      });
    }
  });
});

describe("pipeline happy path", () => {
  it("runs mesh → check → texture → rig → animate, one create per finished stage", async () => {
    const harness = harnessWith({
      ...HAPPY_TABLE,
      [read("mesh-0001")]: [
        { body: task("mesh-0001", "IN_PROGRESS", { progress: 40 }) },
        { body: succeeded("mesh-0001", 10) },
      ],
    });
    const { pipeline, calls, set } = harness;
    const snapshots: PipelineRun[] = [];
    pipeline.subscribe((run) => snapshots.push(run));

    pipeline.start(PROMPT);
    await pipeline.tick(); // creates the mesh task
    expect(pipeline.getRun().stages.mesh).toMatchObject({ status: "running", taskId: "mesh-0001" });

    // A tick before nextPollAt is a no-op — no extra network calls.
    set(POLL_INTERVAL_MS - TIMER_SLACK_MS - 1);
    await pipeline.tick();
    expect(calls).toHaveLength(1);

    set(POLL_INTERVAL_MS);
    await pipeline.tick();
    expect(pipeline.getRun().stages.mesh.progress).toBe(40);

    // From here each poll finishes one stage and creates the next in the same tick.
    const following = ["check", "texture", "rig", "animate"] as const;
    for (const [index, next] of following.entries()) {
      set((index + 2) * POLL_INTERVAL_MS);
      const run = await pipeline.tick();
      expect(run.stages[PIPELINE_STAGES[index]!].status).toBe("succeeded");
      expect(run.stages[next].status).toBe("running");
      expect(run.status).toBe("running");
    }

    set(6 * POLL_INTERVAL_MS);
    const run = await pipeline.tick();
    expect(run.status).toBe("succeeded");
    expect(run.completedAt).toBe(6 * POLL_INTERVAL_MS);
    expect(run.creditsSpent).toBe(TOTAL_CREDITS);
    for (const stage of PIPELINE_STAGES) {
      expect(run.stages[stage]).toMatchObject({
        status: "succeeded",
        progress: 100,
        creditCost: STAGE_CREDITS[stage],
        error: null,
        haltReason: null,
      });
      expect(run.stages[stage].startedAt).not.toBeNull();
      expect(run.stages[stage].completedAt).not.toBeNull();
    }
    expect(run.stages.animate.modelUrl).toBe("https://assets.meshy.test/animate-0005.glb");
    // The check makes a verdict, not a model.
    expect(run.stages.check.modelUrl).toBeNull();
    expect(run.stages.check.rigCheck).toEqual({
      riggable: true,
      animatable: true,
      animation_type: "biped",
      reasons: [],
    });

    // Snapshots were emitted and are copies, not live references.
    expect(snapshots.at(-1)!.status).toBe("succeeded");
    snapshots.at(-1)!.status = "failed";
    expect(pipeline.getRun().status).toBe("succeeded");
  });

  it("sends exactly the five stage requests, each chained to the right task id", async () => {
    const harness = harnessWith(HAPPY_TABLE);
    await runToRest(harness);

    const posts = harness.calls.filter((call) => call.key.startsWith("POST "));
    expect(posts.map(({ path, body }) => ({ path, body }))).toEqual([
      stageRequests.mesh(PROMPT),
      stageRequests.check("mesh-0001"),
      // Off the MESH, not the check task that ran in between.
      stageRequests.texture("mesh-0001", PROMPT),
      stageRequests.rig("texture-0003"),
      stageRequests.animate("rig-0004"),
    ]);
  });

  it("reads every stage from /openapi/v2/tasks/:id", async () => {
    const harness = harnessWith(HAPPY_TABLE);
    await runToRest(harness);

    const reads = harness.calls.filter((call) => call.key.startsWith("GET "));
    expect(reads.map((call) => call.path)).toEqual([
      "/openapi/v2/tasks/mesh-0001",
      "/openapi/v2/tasks/check-0002",
      "/openapi/v2/tasks/texture-0003",
      "/openapi/v2/tasks/rig-0004",
      "/openapi/v2/tasks/animate-0005",
    ]);
  });
});

describe("mesh gate", () => {
  /** Two meshes in the script, so a re-roll has something to get. */
  const REROLL_TABLE: FixtureTable = {
    ...HAPPY_TABLE,
    [MESH_CREATE]: [{ body: created("mesh-0001") }, { body: created("mesh-0011") }],
    [read("mesh-0011")]: [{ body: succeeded("mesh-0011", 10) }],
    [CHECK_CREATE]: [{ body: created("check-0002") }, { body: created("check-0012") }],
    [read("check-0012")]: [{ body: checkSucceeded("check-0012") }],
  };

  it("pauses once the mesh and its check are in — texture is NOT created", async () => {
    const harness = harnessWith(HAPPY_TABLE, { gateMesh: true });

    const run = await runToRest(harness);

    expect(run.status).toBe("awaiting-review");
    expect(run.stages.mesh.status).toBe("succeeded");
    expect(run.stages.check.status).toBe("succeeded");
    expect(run.stages.texture).toMatchObject({ status: "pending", taskId: null });
    expect(run.creditsSpent).toBe(GATE_CREDITS);
    expect(run.completedAt).toBeNull();
    expect(harness.creates()).toEqual([MESH_CREATE, CHECK_CREATE]);

    // Further ticks are no-ops — the gate holds until the visitor decides.
    const callCount = harness.calls.length;
    harness.set(50 * POLL_INTERVAL_MS);
    await harness.pipeline.tick();
    expect(harness.calls).toHaveLength(callCount);
    expect(harness.pipeline.getRun().status).toBe("awaiting-review");
  });

  it("does not pause between the mesh and its check", async () => {
    const { pipeline, step } = harnessWith(HAPPY_TABLE, { gateMesh: true });

    const run = await startAndStep(pipeline, step, 2);

    expect(run.status).toBe("running");
    expect(run.stages.check.taskId).toBe("check-0002");
  });

  it("approveMesh resumes at once, and the gate never re-fires", async () => {
    const harness = harnessWith(HAPPY_TABLE, { gateMesh: true });
    await runToRest(harness);

    const approved = harness.pipeline.approveMesh();
    expect(approved).toMatchObject({ status: "running", meshApproved: true, nextPollAt: null });

    await harness.pipeline.tick(); // same clock time: no waiting out the poll interval
    expect(harness.pipeline.getRun().stages.texture.taskId).toBe("texture-0003");

    const run = await runToRest(harness);
    expect(run.status).toBe("succeeded");
    expect(run.creditsSpent).toBe(TOTAL_CREDITS);
  });

  it("rerollMesh discards mesh and check but not the spend, and re-arms the gate", async () => {
    const harness = harnessWith(REROLL_TABLE, { gateMesh: true });
    await runToRest(harness);

    const rerolled = harness.pipeline.rerollMesh();

    const empty = createEmptyRun(PROMPT);
    expect(rerolled.status).toBe("running");
    expect(rerolled.stages.mesh).toEqual(empty.stages.mesh);
    expect(rerolled.stages.check).toEqual(empty.stages.check);
    // The first mesh and its check were really paid for — the total never lies.
    expect(rerolled.creditsSpent).toBe(GATE_CREDITS);

    const run = await runToRest(harness);
    expect(run.status).toBe("awaiting-review");
    expect(run.stages.mesh.taskId).toBe("mesh-0011");
    expect(run.creditsSpent).toBe(2 * GATE_CREDITS);
    // The new mesh gets its own check, not the old mesh's.
    const checks = harness.calls.filter((call) => call.key === CHECK_CREATE);
    expect(checks.map((call) => call.body)).toEqual([
      { input_task_id: "mesh-0001" },
      { input_task_id: "mesh-0011" },
    ]);

    harness.pipeline.approveMesh();
    expect((await runToRest(harness)).creditsSpent).toBe(TOTAL_CREDITS + GATE_CREDITS);
  });

  it("counts every re-roll, not only the last", async () => {
    const harness = harnessWith(REROLL_TABLE, { gateMesh: true });
    for (let rolls = 1; rolls <= 3; rolls += 1) {
      expect((await runToRest(harness)).creditsSpent).toBe(rolls * GATE_CREDITS);
      harness.pipeline.rerollMesh();
    }
  });

  it("approveMesh and rerollMesh throw when the run is not at the gate", () => {
    const { pipeline } = harnessWith(HAPPY_TABLE, { gateMesh: true });
    pipeline.start(PROMPT);

    expect(() => pipeline.approveMesh()).toThrow(/awaiting-review/);
    expect(() => pipeline.rerollMesh()).toThrow(/awaiting-review/);
  });

  it.each([
    ["can't be rigged", NOT_RIGGABLE],
    ["is a quadruped", QUADRUPED],
    ["can be rigged but not animated", { animatable: false }],
  ])("holds a mesh that %s at the gate: approve throws, re-roll works", async (_label, verdict) => {
    const harness = harnessWith(
      {
        ...REROLL_TABLE,
        [read("check-0002")]: [{ body: checkSucceeded("check-0002", verdict) }],
      },
      { gateMesh: true },
    );

    // A "no" is the visitor's to act on, so the run is paused, not failed.
    const held = await runToRest(harness);
    expect(held.status).toBe("awaiting-review");
    expect(held.stages.check).toMatchObject({ status: "succeeded", error: null });
    expect(held.stages.check.rigCheck).toMatchObject(verdict);

    expect(() => harness.pipeline.approveMesh()).toThrow(/rig check/);
    expect(harness.pipeline.getRun()).toEqual(held); // a refused approval changes nothing

    harness.pipeline.rerollMesh();
    expect((await runToRest(harness)).stages.check.rigCheck?.riggable).toBe(true);
    expect(harness.pipeline.approveMesh().status).toBe("running");
    expect(harness.creates()).not.toContain(TEXTURE_CREATE); // nothing past the gate was bought
  });

  it("an ungated machine (Node runners) never pauses", async () => {
    const statuses = new Set<string>();
    const harness = harnessWith(HAPPY_TABLE);
    harness.pipeline.subscribe((run) => statuses.add(run.status));

    await runToRest(harness);

    expect([...statuses]).toEqual(["running", "succeeded"]);
  });
});

describe("rig check verdict, ungated", () => {
  it("fails the run at check with Meshy's reasons, before any texture spend", async () => {
    const harness = harnessWith(checkAnswers(NOT_RIGGABLE));

    const run = await runToRest(harness);

    expect(run.status).toBe("failed");
    expect(run.completedAt).not.toBeNull();
    expect(run.stages.check).toMatchObject({
      status: "failed",
      error: "No limbs were detected. The mesh has floating parts.",
      haltReason: null,
      creditCost: 1, // the check itself worked, so it isn't refunded
      rigCheck: NOT_RIGGABLE,
    });
    expect(run.creditsSpent).toBe(GATE_CREDITS);
    expect(harness.creates()).toEqual([MESH_CREATE, CHECK_CREATE]);
  });

  it("explains a quadruped itself — Meshy gives no reasons for one", async () => {
    const run = await runToRest(harnessWith(checkAnswers(QUADRUPED)));

    expect(run.status).toBe("failed");
    expect(run.stages.check.error).toMatch(/quadruped/);
    expect(run.stages.check.error).toMatch(/biped/);
  });

  it("retry starts over from the mesh and keeps the 11 credits counted", async () => {
    const halted = await runToRest(harnessWith(checkAnswers(NOT_RIGGABLE)));

    const retried = retryFailedStage(halted);

    const empty = createEmptyRun(PROMPT);
    expect(retried.status).toBe("running");
    expect(retried.stages).toEqual(empty.stages);
    expect(retried.creditsSpent).toBe(GATE_CREDITS);
    expect(halted.stages.check.status).toBe("failed"); // pure

    const second = harnessWith(HAPPY_TABLE, { run: retried });
    const run = await runToRest(second);
    expect(second.creates()[0]).toBe(MESH_CREATE);
    expect(run.status).toBe("succeeded");
    expect(run.creditsSpent).toBe(GATE_CREDITS + TOTAL_CREDITS);
  });
});

describe("rig check task that FAILED", () => {
  it.each([true, false])("fails the run with no verdict (gateMesh: %s)", async (gateMesh) => {
    const harness = harnessWith(
      {
        ...HAPPY_TABLE,
        [read("check-0002")]: [{ body: failed("check-0002", "check crashed", "internal_error") }],
      },
      { gateMesh },
    );

    const run = await runToRest(harness);

    expect(run.status).toBe("failed");
    expect(run.stages.check).toMatchObject({
      error: "check crashed",
      errorCode: "internal_error",
      rigCheck: null,
    });
    expect(run.creditsSpent).toBe(STAGE_CREDITS.mesh);
  });

  it("retry re-runs only the check — the mesh was never judged", async () => {
    const retried = retryFailedStage(await runFailedAt("check"));
    expect(retried.stages.mesh).toMatchObject({ status: "succeeded", taskId: "mesh-0001" });
    expect(retried.stages.check).toEqual(createEmptyRun(PROMPT).stages.check);

    const second = harnessWith(HAPPY_TABLE, { run: retried });
    const run = await runToRest(second);

    expect(second.creates()).toEqual([CHECK_CREATE, TEXTURE_CREATE, RIG_CREATE, ANIMATE_CREATE]);
    expect(second.calls[0]!.body).toEqual({ input_task_id: "mesh-0001" });
    expect(run.creditsSpent).toBe(TOTAL_CREDITS);
  });
});

describe("isPlayable and describeRigCheck", () => {
  const verdict = (overrides: Partial<RigCheck>): RigCheck => ({
    riggable: true,
    animatable: true,
    animation_type: "biped",
    reasons: [],
    ...overrides,
  });

  it("only a riggable, animatable biped is playable", () => {
    expect(isPlayable(verdict({}))).toBe(true);
    expect(isPlayable(verdict({ riggable: false }))).toBe(false);
    expect(isPlayable(verdict({ animatable: false }))).toBe(false);
    expect(isPlayable(verdict({ animation_type: "quadruped" }))).toBe(false);
    expect(isPlayable(verdict({ animation_type: "other" }))).toBe(false);
  });

  it("prefers Meshy's reasons, unknown codes included", () => {
    expect(describeRigCheck(verdict(NOT_RIGGABLE))).toBe(
      "No limbs were detected. The mesh has floating parts.",
    );
  });

  it("still says something when Meshy gives no reasons", () => {
    expect(describeRigCheck(verdict({ animation_type: "quadruped" }))).toMatch(/quadruped/);
    expect(describeRigCheck(verdict({ riggable: false }))).toBe("Meshy can't rig this mesh.");
  });
});

describe("missing and null task fields", () => {
  it.each([
    ["output is null", { output: null }],
    ["output is empty", { output: {} }],
    ["its fields are null", { output: { model_urls: null, thumbnail_url: null } }],
  ])("a mesh succeeds with null URLs when %s", async (_label, extras) => {
    const { pipeline, step } = harnessWith({
      ...HAPPY_TABLE,
      [read("mesh-0001")]: [{ body: task("mesh-0001", "SUCCEEDED", extras) }],
    });

    const run = await startAndStep(pipeline, step, 2);

    expect(run.stages.mesh).toMatchObject({
      status: "succeeded",
      modelUrl: null,
      thumbnailUrl: null,
      creditCost: STAGE_CREDITS.mesh, // consumed_credits is null: the published price stands in
    });
  });

  it("a finished check with no output counts as a no, never as a pass", async () => {
    const run = await runToRest(
      harnessWith({
        ...HAPPY_TABLE,
        [read("check-0002")]: [
          { body: task("check-0002", "SUCCEEDED", { consumed_credits: 1, output: null }) },
        ],
      }),
    );

    expect(run.status).toBe("failed");
    expect(run.stages.check.rigCheck).toEqual({
      riggable: false,
      animatable: false,
      animation_type: "other",
      reasons: [],
    });
    expect(run.stages.check.error).toBe("Meshy can't rig this mesh.");
  });

  it("a FAILED task with no task_error still names what happened, and costs nothing", async () => {
    const run = await runToRest(
      harnessWith({
        ...HAPPY_TABLE,
        [read("mesh-0001")]: [{ body: { id: "mesh-0001", status: "FAILED", progress: 0 } }],
      }),
    );

    expect(run.stages.mesh).toMatchObject({
      status: "failed",
      error: "task FAILED",
      errorCode: null,
      creditCost: 0,
    });
  });
});

describe("asset URLs", () => {
  const storedFrom = async (output: NonNullable<ReturnType<typeof task>["output"]>) => {
    const { pipeline, step } = harnessWith({
      ...HAPPY_TABLE,
      [read("mesh-0001")]: [
        { body: task("mesh-0001", "SUCCEEDED", { consumed_credits: 5, output }) },
      ],
    });
    return (await startAndStep(pipeline, step, 2)).stages.mesh;
  };

  it("stores the raw signed URL untouched — Node callers (pregen) fetch it directly", async () => {
    const signed =
      "https://assets.meshy.ai/uid/tasks/mesh-0001/output/model.glb?Expires=1&Signature=s__&Key-Pair-Id=K1";

    expect((await storedFrom({ model_urls: { glb: signed } })).modelUrl).toBe(signed);
  });

  it("stores the task's thumbnail_url — the rail renders it instead of loading the mesh", async () => {
    const thumb = "https://assets.meshy.ai/uid/tasks/mesh-0001/output/preview.png?Expires=1";

    // Raw URL, like modelUrl — <img> needs no CORS; state stays isomorphic.
    expect((await storedFrom({ thumbnail_url: thumb })).thumbnailUrl).toBe(thumb);
  });
});

describe("queue position (preceding_tasks)", () => {
  it("mirrors the position while PENDING, then drops to null at 0 and once moving", async () => {
    const pending = (preceding_tasks: number): FixtureEntry => ({
      body: task("mesh-0001", "PENDING", { preceding_tasks }),
    });
    const { pipeline, step } = harnessWith({
      ...HAPPY_TABLE,
      [read("mesh-0001")]: [
        pending(477),
        pending(1),
        pending(0),
        pending(3),
        { body: task("mesh-0001", "IN_PROGRESS", { progress: 12 }) },
      ],
    });
    const positions: (number | null)[] = [];

    pipeline.start(PROMPT);
    await step(); // creates the mesh task
    for (let i = 0; i < 5; i += 1) {
      positions.push((await step()).stages.mesh.precedingTasks);
    }

    // 1 is "you're next"; 0 means it left the queue, so there is no position to show.
    expect(positions).toEqual([477, 1, null, 3, null]);
  });
});

describe("stage failure", () => {
  it("halts the run, surfaces task_error verbatim, and preserves upstream results", async () => {
    const harness = harnessWith({
      ...HAPPY_TABLE,
      [read("texture-0003")]: [
        { body: failed("texture-0003", "texture generation failed", "internal_error") },
      ],
    });

    const run = await runToRest(harness);

    expect(run.status).toBe("failed");
    expect(run.stages.texture).toMatchObject({
      status: "failed",
      error: "texture generation failed",
      errorCode: "internal_error",
      haltReason: null,
      creditCost: 0, // auto-refund
    });
    expect(run.creditsSpent).toBe(GATE_CREDITS);
    // Upstream results stay reusable for a retry.
    expect(run.stages.mesh).toMatchObject({ status: "succeeded", taskId: "mesh-0001" });
    expect(run.stages.mesh.modelUrl).not.toBeNull();
    // Downstream never started.
    expect(run.stages.rig.status).toBe("pending");

    // A halted run makes no further network calls.
    const callCount = harness.calls.length;
    harness.set(100 * POLL_INTERVAL_MS);
    await harness.pipeline.tick();
    expect(harness.calls).toHaveLength(callCount);
  });

  it("treats CANCELED like a failure", async () => {
    const run = await runToRest(
      harnessWith({
        ...HAPPY_TABLE,
        [read("rig-0004")]: [{ body: task("rig-0004", "CANCELED", { consumed_credits: 0 }) }],
      }),
    );

    expect(run.status).toBe("failed");
    expect(run.stages.rig).toMatchObject({ status: "failed", error: "task CANCELED" });
  });
});

describe("persistent poll failure", () => {
  const dead: FixtureEntry = { error: new MeshyApiError(404, "not_found", "Task not found") };
  const flaky: FixtureEntry = { error: new MeshyApiError(500, null, "upstream hiccup") };
  const times = (count: number, entry: FixtureEntry) => Array.from({ length: count }, () => entry);

  it("fails the run after MAX_CONSECUTIVE_TICK_FAILURES so terminal affordances appear", async () => {
    // A resumed run whose task ids no longer exist (e.g. abandoned >3 days)
    // 404s on every poll, forever. Without a cap the UI polls eternally with
    // no retry and no start-over — bricked until localStorage is hand-cleared.
    const { pipeline, step, set, calls } = harnessWith({
      ...HAPPY_TABLE,
      [read("mesh-0001")]: [dead],
    });
    await startAndStep(pipeline, step, 1);

    // Failures below the cap surface to the store as transient tickErrors.
    for (let i = 1; i < MAX_CONSECUTIVE_TICK_FAILURES; i += 1) {
      await expect(step()).rejects.toThrow("Task not found");
      expect(pipeline.getRun().status).toBe("running");
    }
    const run = await step(); // the cap converts the failure to a halt

    expect(run.status).toBe("failed");
    expect(run.completedAt).not.toBeNull();
    // The halt is OUR give-up, not Meshy's task_error — it lives in its own
    // field so the panel never passes our prose off as API output.
    expect(run.stages.mesh).toMatchObject({ status: "failed", error: null, errorCode: null });
    expect(run.stages.mesh.haltReason).toContain("Task not found");

    // Terminal: further ticks no-op instead of polling forever.
    const callCount = calls.length;
    set(100 * POLL_INTERVAL_MS);
    expect((await pipeline.tick()).status).toBe("failed");
    expect(calls).toHaveLength(callCount);
  });

  it("retrying a halted stage re-polls the same task — no re-create, no re-spend", async () => {
    const first = harnessWith({ ...HAPPY_TABLE, [read("mesh-0001")]: [dead] });
    await startAndStep(first.pipeline, first.step, 1);
    for (let i = 0; i < MAX_CONSECUTIVE_TICK_FAILURES; i += 1) {
      await first.step().catch(() => undefined);
    }

    const revived = retryFailedStage(first.pipeline.getRun());

    // The task id is kept: this is "check again", not "retry — N credits".
    expect(revived.status).toBe("running");
    expect(revived.stages.mesh).toMatchObject({
      status: "running",
      taskId: "mesh-0001",
      haltReason: null,
      completedAt: null,
    });

    // The task turns out to be alive: the run finishes without a second mesh.
    const second = harnessWith(HAPPY_TABLE, { run: revived });
    const run = await runToRest(second);
    expect(run.status).toBe("succeeded");
    expect(second.creates()).not.toContain(MESH_CREATE);
    expect(run.creditsSpent).toBe(TOTAL_CREDITS);
  });

  it("a halt before the create went through retries the create — there is no task to re-poll", async () => {
    const first = harnessWith({ ...HAPPY_TABLE, [MESH_CREATE]: [flaky] });
    first.pipeline.start(PROMPT);
    for (let i = 0; i < MAX_CONSECUTIVE_TICK_FAILURES; i += 1) {
      await first.step().catch(() => undefined);
    }
    const halted = first.pipeline.getRun();
    expect(halted.stages.mesh).toMatchObject({ status: "failed", taskId: null });

    const revived = retryFailedStage(halted);

    expect(revived.stages.mesh).toEqual(createEmptyRun(PROMPT).stages.mesh);
    const second = harnessWith(HAPPY_TABLE, { run: revived });
    expect((await runToRest(second)).status).toBe("succeeded");
  });

  it("a successful poll resets the failure count", async () => {
    const almost = MAX_CONSECUTIVE_TICK_FAILURES - 1;
    const { pipeline, step } = harnessWith({
      ...HAPPY_TABLE,
      [read("mesh-0001")]: [
        ...times(almost, flaky),
        { body: task("mesh-0001", "IN_PROGRESS", { progress: 10 }) },
        ...times(almost, flaky),
      ],
    });
    await startAndStep(pipeline, step, 1);

    for (let i = 0; i < almost; i += 1) await expect(step()).rejects.toThrow("upstream hiccup");
    await step(); // success — counter back to zero
    for (let i = 0; i < almost; i += 1) await expect(step()).rejects.toThrow("upstream hiccup");

    expect(pipeline.getRun().status).toBe("running");
  });

  it("a 429 resets the failure count too — throttled means the API is alive", async () => {
    const almost = MAX_CONSECUTIVE_TICK_FAILURES - 1;
    const { pipeline, step } = harnessWith({
      ...HAPPY_TABLE,
      [read("mesh-0001")]: [
        ...times(almost, flaky),
        { error: new RateLimitExceededError("slow down") },
        ...times(almost, flaky),
      ],
    });
    await startAndStep(pipeline, step, 1);

    for (let i = 0; i < 2 * almost + 1; i += 1) await step().catch(() => undefined);

    expect(pipeline.getRun().status).toBe("running");
  });
});

describe("rate_limit_exceeded", () => {
  const throttled = (retryAfterMs: number | null = null): FixtureEntry => ({
    error: new RateLimitExceededError("slow down", retryAfterMs),
  });

  /** The back-off after each of a series of throttled mesh polls. */
  async function backoffs(entries: FixtureEntry[]): Promise<(number | null)[]> {
    const { pipeline, step } = harnessWith({ ...HAPPY_TABLE, [read("mesh-0001")]: entries });
    await startAndStep(pipeline, step, 1);
    const seen: (number | null)[] = [];
    for (let i = 0; i < entries.length; i += 1) seen.push((await step()).rateLimitBackoffMs);
    return seen;
  }

  it("backs off, stays quiet inside the window, and recovers when throttling stops", async () => {
    const { pipeline, calls, set } = harnessWith({
      ...HAPPY_TABLE,
      [read("mesh-0001")]: [throttled(), { body: succeeded("mesh-0001", 10) }],
    });
    pipeline.start(PROMPT);
    await pipeline.tick(); // creates the mesh task

    set(POLL_INTERVAL_MS);
    await pipeline.tick();
    const due = POLL_INTERVAL_MS + RATE_LIMIT_BASE_BACKOFF_MS;
    expect(pipeline.getRun()).toMatchObject({
      status: "running",
      rateLimitBackoffMs: RATE_LIMIT_BASE_BACKOFF_MS,
      nextPollAt: due,
    });

    const callCount = calls.length;
    set(due - 1);
    await pipeline.tick();
    expect(calls).toHaveLength(callCount);

    set(due);
    const run = await pipeline.tick();
    expect(run.stages.mesh.status).toBe("succeeded");
    expect(run.rateLimitBackoffMs).toBeNull();
    expect(run.nextPollAt).toBe(due + POLL_INTERVAL_MS - TIMER_SLACK_MS);
  });

  it("doubles per consecutive throttle up to the cap", async () => {
    expect(await backoffs(Array.from({ length: 5 }, () => throttled()))).toEqual([
      8_000,
      16_000,
      32_000,
      RATE_LIMIT_MAX_BACKOFF_MS,
      RATE_LIMIT_MAX_BACKOFF_MS,
    ]);
  });

  it("waits out a Retry-After longer than its own back-off, past the cap if asked", async () => {
    expect(await backoffs([throttled(20_000)])).toEqual([20_000]);
    expect(await backoffs([throttled(90_000)])).toEqual([90_000]);
  });

  it("never lets a shorter Retry-After speed it up", async () => {
    expect(await backoffs([throttled(1_000), throttled(1_000), throttled(0)])).toEqual([
      8_000,
      16_000,
      32_000,
    ]);
  });

  it("a throttled create loses nothing: the finished stage stays finished", async () => {
    const harness = harnessWith({
      ...HAPPY_TABLE,
      [CHECK_CREATE]: [throttled(), { body: created("check-0002") }],
    });

    const run = await startAndStep(harness.pipeline, harness.step, 2);
    expect(run.stages.mesh.status).toBe("succeeded");
    expect(run.stages.check).toMatchObject({ status: "pending", taskId: null });
    expect(run.creditsSpent).toBe(10);

    await harness.step();
    expect(harness.pipeline.getRun().stages.check.taskId).toBe("check-0002");
    expect(harness.creates()).toEqual([MESH_CREATE, CHECK_CREATE, CHECK_CREATE]);
    // The mesh was polled once; a finished stage is never read again.
    expect(harness.calls.filter((call) => call.path.endsWith("mesh-0001"))).toHaveLength(1);
  });
});

describe("task limit reached", () => {
  it.each(["pending_task_limit_reached", "concurrent_task_limit_reached"])(
    "%s keeps polling at normal cadence with waitingForQueue set until a slot frees",
    async (code) => {
      const { pipeline, step } = harnessWith({
        ...HAPPY_TABLE,
        [MESH_CREATE]: [
          { error: new TaskLimitReachedError("queue full", code) },
          { body: created("mesh-0001") },
        ],
      });

      // No free slot: no task created, but the run keeps waiting — not failed.
      const waiting = await startAndStep(pipeline, step, 1);
      expect(waiting).toMatchObject({
        status: "running",
        waitingForQueue: true,
        rateLimitBackoffMs: null,
        nextPollAt: POLL_INTERVAL_MS - TIMER_SLACK_MS, // normal cadence, not back-off
      });
      expect(waiting.stages.mesh.taskId).toBeNull();

      // A slot frees → create succeeds, flag clears.
      const run = await step();
      expect(run.waitingForQueue).toBe(false);
      expect(run.stages.mesh).toMatchObject({ status: "running", taskId: "mesh-0001" });
    },
  );

  it("waits as long as it takes — a full queue never counts toward giving up", async () => {
    const { pipeline, step } = harnessWith({
      ...HAPPY_TABLE,
      [MESH_CREATE]: [{ error: new TaskLimitReachedError("queue full") }],
    });

    const run = await startAndStep(pipeline, step, 4 * MAX_CONSECUTIVE_TICK_FAILURES);

    expect(run).toMatchObject({ status: "running", waitingForQueue: true });
  });
});

describe("429 flag hygiene", () => {
  const queueFull: FixtureEntry = { error: new TaskLimitReachedError("queue full") };
  const slowDown: FixtureEntry = { error: new RateLimitExceededError("slow down") };

  it("a rate-limit tick clears waitingForQueue — the flavors are mutually exclusive", async () => {
    const { pipeline, step } = harnessWith({ [MESH_CREATE]: [queueFull, slowDown] });
    expect((await startAndStep(pipeline, step, 1)).waitingForQueue).toBe(true);

    expect(await step()).toMatchObject({
      waitingForQueue: false,
      rateLimitBackoffMs: RATE_LIMIT_BASE_BACKOFF_MS,
    });
  });

  it("a queue-full tick clears the rate-limit backoff", async () => {
    const { pipeline, step } = harnessWith({ [MESH_CREATE]: [slowDown, queueFull] });
    expect((await startAndStep(pipeline, step, 1)).rateLimitBackoffMs).toBe(
      RATE_LIMIT_BASE_BACKOFF_MS,
    );

    expect(await step()).toMatchObject({ waitingForQueue: true, rateLimitBackoffMs: null });
  });
});

describe("resume from storage", () => {
  const roundTrip = (run: PipelineRun): PipelineRun => {
    const storage = memoryStorage();
    saveRun(storage, run);
    return loadRun(storage)!;
  };

  it("completes a mid-pipeline run without re-running earlier stages", async () => {
    const first = harnessWith(HAPPY_TABLE);
    const saved = await startAndStep(first.pipeline, first.step, 4); // rig just created
    expect(saved.stages.rig.status).toBe("running");

    const second = harnessWith(HAPPY_TABLE, { run: roundTrip(saved), at: 60 * 60_000 });
    const run = await runToRest(second);

    expect(run.status).toBe("succeeded");
    expect(second.creates()).toEqual([ANIMATE_CREATE]);
    expect(second.calls[0]!.path).toBe(`${TASKS_PATH}/rig-0004`);
    expect(run.creditsSpent).toBe(TOTAL_CREDITS);
    expect(run.prompt).toBe(PROMPT);
  });

  it("comes back to the gate still paused, and can still be approved", async () => {
    const saved = await runToRest(harnessWith(HAPPY_TABLE, { gateMesh: true }));

    const second = harnessWith(HAPPY_TABLE, { run: roundTrip(saved), gateMesh: true });
    await second.pipeline.tick();
    expect(second.calls).toHaveLength(0);
    expect(second.pipeline.getRun().status).toBe("awaiting-review");

    second.pipeline.approveMesh();
    expect((await runToRest(second)).status).toBe("succeeded");
  });

  it("remembers the approval: a run saved after the gate doesn't stop there again", async () => {
    const first = harnessWith(HAPPY_TABLE, { gateMesh: true });
    await runToRest(first);
    const saved = first.pipeline.approveMesh(); // saved before texture was created

    const second = harnessWith(HAPPY_TABLE, { run: roundTrip(saved), gateMesh: true });

    expect((await runToRest(second)).status).toBe("succeeded");
  });
});

describe("retryFailedStage", () => {
  it("resets only the failed stage and revives the run, without mutating the input", async () => {
    const halted = await runFailedAt("rig", "pose_estimation_failed");
    const before = structuredClone(halted);

    const retried = retryFailedStage(halted);

    expect(retried.stages.rig).toEqual(createEmptyRun(PROMPT).stages.rig);
    // Upstream stages keep their results and task ids — nothing re-spends.
    for (const stage of ["mesh", "check", "texture"] as const) {
      expect(retried.stages[stage]).toEqual(halted.stages[stage]);
    }
    expect(retried).toMatchObject({
      status: "running",
      completedAt: null,
      nextPollAt: null, // polls immediately
      waitingForQueue: false,
      rateLimitBackoffMs: null,
      creditsSpent: 21,
    });
    expect(halted).toEqual(before);
  });

  it.each([
    ["mesh", [MESH_CREATE, CHECK_CREATE, TEXTURE_CREATE, RIG_CREATE, ANIMATE_CREATE]],
    ["texture", [TEXTURE_CREATE, RIG_CREATE, ANIMATE_CREATE]],
    ["rig", [RIG_CREATE, ANIMATE_CREATE]],
    ["animate", [ANIMATE_CREATE]],
  ] as const)("a failed %s resumes there, chained to the ids it kept", async (stage, creates) => {
    const halted = await runFailedAt(stage);
    const harness = harnessWith(HAPPY_TABLE, { run: retryFailedStage(halted) });

    const run = await runToRest(harness);

    expect(run.status).toBe("succeeded");
    expect(harness.creates()).toEqual(creates);
    expect(run.creditsSpent).toBe(TOTAL_CREDITS); // the failed try was refunded
  });

  it("does not ask for the mesh again when a gated run fails past the gate", async () => {
    const first = harnessWith(
      { ...HAPPY_TABLE, [read("texture-0003")]: [{ body: failed("texture-0003", "broke") }] },
      { gateMesh: true },
    );
    await runToRest(first);
    first.pipeline.approveMesh();
    const halted = await runToRest(first);
    expect(halted.stages.texture.status).toBe("failed");

    const second = harnessWith(HAPPY_TABLE, { run: retryFailedStage(halted), gateMesh: true });

    expect((await runToRest(second)).status).toBe("succeeded");
  });

  it("throws when the run has no failed stage", () => {
    expect(() => retryFailedStage(createEmptyRun(PROMPT))).toThrow(/no failed stage/);
  });

  it("keeps credits counted when a failed task really consumed some", async () => {
    const halted = await runToRest(
      harnessWith({
        ...HAPPY_TABLE,
        // No auto-refund this time: Meshy reports 2 credits consumed.
        [read("texture-0003")]: [
          { body: { ...failed("texture-0003", "texture broke"), consumed_credits: 2 } },
        ],
      }),
    );
    expect(halted.creditsSpent).toBe(GATE_CREDITS + 2);

    const revived = retryFailedStage(halted);
    expect(revived.creditsSpent).toBe(GATE_CREDITS + 2);

    // ...and still counted once the second attempt lands.
    const finished = await runToRest(
      harnessWith(
        { ...HAPPY_TABLE, [TEXTURE_CREATE]: [{ body: created("texture-0009") }],
          [read("texture-0009")]: [{ body: succeeded("texture-0009", 10) }] },
        { run: revived, at: 1_000_000 },
      ),
    );
    expect(finished.status).toBe("succeeded");
    expect(finished.creditsSpent).toBe(TOTAL_CREDITS + 2);
  });
});

describe("cadence against a real timer", () => {
  it("polls on every beat, however long the request took and even if the timer fires a hair early", async () => {
    let t = 0;
    const { transport, calls } = makeFixtureTransport({
      [MESH_CREATE]: [{ body: created("mesh-0001") }],
      [read("mesh-0001")]: Array.from({ length: 5 }, () => ({ body: task("mesh-0001", "IN_PROGRESS") })),
    });
    const pipeline = createPipeline({
      client: createMeshyClient(async (path, init) => {
        t += 400; // network latency
        return transport(path, init);
      }),
      clock: { now: () => t },
    });
    pipeline.start(PROMPT);
    for (let beat = 0; beat <= 5; beat += 1) {
      t = beat * POLL_INTERVAL_MS - (beat % 2) * 4;
      await pipeline.tick();
    }
    expect(calls).toHaveLength(6); // the create, then one poll per beat
  });
});

describe("refused creates", () => {
  it.each([
    [400, "parameter_invalid"],
    [402, "insufficient_credits"],
    [403, "moderation_blocked"],
    [404, "input_task_unsupported"],
    [422, "input_file_invalid"],
  ])("a %i halts at once with Meshy's words and code, and charges nothing", async (status, code) => {
    const harness = harnessWith({
      ...HAPPY_TABLE,
      [TEXTURE_CREATE]: [{ error: new MeshyApiError(status, code, "Meshy says no") }],
    });
    const run = await runToRest(harness);

    expect(run.status).toBe("failed");
    expect(run.stages.texture).toMatchObject({
      status: "failed", taskId: null, error: "Meshy says no", errorCode: code, creditCost: 0, haltReason: null,
    });
    expect(run.creditsSpent).toBe(GATE_CREDITS);
    expect(harness.creates().filter((key) => key === TEXTURE_CREATE)).toHaveLength(1);
  });

  it("an input Meshy deleted restarts from a new mesh, and the old credits stay counted", async () => {
    const run = await runToRest(
      harnessWith({
        ...HAPPY_TABLE,
        [RIG_CREATE]: [{ error: new MeshyApiError(404, "input_task_expired", "Files expired") }],
      }),
    );
    expect(run.status).toBe("failed");

    const revived = retryFailedStage(run);
    for (const stage of PIPELINE_STAGES) {
      expect(revived.stages[stage]).toMatchObject({ status: "pending", taskId: null });
    }
    expect(revived.meshApproved).toBe(false); // it's a new mesh; ask again
    expect(revived.creditsSpent).toBe(GATE_CREDITS + STAGE_CREDITS.texture);
  });

  it("a 403 while polling a live task is not a refusal — the task may still finish", async () => {
    const harness = harnessWith({
      ...HAPPY_TABLE,
      [read("mesh-0001")]: [
        { error: new MeshyApiError(403, null, "edge hiccup") },
        { body: succeeded("mesh-0001", 10) },
      ],
    });
    harness.pipeline.start(PROMPT);
    await harness.step();
    await expect(harness.step()).rejects.toThrow("edge hiccup");
    expect(harness.pipeline.getRun().status).toBe("running");
  });
});
