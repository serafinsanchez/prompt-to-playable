/**
 * Typed Meshy API v2 calls — thin, no polling (pipeline.ts owns cadence).
 *
 * `stageRequests` is the single definition of what each stage sends. The
 * client posts it and the API panel displays it, so the two can't disagree.
 * Chaining is always by task id — never download-and-reupload. v2 rejects
 * unknown parameters with a 400, so nothing speculative belongs in a body.
 */

import { ANIMATION_CLIPS, type AnimationClip, type MeshyTask } from "./types";
import type { MeshyTransport } from "./transport";

export const TEXT_TO_3D_PATH = "/openapi/v2/text-to-3d";
export const RIG_CHECK_PATH = "/openapi/v2/rigging/check";
export const RETEXTURE_PATH = "/openapi/v2/retexture";
export const RIGGING_PATH = "/openapi/v2/rigging";
export const ANIMATIONS_PATH = "/openapi/v2/animations";
/** One read route for every task type. */
export const TASKS_PATH = "/openapi/v2/tasks";
export const BALANCE_PATH = "/openapi/v2/balance";

/**
 * Meshy's newest smart-topology model: it builds the mesh at a game-ready face
 * count, so there is no remesh stage decimating a dense sculpt afterwards. The
 * docs still suggest meshy-t2.5 for rigged characters because it can't make
 * quads, which finger bones reject; asking T3 for triangles settles that too.
 * Pinned, not an alias, so runs are reproducible and the panel teaches a choice.
 */
export const MESH_AI_MODEL = "meshy-t3";
/**
 * T3 makes quads unless told otherwise. A GLB stores triangles either way, and
 * for a quad mesh Meshy's animate GLB came back with the base color alone: the
 * metallic-roughness and normal maps we had paid for were gone.
 */
export const MESH_TOPOLOGY = "triangle";
/** T3's own default budget in triangles (range 100–50,000), sent so the panel shows it. */
export const MESH_TARGET_POLYCOUNT = 15_000;
/** Limbs clear of the torso give auto-skinning the cleanest weights. */
export const MESH_POSE_MODE = "t-pose";

/**
 * Meshy 7 is the texture model that takes a text prompt AND makes PBR maps.
 * (meshy-n1, the docs' other suggestion for characters, needs a reference
 * image and makes base color only.)
 */
export const TEXTURE_MODEL = "meshy-7";
/**
 * 4k costs the same 10 credits, but a real run came back at 23 MB per GLB:
 * the normal map grows too. The character is never big enough on screen to
 * show it, and the visitor's browser has to download it.
 */
export const TEXTURE_RESOLUTION = "2k";
/** Generative texturing can't spell — steer it away from lettering. */
export const TEXTURE_STEER = "clean fabric and materials, no text, no logos, no lettering";
/** v2 returns 400 past this. */
const TEXTURE_PROMPT_MAX = 800;

/** User prompt leads, steer always survives the cap. */
export function buildTexturePrompt(prompt: string): string {
  const lead = prompt.slice(0, TEXTURE_PROMPT_MAX - TEXTURE_STEER.length - 2).trimEnd();
  return lead ? `${lead}, ${TEXTURE_STEER}` : TEXTURE_STEER;
}

/** v2 has no default height; 1.7 m keeps every character at playground scale. */
export const RIG_HEIGHT_METERS = 1.7;
/**
 * Mixamo bone names, so a downloaded character retargets in Unity, Unreal,
 * and Blender without a bone map. Fingers stay off (`include_fingers`): the
 * whole task fails on mitten or claw hands, and any prompt can produce those.
 */
export const RIG_SKELETON_TEMPLATE = "mixamo";
export const RIG_ANIMATION_TYPE = "biped";

/** Animation-library action id per clip (GET /openapi/v2/animations/library). */
export const ANIMATION_CLIP_ACTIONS: Record<AnimationClip, number> = {
  idle: 0, // Idle
  walk: 30, // Casual_Walk
  run: 14, // Run_02
  jump: 466, // Regular_Jump
  emote: 28, // Big_Wave_Hello
};

export interface StageRequest {
  path: string;
  body: Record<string, unknown>;
}

export const stageRequests = {
  /** Mesh only: `should_texture: false` is v2's replacement for a preview task. */
  mesh: (prompt: string): StageRequest => ({
    path: TEXT_TO_3D_PATH,
    body: {
      prompt,
      ai_model: MESH_AI_MODEL,
      topology: MESH_TOPOLOGY,
      should_texture: false,
      target_polycount: MESH_TARGET_POLYCOUNT,
      pose_mode: MESH_POSE_MODE,
      // Omitting target_formats generates five formats; the app reads one.
      target_formats: ["glb"],
    },
  }),
  check: (meshTaskId: string): StageRequest => ({
    path: RIG_CHECK_PATH,
    body: { input_task_id: meshTaskId },
  }),
  texture: (meshTaskId: string, prompt: string): StageRequest => ({
    path: RETEXTURE_PATH,
    body: {
      input_task_id: meshTaskId,
      texture_model: TEXTURE_MODEL,
      texture_prompt: buildTexturePrompt(prompt),
      enable_pbr: true,
      texture_resolution: TEXTURE_RESOLUTION,
    },
  }),
  rig: (textureTaskId: string): StageRequest => ({
    path: RIGGING_PATH,
    body: {
      input_task_id: textureTaskId,
      height_meters: RIG_HEIGHT_METERS,
      animation_type: RIG_ANIMATION_TYPE,
      skeleton_template: RIG_SKELETON_TEMPLATE,
    },
  }),
  /** One task, one GLB, five clips — in exactly ANIMATION_CLIPS order. */
  animate: (rigTaskId: string): StageRequest => ({
    path: ANIMATIONS_PATH,
    body: {
      rig_task_id: rigTaskId,
      action_ids: ANIMATION_CLIPS.map((clip) => ANIMATION_CLIP_ACTIONS[clip]),
    },
  }),
};

/** A task's GLB, whichever family made it; null while running and for rig checks. */
export function taskGlbUrl(task: MeshyTask): string | null {
  return (
    task.output?.model_urls?.glb ??
    task.output?.rigged_character_glb_url ??
    task.output?.animation_glb_url ??
    null
  );
}

export interface MeshyClient {
  /** POST a stage request → task id. */
  createTask(request: StageRequest): Promise<string>;
  /** GET any task by id. */
  getTask(taskId: string): Promise<MeshyTask>;
  /** Remaining credits. Free. */
  getBalance(): Promise<number>;
}

export function createMeshyClient(transport: MeshyTransport): MeshyClient {
  return {
    createTask: async ({ path, body }) => {
      const task = (await transport(path, { method: "POST", body })) as Partial<MeshyTask> | null;
      if (typeof task?.id !== "string" || task.id === "") {
        throw new Error(`Meshy create response for ${path} carried no task id`);
      }
      return task.id;
    },
    getTask: async (taskId) => (await transport(`${TASKS_PATH}/${taskId}`)) as MeshyTask,
    getBalance: async () => ((await transport(BALANCE_PATH)) as { balance: number }).balance,
  };
}
