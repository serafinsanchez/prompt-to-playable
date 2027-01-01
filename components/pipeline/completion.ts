/**
 * US-05 completion logic — pure, isomorphic, unit-tested. Maps a succeeded
 * PipelineRun onto (a) the scene's CharacterSource slot and (b) a download
 * plan with prompt-slug filenames. Meshy signed URLs die after ~3 days
 * (CLAUDE.md convention) — expiry is computed here so the UI can show honest
 * copy instead of broken buttons.
 */

import { proxiedAssetUrl } from "../../lib/meshy/assets";
import type { PipelineRun } from "../../lib/meshy/types";
import type { CharacterSource } from "../scene/clip-binding";
import { creditCount } from "./stage-meta";

/** Meshy keeps result assets ~3 days; past this the signed URLs 403. */
export const ASSET_EXPIRY_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Meshy's API playground, at its front door: per-endpoint pages move when the
 * API does. Its form state ignores URL params entirely (verified against
 * production in the CLI's --playground work) — the prompt travels via
 * clipboard, never the URL.
 */
export const PLAYGROUND_URL = "https://www.meshy.ai/api-playground";

const SLUG_MAX_LENGTH = 40;

/** "A Sky Knight!" → "a-sky-knight" — filenames a filesystem won't fight. */
export function promptSlug(prompt: string): string {
  const slug = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/, "");
  return slug === "" ? "character" : slug;
}

/**
 * The run's character for the stage. Meshy's animate GLB is the whole
 * character (same mesh, textures and rest pose as the rig GLB) plus all five
 * clips, so it fills both slots and the browser downloads it once. Null when
 * it's missing: no clips, no play affordance.
 */
export function generatedCharacterSource(run: PipelineRun): CharacterSource | null {
  const character = run.stages.animate.modelUrl;
  if (character === null) return null;
  // State holds raw signed URLs (isomorphic — Node pregen fetches them);
  // the browser loader needs the same-origin proxy form (CORS).
  const url = proxiedAssetUrl(character);
  return { rig: url, clips: url };
}

export interface DownloadEntry {
  /** Short mono label for the popover row. */
  label: string;
  /** The distinguishing part, shown in the row ("character.glb", "rig.glb"). */
  shortName: string;
  /** Suggested filename (browsers honor `download` same-origin only). */
  filename: string;
  url: string;
}

/**
 * The complete character first: mesh, textures, skeleton and all five clips
 * in one file. Then the bare rig, for people bringing their own clips. Stages that never produced a URL are omitted rather than
 * rendered broken.
 */
export function downloadPlan(run: PipelineRun): DownloadEntry[] {
  const slug = promptSlug(run.prompt);
  const files = [
    { label: "five clips, as rigged", shortName: "character.glb", url: run.stages.animate.modelUrl },
    { label: "no clips", shortName: "rig.glb", url: run.stages.rig.modelUrl },
  ];
  return files.flatMap(({ label, shortName, url }) =>
    url === null
      ? []
      : // Proxy form: same-origin, which is also what makes `download` honored.
        [{ label, shortName, filename: `${slug}-${shortName}`, url: proxiedAssetUrl(url) }],
  );
}

/** True once the run's assets are past Meshy's ~3-day retention window. */
export function runAssetsExpired(run: PipelineRun, now: number): boolean {
  return run.completedAt !== null && now - run.completedAt > ASSET_EXPIRY_MS;
}

/** "41 credits. 6 minutes. Yours." — the payoff line (DESIGN.md voice). */
export function completionReceipt(run: PipelineRun): string {
  const credits = creditCount(run.creditsSpent);
  if (run.startedAt === null || run.completedAt === null) {
    return `${credits}. Yours.`;
  }
  const seconds = Math.round((run.completedAt - run.startedAt) / 1000);
  const time =
    seconds < 60
      ? `${seconds} second${seconds === 1 ? "" : "s"}`
      : `${Math.round(seconds / 60)} minute${Math.round(seconds / 60) === 1 ? "" : "s"}`;
  return `${credits}. ${time}. Yours.`;
}
