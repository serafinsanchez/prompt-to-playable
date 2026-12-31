/**
 * US-03a store tests — orchestration against the fixture transport. The
 * machine's own branches live in lib/meshy/__tests__/pipeline.test.ts; here we
 * only verify the wiring: start → interval tick → snapshot mirroring, saveRun
 * on every emit, key/session-storage discipline, 401 → key rejected, resume
 * from a stored mid-flight run, and terminal/unmount interval cleanup.
 */

import { describe, expect, it } from "vitest";

import {
  createPipelineStore,
  KEY_REJECTED_COPY,
  KEY_STORAGE_KEY,
  type TickScheduler,
} from "../../components/pipeline/store";
import {
  ANIMATIONS_PATH,
  createMeshyClient,
  RETEXTURE_PATH,
  RIG_CHECK_PATH,
  RIGGING_PATH,
  TASKS_PATH,
  TEXT_TO_3D_PATH,
} from "../../lib/meshy/client";
import { POLL_INTERVAL_MS } from "../../lib/meshy/pipeline";
import { scaffoldPrompt } from "../../lib/meshy/prompt-craft";
import { loadRun, saveRun, STORAGE_KEY, type StorageAdapter } from "../../lib/meshy/storage";
import { GATE_CREDITS, MeshyApiError, TOTAL_CREDITS, type PipelineRun } from "../../lib/meshy/types";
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
} from "../../lib/meshy/__tests__/fixtures";

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

function memoryStorage(): StorageAdapter & { dump(): Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    dump: () => Object.fromEntries(map),
  };
}

/** Records the interval and lets the test fire the tick callback by hand. */
function manualScheduler(): TickScheduler & {
  callback: (() => void) | null;
  intervalMs: number | null;
  cleared: number;
} {
  const scheduler = {
    callback: null as (() => void) | null,
    intervalMs: null as number | null,
    cleared: 0,
    setInterval(callback: () => void, ms: number): unknown {
      scheduler.callback = callback;
      scheduler.intervalMs = ms;
      return "interval-handle";
    },
    clearInterval(): void {
      scheduler.cleared += 1;
      scheduler.callback = null;
      scheduler.intervalMs = null;
    },
  };
  return scheduler;
}

function storeWith(table: FixtureTable) {
  const { transport, calls } = makeFixtureTransport(table);
  let now = 0;
  const runStorage = memoryStorage();
  const keyStorage = memoryStorage();
  const scheduler = manualScheduler();
  const store = createPipelineStore({
    client: createMeshyClient(transport),
    clock: { now: () => now },
    runStorage,
    keyStorage,
    scheduler,
  });
  const advance = async (ms: number): Promise<void> => {
    now += ms;
    scheduler.callback?.();
    await drain();
  };
  return { store, calls, runStorage, keyStorage, scheduler, advance, setNow: (t: number) => (now = t) };
}

