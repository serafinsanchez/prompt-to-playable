import { samplePoses, type SkinClip, type SkinRig } from "./poses";
import { repairSkin } from "./repair";
import type { SkinMesh, SkinRepair } from "./types";

/** A repair, plus the clip each worst moment belongs to. */
export interface SkinReport extends SkinRepair {
  worstClip: { before: string | null; after: string | null };
}

/** Play the clips, find what overstretches, and work out the repair. */
export function inspectSkin(mesh: SkinMesh, rig: SkinRig, clips: readonly SkinClip[]): SkinReport {
  const sampled = samplePoses(mesh, rig, clips);
  const repair = repairSkin(sampled.mesh, rig.bones.map((bone) => bone.name), sampled.poses);
  return {
    ...repair,
    worstClip: {
      before: sampled.clip[repair.before.worstPose] ?? null,
      after: sampled.clip[repair.after.worstPose] ?? null,
    },
  };
}
