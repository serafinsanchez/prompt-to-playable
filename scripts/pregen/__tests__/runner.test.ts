import { describe, expect, it } from "vitest";

import {
  ANIMATIONS_PATH,
  createMeshyClient,
  RETEXTURE_PATH,
  RIG_CHECK_PATH,
  RIGGING_PATH,
  TASKS_PATH,
  TEXT_TO_3D_PATH,
} from "../../../lib/meshy/client";
import {
  animationSucceeded,
  checkSucceeded,
  created,
  failed,
  makeFixtureTransport,
  rigSucceeded,
  succeeded,
  task,
  type FixtureTable,
} from "../../../lib/meshy/__tests__/fixtures";
import { createEmptyRun, MAX_CONSECUTIVE_TICK_FAILURES } from "../../../lib/meshy/pipeline";
import type { PipelineRun } from "../../../lib/meshy/types";
import { generateCharacter, type RunnerDeps } from "../runner";

const SPEC = { slug: "knight", prompt: "a brave knight" };

/** Fixture table for the whole five-stage graph succeeding. */
function happyTable(): FixtureTable {
  return {
    [`POST ${TEXT_TO_3D_PATH}`]: [{ body: created("mesh-0001") }],
    [`POST ${RIG_CHECK_PATH}`]: [{ body: created("check-0002") }],
    [`POST ${RETEXTURE_PATH}`]: [{ body: created("texture-0003") }],
    [`POST ${RIGGING_PATH}`]: [{ body: created("rigging-0004") }],
    [`POST ${ANIMATIONS_PATH}`]: [{ body: created("animate-0005") }],
    [`GET ${TASKS_PATH}/mesh-0001`]: [
      { body: task("mesh-0001", "IN_PROGRESS", { progress: 40 }) },
      { body: succeeded("mesh-0001", 5) },
    ],
    [`GET ${TASKS_PATH}/check-0002`]: [{ body: checkSucceeded("check-0002") }],
    [`GET ${TASKS_PATH}/texture-0003`]: [{ body: succeeded("texture-0003", 10) }],
    [`GET ${TASKS_PATH}/rigging-0004`]: [{ body: rigSucceeded("rigging-0004", 5) }],
    [`GET ${TASKS_PATH}/animate-0005`]: [{ body: animationSucceeded("animate-0005", 15) }],
  };
}

/** Deps wired to the fixture transport: fake clock, fake downloads, in-memory state. */
function testDeps(table: FixtureTable, stored: PipelineRun | null = null) {
  const { transport, calls } = makeFixtureTransport(table);
  let t = 0;
  const saved: PipelineRun[] = [];
  const fetched: string[] = [];
  const deps: RunnerDeps = {
    client: createMeshyClient(transport),
    clock: { now: () => t },
    sleep: (ms) => {
      t += ms;
      return Promise.resolve();
    },
    fetchGlb: (url) => {
      fetched.push(url);
      return Promise.resolve(new TextEncoder().encode(url));
    },
    loadRun: () => stored,
    saveRun: (_slug, run) => {
      saved.push(run);
    },
    log: () => undefined,
  };
  const creates = () => calls.filter((call) => call.key.startsWith("POST")).map((call) => call.path);
  return { deps, calls, creates, saved, fetched };
}

/** Run until it fails; hand back the last snapshot saved, as a later attempt would load it. */
async function failOnce(table: FixtureTable): Promise<PipelineRun> {
  const { deps, saved } = testDeps(table);
  await expect(generateCharacter(SPEC, deps)).rejects.toThrow();
  return saved[saved.length - 1];
}

describe("generateCharacter happy path", () => {
  it("drives the state machine to success and downloads the rig and the one animate GLB", async () => {
    const { deps, saved, fetched } = testDeps(happyTable());

    const result = await generateCharacter(SPEC, deps);

    expect(result.run.status).toBe("succeeded");
    expect(result.run.creditsSpent).toBe(36);
    expect(fetched).toEqual([
      "https://assets.meshy.test/rigging-0004.glb",
      "https://assets.meshy.test/animate-0005.glb",
    ]);
    expect(new TextDecoder().decode(result.rig)).toContain("rigging-0004");
    expect(new TextDecoder().decode(result.clips)).toContain("animate-0005");
    // Resumability: the snapshot was persisted after every tick, ending terminal.
    expect(saved[saved.length - 1].status).toBe("succeeded");
    expect(saved[saved.length - 1].stages.mesh.taskId).toBe("mesh-0001");
  });

  it("hands fetchGlb absolute URLs — Node fetch has no base URL", async () => {
    // The browser proxies assets.meshy.ai URLs same-origin (lib/meshy/assets.ts);
    // that rewrite must never leak into the isomorphic pipeline state this
    // Node runner downloads from (ARCHITECTURE §3 module table).
    const signed =
      "https://assets.meshy.ai/uid/tasks/rigging-0004/output/model.glb?Expires=1&Signature=s__&Key-Pair-Id=K1";
    const table = happyTable();
    table[`GET ${TASKS_PATH}/rigging-0004`] = [
      {
        body: task("rigging-0004", "SUCCEEDED", {
          consumed_credits: 5,
          output: { rigged_character_glb_url: signed },
        }),
      },
    ];
    const { deps, fetched } = testDeps(table);

    await generateCharacter(SPEC, deps);

    expect(fetched[0]).toBe(signed);
  });
});

