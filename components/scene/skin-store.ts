/**
 * What the skin check knows and shows. The panel is DOM and the character
 * lives inside the canvas, so they meet here. Scene state only: nothing about
 * the pipeline, the key or a run goes in (that is components/pipeline/store.ts).
 */
import { create } from "zustand";
import type { SkinSource } from "./skin-source";
import type { SkinWeights } from "./skin-view";
import type { SkinReport } from "../../lib/skin/inspect";

interface SkinState {
  /** The character on stage. Null while none is bound, or when it has no skin we can read. */
  source: SkinSource | null;
  /** The file it was loaded from, so a download can't be paired with another character's repair. */
  file: string | null;
  status: "idle" | "measuring" | "ready" | "failed";
  report: SkinReport | null;
  open: boolean;
  weights: SkinWeights;
  painted: boolean;
  setOpen: (open: boolean) => void;
  setWeights: (weights: SkinWeights) => void;
  setPainted: (painted: boolean) => void;
  /** Ask for the measurement again after it failed. */
  retry: () => void;
}

export const useSkin = create<SkinState>()((set) => ({
  source: null,
  file: null,
  status: "idle",
  report: null,
  open: false,
  weights: "meshy",
  painted: true,
  // Opening starts on the problem: Meshy's weights, painted.
  setOpen: (open) => set({ open, weights: "meshy", painted: true }),
  setWeights: (weights) => set({ weights }),
  setPainted: (painted) => set({ painted }),
  retry: () => set({ status: "idle" }),
}));
