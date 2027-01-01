/**
 * Runs the skin repair off the main thread: a few seconds of arithmetic would
 * freeze the stage. Loaded only as a worker, so it listens without checking
 * where it is (the bundler answers `typeof window` at build time, wrongly here).
 */
import { inspectSkin, type SkinReport } from "../../lib/skin/inspect";
import type { SkinClip, SkinRig } from "../../lib/skin/poses";
import type { SkinMesh } from "../../lib/skin/types";

export interface SkinRequest {
  id: number;
  mesh: SkinMesh;
  rig: SkinRig;
  clips: SkinClip[];
}

export type SkinResponse = { id: number } & ({ report: SkinReport } | { error: string });

self.onmessage = ({ data }: MessageEvent<SkinRequest>) => {
  let response: SkinResponse;
  try {
    response = { id: data.id, report: inspectSkin(data.mesh, data.rig, data.clips) };
  } catch (error) {
    response = { id: data.id, error: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(response);
};