/** Let the async tickSafe promise chain settle. */
async function drain(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

/** One read route for every task, so polls answer in the order stages run. */
const POLL = `GET ${TASKS_PATH}/:id`;

/** Full happy-path table: every stage succeeds on its first poll. */
function happyTable(): FixtureTable {
  return {
    [`POST ${TEXT_TO_3D_PATH}`]: [{ body: created("mesh-0001") }],
    [`POST ${RIG_CHECK_PATH}`]: [{ body: created("check-0002") }],
    [`POST ${RETEXTURE_PATH}`]: [{ body: created("texture-0003") }],
    [`POST ${RIGGING_PATH}`]: [{ body: created("rig-0004") }],
    [`POST ${ANIMATIONS_PATH}`]: [{ body: created("animate-0005") }],
    [POLL]: [
      { body: succeeded("mesh-0001", 10) },
      { body: checkSucceeded("check-0002") },
      { body: succeeded("texture-0003", 10) },
      { body: rigSucceeded("rig-0004", 5) },
      { body: animationSucceeded("animate-0005", 15) },
    ],
  };
}

type Harness = ReturnType<typeof storeWith>;

/** Start a run and advance until the mesh and its check are in and the gate holds. */
async function driveToGate({ store, advance }: Harness): Promise<void> {
  store.getState().setKey("msy_test_key");
  store.getState().start("a bronze knight");
  await drain(); // immediate tick creates the mesh
  await advance(POLL_INTERVAL_MS); // mesh lands, check created
  await advance(POLL_INTERVAL_MS); // check lands → gate
  if (store.getState().run?.status !== "awaiting-review") {
    throw new Error("seed never reached the gate");
  }
}

/** Approve the gated mesh and advance until the run is terminal. */
async function approveAndFinish({ store, advance }: Harness): Promise<void> {
  store.getState().approveMesh();
  await drain();
  for (let i = 0; i < 10 && store.getState().run?.status === "running"; i += 1) {
    await advance(POLL_INTERVAL_MS);
  }
}

// ---------------------------------------------------------------------------
// Key handling
// ---------------------------------------------------------------------------

describe("key handling", () => {
  it("mirrors the key to sessionStorage and never to run storage", () => {
    const { store, keyStorage, runStorage } = storeWith({});

    store.getState().setKey("msy_test_key");

    expect(store.getState().apiKey).toBe("msy_test_key");
    expect(keyStorage.getItem(KEY_STORAGE_KEY)).toBe("msy_test_key");
    expect(JSON.stringify(runStorage.dump())).not.toContain("msy_test_key");
  });

  it("clearKey wipes state and sessionStorage", () => {
    const { store, keyStorage } = storeWith({});

    store.getState().setKey("msy_test_key");
    store.getState().clearKey();

    expect(store.getState().apiKey).toBe("");
    expect(keyStorage.getItem(KEY_STORAGE_KEY)).toBeNull();
  });

  it("hydrate restores the key from sessionStorage", () => {
    const { store, keyStorage } = storeWith({});
    keyStorage.setItem(KEY_STORAGE_KEY, "msy_restored");

    store.getState().hydrate();

    expect(store.getState().apiKey).toBe("msy_restored");
  });
});

// ---------------------------------------------------------------------------
// Start → tick → snapshot flow
// ---------------------------------------------------------------------------

describe("start and tick flow", () => {
  it("start registers a POLL_INTERVAL_MS ticker and the first tick creates the mesh", async () => {
    const { store, calls, scheduler, advance } = storeWith(happyTable());
    store.getState().setKey("msy_test_key");

    store.getState().start("a bronze knight");
    await drain(); // immediate first tick

    expect(scheduler.intervalMs).toBe(POLL_INTERVAL_MS);
    expect(store.getState().ticking).toBe(true);
    expect(calls[0]?.key).toBe(`POST ${TEXT_TO_3D_PATH}`);
    expect(store.getState().run?.stages.mesh.taskId).toBe("mesh-0001");

    await advance(POLL_INTERVAL_MS);
    expect(store.getState().run?.stages.mesh.status).toBe("succeeded");
  });

  it("scaffolds the prompt with character phrasing before it reaches Meshy", async () => {
    const { store, calls } = storeWith(happyTable());
    store.getState().setKey("msy_test_key");

    store.getState().start("  a basketball player  ");
    await drain();

    const meshBody = calls[0]?.body as { prompt: string };
    expect(meshBody.prompt).toBe(scaffoldPrompt("a basketball player"));
    // The run snapshot carries the scaffolded prompt too — the API panel
    // shows exactly what was sent, never a prettied-up version.
    expect(store.getState().run?.prompt).toBe(scaffoldPrompt("a basketball player"));
  });

  it("refuses to start without a key or with a blank prompt", () => {
    const { store, calls } = storeWith(happyTable());

    store.getState().start("a bronze knight"); // no key
    store.getState().setKey("msy_test_key");
    store.getState().start("   "); // blank prompt

    expect(store.getState().run).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("saves the run to storage on every emit, without ever touching the key", async () => {
    const { store, runStorage, advance } = storeWith(happyTable());
    store.getState().setKey("msy_secret_key");

    store.getState().start("a bronze knight");
    await drain();

    const afterStart = loadRun(runStorage);
    expect(afterStart?.stages.mesh.taskId).toBe("mesh-0001");

    await advance(POLL_INTERVAL_MS);
    const afterPoll = loadRun(runStorage);
    expect(afterPoll?.stages.mesh.status).toBe("succeeded");
    expect(JSON.stringify(runStorage.dump())).not.toContain("msy_secret_key");
  });

  it("runs the full graph to succeeded and cleans up the interval", async () => {
    const harness = storeWith(happyTable());
    await driveToGate(harness);
    await approveAndFinish(harness);

    const { store, scheduler } = harness;
    expect(store.getState().run?.status).toBe("succeeded");
    expect(store.getState().run?.creditsSpent).toBe(TOTAL_CREDITS);
    expect(store.getState().ticking).toBe(false);
    expect(scheduler.callback).toBeNull();
    expect(scheduler.cleared).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Mesh gate
// ---------------------------------------------------------------------------

describe("mesh gate", () => {
  it("stops the ticker at the gate — no polls while the visitor decides", async () => {
    const harness = storeWith(happyTable());
    await driveToGate(harness);

    expect(harness.store.getState().ticking).toBe(false);
    expect(harness.scheduler.callback).toBeNull();
    expect(harness.store.getState().run?.creditsSpent).toBe(GATE_CREDITS);
    // Nothing beyond the mesh and check creates + polls ever left the store.
    expect(harness.calls).toHaveLength(4);
  });

  it("approveMesh resumes ticking and creates the texture task off the mesh", async () => {
    const harness = storeWith(happyTable());
    await driveToGate(harness);

    harness.store.getState().approveMesh();
    await drain();

    expect(harness.store.getState().ticking).toBe(true);
    expect(harness.calls.at(-1)).toMatchObject({
      key: `POST ${RETEXTURE_PATH}`,
      body: { input_task_id: "mesh-0001" },
    });
  });

  it("a failed rig check still gates; approve is refused, re-roll buys a new mesh and check", async () => {
    const harness = storeWith({
      ...happyTable(),
      [`POST ${TEXT_TO_3D_PATH}`]: [{ body: created("mesh-0001") }, { body: created("mesh-0006") }],
      [`POST ${RIG_CHECK_PATH}`]: [{ body: created("check-0002") }, { body: created("check-0007") }],
      [POLL]: [
        { body: succeeded("mesh-0001", 10) },
        { body: checkSucceeded("check-0002", { riggable: false, animatable: false }) },
        { body: succeeded("mesh-0006", 10) },
        { body: checkSucceeded("check-0007") },
      ],
    });
    await driveToGate(harness);
    const { store, runStorage, advance } = harness;

    expect(() => store.getState().approveMesh()).toThrow(/rig check/);
    expect(store.getState().run?.status).toBe("awaiting-review");

    store.getState().rerollMesh();
    await drain(); // immediate tick creates the second mesh
    expect(store.getState().run?.stages.mesh.taskId).toBe("mesh-0006");
    await advance(POLL_INTERVAL_MS);
    await advance(POLL_INTERVAL_MS); // second check lands → gate again

    const run = store.getState().run;
    expect(run?.status).toBe("awaiting-review");
    expect(run?.creditsSpent).toBe(2 * GATE_CREDITS); // both rounds, honestly counted
    expect(loadRun(runStorage)?.creditsSpent).toBe(2 * GATE_CREDITS); // persisted too
  });

  it("hydrate restores an awaiting-review run without polling; approve resumes it", async () => {
    const seed = storeWith(happyTable());
    await driveToGate(seed);

    const harness = storeWith({
      [`POST ${RETEXTURE_PATH}`]: [{ body: created("texture-0003") }],
    });
    saveRun(harness.runStorage, seed.store.getState().run!);
    harness.keyStorage.setItem(KEY_STORAGE_KEY, "msy_test_key");

    harness.store.getState().hydrate();
    await drain();

    expect(harness.store.getState().run?.status).toBe("awaiting-review");
    expect(harness.store.getState().ticking).toBe(false);
    expect(harness.calls).toHaveLength(0);

    harness.store.getState().approveMesh();
    await drain();
    expect(harness.store.getState().run?.stages.texture.taskId).toBe("texture-0003");
  });

  it("refuses to start a new run while one awaits review, and gate actions no-op keyless", async () => {
    const harness = storeWith(happyTable());
    await driveToGate(harness);
    const callCount = harness.calls.length;

    harness.store.getState().start("another character");
    expect(harness.calls).toHaveLength(callCount); // no new mesh

    harness.store.getState().clearKey();
    harness.store.getState().approveMesh();
    harness.store.getState().rerollMesh();
    await drain();
    expect(harness.store.getState().run?.status).toBe("awaiting-review");
    expect(harness.calls).toHaveLength(callCount);
  });
});

// ---------------------------------------------------------------------------
// 401 → key rejected
// ---------------------------------------------------------------------------

describe("proxy 401", () => {
  it("stops the ticker and surfaces key-rejected copy; a new key resumes", async () => {
    const { store, scheduler, advance } = storeWith({
      [`POST ${TEXT_TO_3D_PATH}`]: [
        { error: new MeshyApiError(401, null, "invalid api key") },
        { body: created("mesh-0001") },
      ],
      [POLL]: [{ body: task("mesh-0001", "IN_PROGRESS", { progress: 10 }) }],
    });
    store.getState().setKey("msy_bad_key");

    store.getState().start("a bronze knight");
    await drain();

    expect(store.getState().keyError).toBe(KEY_REJECTED_COPY);
    expect(store.getState().ticking).toBe(false);
    expect(scheduler.callback).toBeNull();

    // Fixing the key clears the error and picks polling back up.
    store.getState().setKey("msy_good_key");
    await drain();
    expect(store.getState().keyError).toBeNull();
    expect(store.getState().ticking).toBe(true);
    expect(store.getState().run?.stages.mesh.taskId).toBe("mesh-0001");
    await advance(POLL_INTERVAL_MS);
    expect(store.getState().run?.stages.mesh.progress).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// Resume
// ---------------------------------------------------------------------------

describe("resume from storage", () => {
  /** Drive a real machine to mid-texture, exactly as storage would hold it. */
  async function makeMidFlight(): Promise<PipelineRun> {
    const seed = storeWith(happyTable());
    await driveToGate(seed);
    seed.store.getState().approveMesh();
    await drain(); // immediate tick creates texture
    const run = seed.store.getState().run;
    if (run?.stages.texture.taskId !== "texture-0003") {
      throw new Error("seed did not reach mid-texture");
    }
    return run;
  }

  it("hydrate resumes a non-terminal run: task ids, timestamps, and polling continue", async () => {
    const stored = await makeMidFlight();

    const { store, runStorage, keyStorage, scheduler, calls, advance, setNow } = storeWith({
      [POLL]: [{ body: succeeded("texture-0003", 10) }],
      [`POST ${RIGGING_PATH}`]: [{ body: created("rig-0004") }],
    });
    saveRun(runStorage, stored);
    keyStorage.setItem(KEY_STORAGE_KEY, "msy_test_key");
    setNow(10 * POLL_INTERVAL_MS); // "remount" long after the stored timestamps

    store.getState().hydrate();
    await drain();

    const run = store.getState().run;
    expect(run?.status).toBe("running");
    // Machine timestamps survive the remount — elapsed stays truthful.
    expect(run?.startedAt).toBe(stored.startedAt);
    expect(run?.stages.mesh.taskId).toBe("mesh-0001");
    expect(run?.stages.texture.taskId).toBe("texture-0003");
    expect(scheduler.intervalMs).toBe(POLL_INTERVAL_MS);

    // Polling continues against the stored texture task id — no re-create.
    await advance(POLL_INTERVAL_MS);
    expect(calls.some((c) => c.key === POLL)).toBe(true);
    expect(calls.every((c) => c.key !== `POST ${RETEXTURE_PATH}`)).toBe(true);
    expect(store.getState().run?.stages.texture.status).toBe("succeeded");
  });

  it("hydrate without a key never polls — a new tab must not manufacture 'Key rejected'", async () => {
    // Key lives in sessionStorage, the run in localStorage: closing the tab
    // mid-run and reopening lands exactly here.
    const stored = await makeMidFlight();

    const { store, runStorage, calls, advance } = storeWith({});
    saveRun(runStorage, stored);
    // keyStorage deliberately empty.

    store.getState().hydrate();
    await drain();

    expect(store.getState().run?.status).toBe("running"); // run restored, just paused
    expect(store.getState().ticking).toBe(false);
    expect(store.getState().keyError).toBeNull();
    await advance(POLL_INTERVAL_MS);
    expect(calls).toHaveLength(0); // no keyless poll ever leaves the store
  });

  it("pasting the key after a keyless hydrate resumes polling", async () => {
    const stored = await makeMidFlight();

    const { store, runStorage, scheduler, advance, calls, setNow } = storeWith({
      [POLL]: [{ body: succeeded("texture-0003", 10) }],
      [`POST ${RIGGING_PATH}`]: [{ body: created("rig-0004") }],
    });
    saveRun(runStorage, stored);
    setNow(10 * POLL_INTERVAL_MS); // past the stored run's nextPollAt

    store.getState().hydrate();
    await drain();
    store.getState().setKey("msy_test_key");
    await drain();

    expect(store.getState().ticking).toBe(true);
    expect(scheduler.intervalMs).toBe(POLL_INTERVAL_MS);
    await advance(POLL_INTERVAL_MS);
    expect(calls.some((c) => c.key === POLL)).toBe(true);
    expect(store.getState().keyError).toBeNull();
  });

  it("hydrate shows a terminal run without starting a ticker", async () => {
    const stored = await makeMidFlight();
    stored.status = "failed";
    stored.completedAt = 3 * POLL_INTERVAL_MS;

    const { store, runStorage, scheduler } = storeWith({});
    saveRun(runStorage, stored);

    store.getState().hydrate();

    expect(store.getState().run?.status).toBe("failed");
    expect(store.getState().ticking).toBe(false);
    expect(scheduler.callback).toBeNull();
  });

  it("hydrate is idempotent across strict-mode remounts", async () => {
    const stored = await makeMidFlight();
    const { store, runStorage, keyStorage, scheduler } = storeWith({
      [POLL]: [{ body: task("texture-0003", "IN_PROGRESS", { progress: 55 }) }],
    });
    saveRun(runStorage, stored);
    keyStorage.setItem(KEY_STORAGE_KEY, "msy_test_key");

    store.getState().hydrate();
    await drain();
    store.getState().stopTicker(); // strict-mode cleanup
    expect(store.getState().ticking).toBe(false);

    store.getState().hydrate(); // second mount
    await drain();
    expect(store.getState().ticking).toBe(true);
    expect(scheduler.intervalMs).toBe(POLL_INTERVAL_MS);
  });
});

// ---------------------------------------------------------------------------
// Retry (US-06)
// ---------------------------------------------------------------------------

describe("retry", () => {
  /** Fails at rig; the retry re-creates rig and finishes the run. */
  function rigFailsThenRecovers(): FixtureTable {
    return {
      ...happyTable(),
      [`POST ${RIGGING_PATH}`]: [{ body: created("rig-0004") }, { body: created("rig-0006") }],
      [POLL]: [
        { body: succeeded("mesh-0001", 10) },
        { body: checkSucceeded("check-0002") },
        { body: succeeded("texture-0003", 10) },
        { body: failed("rig-0004", "Pose estimation failed", "model_not_riggable") },
        { body: rigSucceeded("rig-0006", 5) },
        { body: animationSucceeded("animate-0005", 15) },
      ],
    };
  }

  async function driveToFailedRig(harness: Harness): Promise<void> {
    await driveToGate(harness);
    await approveAndFinish(harness);
    if (harness.store.getState().run?.stages.rig.status !== "failed") {
      throw new Error("seed did not fail at rig");
    }
  }

  it("revives the failed run, re-creates only the failed stage, and finishes", async () => {
    const harness = storeWith(rigFailsThenRecovers());
    await driveToFailedRig(harness);
    const { store, calls, advance } = harness;
    expect(store.getState().ticking).toBe(false);
    const callCount = calls.length;

    store.getState().retry();
    // The revived snapshot lands synchronously — the rail flips before any poll.
    expect(store.getState().run?.status).toBe("running");
    expect(store.getState().run?.stages.rig.status).toBe("pending");
    expect(store.getState().ticking).toBe(true);
    await drain(); // immediate first tick re-creates the rig task

    for (let i = 0; i < 6 && store.getState().run?.status === "running"; i += 1) {
      await advance(POLL_INTERVAL_MS);
    }
    expect(store.getState().run?.status).toBe("succeeded");
    expect(store.getState().run?.creditsSpent).toBe(TOTAL_CREDITS);

    // No upstream stage was re-created — the retry chains off the kept texture.
    const creates = calls.slice(callCount).filter((c) => c.key.startsWith("POST "));
    expect(creates.map((c) => c.key)).toEqual([`POST ${RIGGING_PATH}`, `POST ${ANIMATIONS_PATH}`]);
    expect(creates[0]?.body).toMatchObject({ input_task_id: "texture-0003" });
  });

  it("persists the revived run so a refresh resumes the retry, not the failure", async () => {
    const harness = storeWith(rigFailsThenRecovers());
    await driveToFailedRig(harness);

    harness.store.getState().retry();
    await drain();

    expect(loadRun(harness.runStorage)?.status).toBe("running");
  });

  it("no-ops without a failed run or without a key", async () => {
    const noRun = storeWith({});
    noRun.store.getState().setKey("msy_test_key");
    noRun.store.getState().retry();
    expect(noRun.store.getState().run).toBeNull();
    expect(noRun.calls).toHaveLength(0);

    const keyless = storeWith(rigFailsThenRecovers());
    await driveToFailedRig(keyless);
    keyless.store.getState().clearKey();
    const callCount = keyless.calls.length;
    keyless.store.getState().retry();
    await drain();
    expect(keyless.store.getState().run?.status).toBe("failed");
    expect(keyless.calls).toHaveLength(callCount);
  });
});

// ---------------------------------------------------------------------------
// Terminal + start over + unmount
// ---------------------------------------------------------------------------

describe("start over and cleanup", () => {
  it("startOver clears storage and resets the run", async () => {
    const { store, runStorage, advance } = storeWith(happyTable());
    store.getState().setKey("msy_test_key");
    store.getState().start("a bronze knight");
    await drain();
    await advance(POLL_INTERVAL_MS);

    store.getState().startOver();

    expect(store.getState().run).toBeNull();
    expect(store.getState().ticking).toBe(false);
    expect(runStorage.getItem(STORAGE_KEY)).toBeNull();
    // The key survives start-over — it belongs to the session, not the run.
    expect(store.getState().apiKey).toBe("msy_test_key");
  });

  it("stopTicker (unmount) clears the interval without losing the run", async () => {
    const { store, scheduler } = storeWith(happyTable());
    store.getState().setKey("msy_test_key");
    store.getState().start("a bronze knight");
    await drain();

    store.getState().stopTicker();

    expect(scheduler.callback).toBeNull();
    expect(store.getState().ticking).toBe(false);
    expect(store.getState().run?.status).toBe("running");
  });
});
