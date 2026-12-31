/**
 * US-04 descriptor map. Two contracts:
 *
 * 1. SYNC — the panel must show what the client actually sends. The test runs
 *    the real pipeline against the fixture transport and compares every
 *    captured (path, body) with stageRequest() for the run it produced, so a
 *    stage chained off the wrong task id fails here before the panel lies.
 * 2. REDACTION — no key value can reach panel output. stageRequest/stageCurl
 *    take only the run snapshot; this proves their output never carries a
 *    key even when one is in scope.
 */

import { describe, expect, it } from "vitest";

import {
  ANIMATIONS_PATH,
  createMeshyClient,
  RETEXTURE_PATH,
  RIG_CHECK_PATH,
  RIGGING_PATH,
  TASKS_PATH,
  TEXT_TO_3D_PATH,
} from "../../lib/meshy/client";
import {
  animationSucceeded,
  checkSucceeded,
  created,
  makeFixtureTransport,
  rigSucceeded,
  succeeded,
} from "../../lib/meshy/__tests__/fixtures";
import {
  createPipelineStore,
  KEY_STORAGE_KEY,
  type TickScheduler,
} from "../../components/pipeline/store";
import type { StorageAdapter } from "../../lib/meshy/storage";
import { PIPELINE_STAGES, STAGE_CREDITS } from "../../lib/meshy/types";
import { createEmptyRun, createPipeline, POLL_INTERVAL_MS } from "../../lib/meshy/pipeline";
import {
  creditCopy,
  MASKED_KEY_HEADER,
  stageCurl,
  stageRequest,
} from "../../components/pipeline/api-descriptor";

function memoryStorage(): StorageAdapter {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

const inertScheduler: TickScheduler = {
  setInterval: () => null,
  clearInterval: () => undefined,
};

describe("stageRequest ↔ client sync", () => {
  it("matches the exact path and body a real run sent, for all five stages", async () => {
    const { transport, calls } = makeFixtureTransport({
      [`POST ${TEXT_TO_3D_PATH}`]: [{ body: created("mesh-0001") }],
      [`POST ${RIG_CHECK_PATH}`]: [{ body: created("check-0002") }],
      [`POST ${RETEXTURE_PATH}`]: [{ body: created("texture-0003") }],
      [`POST ${RIGGING_PATH}`]: [{ body: created("rig-0004") }],
      [`POST ${ANIMATIONS_PATH}`]: [{ body: created("animate-0005") }],
      [`GET ${TASKS_PATH}/:id`]: [
        { body: succeeded("mesh-0001", 10) },
        { body: checkSucceeded("check-0002") },
        { body: succeeded("texture-0003", 10) },
        { body: rigSucceeded("rig-0004", 5) },
        { body: animationSucceeded("animate-0005", 15) },
      ],
    });
    let now = 0;
    const pipeline = createPipeline({
      client: createMeshyClient(transport),
      clock: { now: () => now },
    });
    pipeline.start("a bronze knight with a tower shield");
    for (let i = 0; i < 10 && pipeline.getRun().status === "running"; i += 1) {
      await pipeline.tick();
      now += POLL_INTERVAL_MS;
    }

    const run = pipeline.getRun();
    expect(run.status).toBe("succeeded");
    const creates = calls.filter((call) => call.key.startsWith("POST "));
    expect(creates.map(({ path, body }) => ({ path, body }))).toEqual(
      PIPELINE_STAGES.map((stage) => stageRequest(run, stage)),
    );
  });

  it("uses honest placeholders while upstream ids are unknown", () => {
    const run = createEmptyRun("a knight");
    expect(stageRequest(run, "check").body.input_task_id).toBe("<mesh-task-id>");
    expect(stageRequest(run, "texture").body.input_task_id).toBe("<mesh-task-id>");
    expect(stageRequest(run, "rig").body.input_task_id).toBe("<texture-task-id>");
    expect(stageRequest(run, "animate").body.rig_task_id).toBe("<rig-task-id>");
  });
});

describe("stageCurl", () => {
  it("produces a runnable curl against the real Meshy host with an env-var key", () => {
    const run = createEmptyRun("a knight");
    run.stages.mesh.taskId = "mesh-0001";
    const curl = stageCurl(stageRequest(run, "texture"));
    expect(curl).toContain("curl -X POST https://api.meshy.ai/openapi/v2/retexture");
    expect(curl).toContain('-H "Authorization: Bearer $MESHY_API_KEY"');
    expect(curl).toContain('"input_task_id": "mesh-0001"');
  });

  it("a prompt with apostrophes still produces a runnable single-quoted curl", () => {
    const run = createEmptyRun("a knight's sword and the jester's cap");
    const curl = stageCurl(stageRequest(run, "mesh"));
    // Every single quote in the payload is closed-escaped-reopened ('\'').
    expect(curl).toContain(String.raw`knight'\''s sword`);
    // The -d payload remains wrapped in single quotes.
    expect(curl).toMatch(/-d '\{[\s\S]*\}'$/);
  });
});

describe("key redaction", () => {
  it("a key living in the store and sessionStorage never reaches any panel string", () => {
    // The real threat model: the key exists in store state + key storage while
    // the panel derives its strings. Run a live store carrying the key, then
    // derive every panel string from its run snapshot. A future refactor that
    // threads store state into the descriptors fails here.
    const secret = "msy_TEST_SECRET_value_1234567890";
    const { transport } = makeFixtureTransport({
      [`POST ${TEXT_TO_3D_PATH}`]: [{ body: created("mesh-0001") }],
    });
    const keyStorage = memoryStorage();
    const store = createPipelineStore({
      client: createMeshyClient(transport),
      clock: { now: () => 0 },
      runStorage: memoryStorage(),
      keyStorage,
      scheduler: inertScheduler,
    });
    store.getState().setKey(secret);
    store.getState().start("a bronze knight with a tower shield");

    expect(keyStorage.getItem(KEY_STORAGE_KEY)).toBe(secret); // key IS in scope
    const run = store.getState().run;
    expect(run).not.toBeNull();

    for (const stage of PIPELINE_STAGES) {
      const request = stageRequest(run!, stage);
      const rendered = [
        request.path,
        JSON.stringify(request.body),
        stageCurl(request),
        creditCopy(run!.stages[stage], stage),
        MASKED_KEY_HEADER,
      ].join("\n");
      expect(rendered).not.toContain(secret);
    }
    expect(MASKED_KEY_HEADER).toBe("x-meshy-key: •••");
  });
});

describe("creditCopy", () => {
  it("pending stages quote the published price; terminal stages show real consumption", () => {
    const { mesh, check, rig } = createEmptyRun("a knight").stages;
    expect(creditCopy(mesh, "mesh")).toBe(`${String(STAGE_CREDITS.mesh)} credits`);
    expect(creditCopy(check, "check")).toBe("1 credit");

    mesh.status = "succeeded";
    mesh.creditCost = 5;
    expect(creditCopy(mesh, "mesh")).toBe("5 credits consumed");

    rig.status = "failed";
    rig.creditCost = 0;
    expect(creditCopy(rig, "rig")).toBe("0 credits — failed tasks auto-refund");

    // A failed task that DID consume credits never claims auto-refund (US-06).
    rig.creditCost = 2;
    expect(creditCopy(rig, "rig")).toBe("2 credits consumed — no auto-refund reported");
  });
});
