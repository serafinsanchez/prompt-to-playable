import { useEffect } from "react";
import type { SkinSource } from "./skin-source";
import { useSkin } from "./skin-store";
import { paintStretch, reportSkin, wearSkin } from "./skin-view";

declare global {
  interface Window {
    /** Test hook, like __ptpCharacterRig: the weights the character on stage wears. */
    __ptpSkinWeights?: () => "meshy" | "repaired";
  }
}

/**
 * Keeps the character's skin in step with the skin check. A live character is
 * measured and repaired as soon as it is on stage; a gallery one ships
 * repaired, so it is only measured when someone looks.
 */
export function useSkinCheck(source: SkinSource | null, file: string): void {
  const { status, report, open, weights, painted } = useSkin();
  const current = useSkin((state) => state.source === source);

  useEffect(() => {
    useSkin.setState({ source, file, status: "idle", report: null });
    window.__ptpSkinWeights = () => source?.mesh.userData.skinWeights ?? (source?.shipsRepaired ? "repaired" : "meshy");
    return () => {
      const state = useSkin.getState();
      if (state.source !== source) return;
      // The loader hands out this same mesh next time, so it leaves the stage repaired.
      if (source && state.report) wearSkin(source, state.report, "repaired");
      useSkin.setState({ source: null, file: null, status: "idle", report: null });
    };
  }, [source, file]);

  const wanted = source !== null && current && status === "idle" && (open || !source.shipsRepaired);
  useEffect(() => {
    if (!wanted) return;
    useSkin.setState({ status: "measuring" });
    const settle = (next: Partial<ReturnType<typeof useSkin.getState>>) => {
      if (useSkin.getState().source === source) useSkin.setState(next);
    };
    reportSkin(source).then(
      (found) => settle({ status: "ready", report: found }),
      () => settle({ status: "failed" }),
    );
  }, [wanted, source]);

  const worn = open ? weights : "repaired";
  useEffect(() => {
    if (!source || !current || !report) return;
    wearSkin(source, report, worn);
    if (!open || !painted) return;
    return paintStretch(source, (worn === "meshy" ? report.before : report.after).perVertex);
  }, [source, current, report, worn, open, painted]);
}
