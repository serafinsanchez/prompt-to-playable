import { describe, expect, it } from "vitest";

import { createEmptyRun } from "../pipeline";
import { clearRun, loadRun, saveRun, STORAGE_KEY, STORAGE_VERSION, type StorageAdapter } from "../storage";
import type { PipelineRun } from "../types";

function memoryStorage(): StorageAdapter & { dump(): Map<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    dump: () => map,
  };
}

/** Mesh and its check done, texture running, the rest untouched. */
function sampleRun(): PipelineRun {
  const run = createEmptyRun("a brave knight");
  Object.assign(run, {
    status: "running",
    startedAt: 1_000,
    creditsSpent: 6,
    nextPollAt: 65_000,
    meshApproved: true,
  });
  Object.assign(run.stages.mesh, {
    status: "succeeded",
    taskId: "mesh-0001",
    progress: 100,
    creditCost: 5,
    modelUrl: "https://assets.meshy.test/mesh-0001.glb",
    startedAt: 1_000,
    completedAt: 60_000,
  });
  Object.assign(run.stages.check, {
    status: "succeeded",
    taskId: "check-0002",
    progress: 100,
    creditCost: 1,
    startedAt: 60_000,
    completedAt: 61_000,
    rigCheck: { riggable: true, animatable: true, animation_type: "biped", reasons: [] },
  });
  Object.assign(run.stages.texture, {
    status: "running",
    taskId: "texture-0003",
    startedAt: 61_000,
  });
  return run;
}

describe("storage", () => {
  it("round-trips a mid-pipeline run through save and load", () => {
    const storage = memoryStorage();
    const run = sampleRun();

    saveRun(storage, run);
    const restored = loadRun(storage);

    expect(restored).toEqual(run);
    expect(restored).not.toBe(run);
  });

  it("stores a versioned envelope under the stable key", () => {
    const storage = memoryStorage();

    saveRun(storage, sampleRun());

    const raw = storage.dump().get(STORAGE_KEY);
    expect(raw).toBeDefined();
    expect(JSON.parse(raw!).version).toBe(STORAGE_VERSION);
    expect(STORAGE_VERSION).toBe(4);
  });

  it("discards an incompatible version cleanly: returns null and removes the entry", () => {
    const storage = memoryStorage();
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: STORAGE_VERSION + 1, run: sampleRun() }),
    );

    expect(loadRun(storage)).toBeNull();
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });

  it.each([1, 2, 3])(
    "discards a stored v%i run on load — its stages belong to the retired v1 graph",
    (version) => {
      const storage = memoryStorage();
      storage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          version,
          run: { prompt: "a brave knight", status: "running", stages: { preview: {}, refine: {} } },
        }),
      );

      expect(loadRun(storage)).toBeNull();
      expect(storage.getItem(STORAGE_KEY)).toBeNull();
    },
  );

  it("discards corrupt JSON cleanly", () => {
    const storage = memoryStorage();
    storage.setItem(STORAGE_KEY, "{not json");

    expect(loadRun(storage)).toBeNull();
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("returns null when nothing is stored", () => {
    expect(loadRun(memoryStorage())).toBeNull();
  });

  it("clearRun removes the stored run", () => {
    const storage = memoryStorage();
    saveRun(storage, sampleRun());

    clearRun(storage);

    expect(loadRun(storage)).toBeNull();
  });
});
