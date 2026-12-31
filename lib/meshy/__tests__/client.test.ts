import { describe, expect, it } from "vitest";

import {
  ANIMATION_CLIP_ACTIONS,
  ANIMATIONS_PATH,
  BALANCE_PATH,
  buildTexturePrompt,
  createMeshyClient,
  RETEXTURE_PATH,
  RIG_CHECK_PATH,
  RIGGING_PATH,
  stageRequests,
  taskGlbUrl,
  TASKS_PATH,
  TEXT_TO_3D_PATH,
  TEXTURE_STEER,
} from "../client";
import {
  ANIMATION_CLIPS,
  GATE_CREDITS,
  MeshyApiError,
  STAGE_CREDITS,
  TOTAL_CREDITS,
} from "../types";
import {
  animationSucceeded,
  checkSucceeded,
  created,
  makeFixtureTransport,
  rigSucceeded,
  succeeded,
  task,
} from "./fixtures";

// Literals on purpose: v2 answers an unknown or misspelled parameter with a
// 400, so these are the wire contract, not a restatement of the constants.
describe("stageRequests", () => {
  it("mesh: untextured t-pose smart-topology mesh, GLB only", () => {
    expect(stageRequests.mesh("a brave knight")).toEqual({
      path: "/openapi/v2/text-to-3d",
      body: {
        prompt: "a brave knight",
        ai_model: "meshy-t3",
        topology: "triangle",
        should_texture: false,
        target_polycount: 15_000,
        pose_mode: "t-pose",
        target_formats: ["glb"],
      },
    });
  });

  it("check: only the mesh task id", () => {
    expect(stageRequests.check("mesh-0001")).toEqual({
      path: "/openapi/v2/rigging/check",
      body: { input_task_id: "mesh-0001" },
    });
  });

  it("texture: chains off the mesh task with a PBR meshy-7 pass at 2k", () => {
    expect(stageRequests.texture("mesh-0001", "a brave knight")).toEqual({
      path: "/openapi/v2/retexture",
      body: {
        input_task_id: "mesh-0001",
        texture_model: "meshy-7",
        texture_prompt:
          "a brave knight, clean fabric and materials, no text, no logos, no lettering",
        enable_pbr: true,
        texture_resolution: "2k",
      },
    });
  });

  it("rig: chains off the texture task as a 1.7 m mixamo biped", () => {
    expect(stageRequests.rig("texture-0003")).toEqual({
      path: "/openapi/v2/rigging",
      body: {
        input_task_id: "texture-0003",
        height_meters: 1.7,
        animation_type: "biped",
        skeleton_template: "mixamo",
      },
    });
  });

  it("animate: one request carries all five actions, in clip order", () => {
    expect(stageRequests.animate("rig-0004")).toEqual({
      path: "/openapi/v2/animations",
      body: { rig_task_id: "rig-0004", action_ids: [0, 30, 14, 466, 28] },
    });
    // The merged GLB is read back by position, so the order is load-bearing.
    expect(ANIMATION_CLIPS).toEqual(["idle", "walk", "run", "jump", "emote"]);
    expect(stageRequests.animate("rig-0004").body.action_ids).toEqual(
      ANIMATION_CLIPS.map((clip) => ANIMATION_CLIP_ACTIONS[clip]),
    );
  });

  it("every request goes to v2", () => {
    const requests = [
      stageRequests.mesh("p"),
      stageRequests.check("mesh-0001"),
      stageRequests.texture("mesh-0001", "p"),
      stageRequests.rig("texture-0003"),
      stageRequests.animate("rig-0004"),
    ];
    for (const { path } of requests) expect(path).toMatch(/^\/openapi\/v2\//);
  });
});

describe("credit constants", () => {
  it("prices a character at 41, 11 of it before the gate", () => {
    expect(STAGE_CREDITS).toEqual({ mesh: 10, check: 1, texture: 10, rig: 5, animate: 15 });
    expect(TOTAL_CREDITS).toBe(41);
    expect(GATE_CREDITS).toBe(11);
  });
});

describe("buildTexturePrompt", () => {
  it("keeps the anti-lettering steer when a long prompt hits the 800-char cap", () => {
    const result = buildTexturePrompt("x".repeat(2000));

    expect(result).toHaveLength(800);
    expect(result.endsWith(`, ${TEXTURE_STEER}`)).toBe(true);
  });

  it("sends the steer alone for an empty prompt — no leading comma", () => {
    expect(buildTexturePrompt("")).toBe(TEXTURE_STEER);
  });
});

describe("createMeshyClient", () => {
  it.each([
    ["mesh-0001", TEXT_TO_3D_PATH, stageRequests.mesh("a brave knight")],
    ["check-0002", RIG_CHECK_PATH, stageRequests.check("mesh-0001")],
    ["texture-0003", RETEXTURE_PATH, stageRequests.texture("mesh-0001", "a brave knight")],
    ["rig-0004", RIGGING_PATH, stageRequests.rig("texture-0003")],
    ["animate-0005", ANIMATIONS_PATH, stageRequests.animate("rig-0004")],
  ])("createTask POSTs the request as given and returns %s", async (id, path, request) => {
    const { transport, calls } = makeFixtureTransport({
      [`POST ${path}`]: [{ body: created(id) }],
    });

    expect(await createMeshyClient(transport).createTask(request)).toBe(id);
    expect(calls).toEqual([{ key: `POST ${path}`, path, body: request.body }]);
  });

  it.each([
    ["the v1 { result } shape", { result: "mesh-0001" }],
    ["an empty id", { id: "" }],
    ["a non-string id", { id: 42 }],
    ["a null body", null],
  ])("createTask throws on %s", async (_label, body) => {
    const { transport } = makeFixtureTransport({ [`POST ${TEXT_TO_3D_PATH}`]: [{ body }] });

    await expect(
      createMeshyClient(transport).createTask(stageRequests.mesh("a fox")),
    ).rejects.toThrow(/no task id/);
  });

  it("getTask reads every task type from /openapi/v2/tasks/:id", async () => {
    const { transport, calls } = makeFixtureTransport({
      [`GET ${TASKS_PATH}/:id`]: [{ body: rigSucceeded("rig-0004", 5) }],
    });

    const result = await createMeshyClient(transport).getTask("rig-0004");

    expect(result).toEqual(rigSucceeded("rig-0004", 5));
    expect(calls).toEqual([
      { key: "GET /openapi/v2/tasks/:id", path: "/openapi/v2/tasks/rig-0004", body: undefined },
    ]);
  });

  it("getBalance reads the free balance endpoint", async () => {
    const { transport, calls } = makeFixtureTransport({
      [`GET ${BALANCE_PATH}`]: [{ body: { balance: 240 } }],
    });

    expect(await createMeshyClient(transport).getBalance()).toBe(240);
    expect(calls[0]!.path).toBe("/openapi/v2/balance");
  });

  it("lets transport errors propagate untouched", async () => {
    const boom = new MeshyApiError(402, "insufficient_credits", "no credits");
    const { transport } = makeFixtureTransport({ [`POST ${RIGGING_PATH}`]: [{ error: boom }] });

    await expect(
      createMeshyClient(transport).createTask(stageRequests.rig("texture-0003")),
    ).rejects.toBe(boom);
  });
});

describe("taskGlbUrl", () => {
  it.each([
    ["mesh and texture", succeeded("mesh-0001", 10), "https://assets.meshy.test/mesh-0001.glb"],
    ["rigging", rigSucceeded("rig-0004", 5), "https://assets.meshy.test/rig-0004.glb"],
    [
      "animation",
      animationSucceeded("animate-0005", 15),
      "https://assets.meshy.test/animate-0005.glb",
    ],
  ])("finds the GLB of a %s task", (_family, source, url) => {
    expect(taskGlbUrl(source)).toBe(url);
  });

  it.each([
    ["output is null", task("mesh-0001", "IN_PROGRESS")],
    ["output is absent", { id: "mesh-0001", status: "SUCCEEDED", progress: 100 } as const],
    ["model_urls is null", task("mesh-0001", "SUCCEEDED", { output: { model_urls: null } })],
    [
      "model_urls.glb is null",
      task("mesh-0001", "SUCCEEDED", { output: { model_urls: { glb: null } } }),
    ],
    ["the task is a rig check", checkSucceeded("check-0002")],
  ])("is null when %s", (_label, source) => {
    expect(taskGlbUrl(source)).toBeNull();
  });
});