describe("generateCharacter resume", () => {
  it("resumes a stored run without re-creating paid tasks", async () => {
    // Stored state: everything up to the rig is paid for, animate is pending.
    const stored = createEmptyRun(SPEC.prompt);
    stored.status = "running";
    stored.startedAt = 0;
    const paid = [
      ["mesh", "mesh-0001", 5],
      ["check", "check-0002", 1],
      ["texture", "texture-0003", 10],
      ["rig", "rigging-0004", 5],
    ] as const;
    for (const [stage, taskId, credits] of paid) {
      Object.assign(stored.stages[stage], {
        status: "succeeded",
        taskId,
        progress: 100,
        creditCost: credits,
        modelUrl: stage === "check" ? null : `https://assets.meshy.test/${taskId}.glb`,
        startedAt: 0,
        completedAt: 1,
      });
    }

    const { deps, creates, fetched } = testDeps(happyTable(), stored);
    const result = await generateCharacter(SPEC, deps);

    expect(result.run.status).toBe("succeeded");
    expect(creates()).toEqual([ANIMATIONS_PATH]);
    // The rig GLB is re-fetched from the stored URL (still within its 3 days).
    expect(fetched).toContain("https://assets.meshy.test/rigging-0004.glb");
  });

  it("ignores a stored run whose prompt no longer matches the curated list", async () => {
    const stored = createEmptyRun("an older prompt");
    stored.status = "running";

    const { deps, calls } = testDeps(happyTable(), stored);
    const result = await generateCharacter(SPEC, deps);

    expect(result.run.prompt).toBe(SPEC.prompt);
    expect(result.run.status).toBe("succeeded");
    expect(calls[0].path).toBe(TEXT_TO_3D_PATH); // started fresh
  });
});

describe("generateCharacter failure", () => {
  it("halts on a FAILED stage, surfaces task_error verbatim, and persists state for retry", async () => {
    const table = happyTable();
    table[`GET ${TASKS_PATH}/rigging-0004`] = [{ body: failed("rigging-0004", "Pose estimation failed") }];
    const { deps, saved } = testDeps(table);

    await expect(generateCharacter(SPEC, deps)).rejects.toThrow(/at rig: Pose estimation failed/);

    const last = saved[saved.length - 1];
    expect(last.status).toBe("failed");
    expect(last.stages.rig.creditCost).toBe(0); // failed tasks auto-refund
    expect(last.stages.texture.taskId).toBe("texture-0003"); // upstream kept for resume
  });

  it("retries only the failed stage when resuming a failed run", async () => {
    const failingTable = happyTable();
    failingTable[`GET ${TASKS_PATH}/rigging-0004`] = [
      { body: failed("rigging-0004", "Pose estimation failed") },
    ];
    const failedRun = await failOnce(failingTable);

    const retry = testDeps(happyTable(), failedRun);
    const result = await generateCharacter(SPEC, retry.deps);

    expect(result.run.status).toBe("succeeded");
    expect(retry.creates()).toEqual([RIGGING_PATH, ANIMATIONS_PATH]);
  });

  it("fails at check on an unriggable mesh, then buys a new mesh on the next attempt", async () => {
    const table = happyTable();
    table[`GET ${TASKS_PATH}/check-0002`] = [
      { body: checkSucceeded("check-0002", { animation_type: "quadruped" }) },
    ];
    const { deps, saved } = testDeps(table);
    await expect(generateCharacter(SPEC, deps)).rejects.toThrow(/at check: This mesh reads as quadruped/);

    const retry = testDeps(happyTable(), saved[saved.length - 1]);
    const result = await generateCharacter(SPEC, retry.deps);

    expect(retry.creates()[0]).toBe(TEXT_TO_3D_PATH);
    expect(result.run.discardedCredits).toBe(6);
    expect(result.run.creditsSpent).toBe(42);
  });

  it("rides out a dropped request instead of failing the character", async () => {
    const table = happyTable();
    table[`GET ${TASKS_PATH}/texture-0003`] = [
      { error: new Error("fetch failed") },
      { body: succeeded("texture-0003", 10) },
    ];
    const { deps } = testDeps(table);

    expect((await generateCharacter(SPEC, deps)).run.status).toBe("succeeded");
  });

  it("reports the machine's own reason when it gives up, then re-polls the same paid task", async () => {
    const table = happyTable();
    table[`GET ${TASKS_PATH}/texture-0003`] = [{ error: new Error("fetch failed") }];
    const { deps, saved, calls } = testDeps(table);

    await expect(generateCharacter(SPEC, deps)).rejects.toThrow(/at texture: Gave up after .*fetch failed/);
    expect(calls.filter((call) => call.path.endsWith("texture-0003"))).toHaveLength(
      MAX_CONSECUTIVE_TICK_FAILURES,
    );

    const retry = testDeps(happyTable(), saved[saved.length - 1]);
    await generateCharacter(SPEC, retry.deps);
    expect(retry.creates()).toEqual([RIGGING_PATH, ANIMATIONS_PATH]); // texture not bought twice
  });
});
