"use client";

/**
 * US-07: the completion-beat engine. The store flips a whole poll's worth of
 * state atomically — stage succeeded, next stage running — so without help
 * the tick, thumbnail, and rail advance all render in the same frame. This
 * module lets the DISPLAY lag reality by the DESIGN.md beat: ring holds its
 * filled arc (120ms) → tick lands → thumbnail clips in (+60ms, CSS delay) →
 * the rail's running highlight advances (240ms). Presentation only — the
 * store and pipeline logic never wait on it.
 *
 * One beat at a time: stages are strictly sequential and a tick lands at most
 * one of them. Pure engine (startBeat / nextPhase / beatPresentation) + a thin
 * timer-driving hook. Reduced motion creates no beats at all: display equals
 * reality instantly, states stay fully legible.
 */

import { useEffect, useState } from "react";
import { PIPELINE_STAGES, type PipelineRun, type StageId } from "../../lib/meshy/types";
import { usePrefersReducedMotion } from "../scene/use-prefers-reduced-motion";
import { rowPresentation, type RowKind, type RowPresentation } from "./stage-meta";

/** Ring holds its completed fill this long before the tick lands (--duration-fast). */
export const FILL_HOLD_MS = 120;
/** DESIGN.md: 60ms stagger between children — the beat's offset scale. */
export const BEAT_STAGGER_MS = 60;
/** Fill → tick → +stagger thumbnail → +stagger rail advance. */
export const ADVANCE_HOLD_MS = FILL_HOLD_MS + 2 * BEAT_STAGGER_MS;

const TERMINAL = ["succeeded", "refused", "failed"] as const;
type Terminal = (typeof TERMINAL)[number];

export interface Beat {
  stage: StageId;
  target: Terminal;
  /** filling: ring shows its completed arc; advancing: tick landed, rail still held. */
  phase: "filling" | "advancing";
}

export type RowKinds = Partial<Record<StageId, RowKind>>;

const isTerminal = (kind: RowKind | undefined): kind is Terminal =>
  (TERMINAL as readonly (RowKind | undefined)[]).includes(kind);

/** A beat for the stage that landed since the last observation, if one did. */
export function startBeat(prev: RowKinds, next: RowKinds): Beat | null {
  for (const stage of PIPELINE_STAGES) {
    const before = prev[stage];
    const target = next[stage];
    // No `before` means first observation (hydrate/resume) — history, not news.
    if (before === undefined || isTerminal(before) || !isTerminal(target)) continue;
    return { stage, target, phase: "filling" };
  }
  return null;
}

/** filling → advancing → done. */
export function nextPhase(beat: Beat): Beat | null {
  return beat.phase === "filling" ? { ...beat, phase: "advancing" } : null;
}

/**
 * The display mapping. `actual` is the truthful presentation (backpressure
 * override already applied); `progress` is the stage's real percent.
 */
export function beatPresentation(
  stage: StageId,
  actual: RowPresentation,
  progress: number,
  beat: Beat | null,
): { presentation: RowPresentation; progress: number } {
  if (beat?.stage === stage && beat.phase === "filling") {
    // The fill: a landing ring completes to 100; a failing one freezes
    // where it died. Either way it still reads as running for one breath.
    const held = beat.target === "failed" ? progress : 100;
    return {
      presentation: { kind: "running", meta: `${String(held)}%` },
      progress: held,
    };
  }

  if (
    beat !== null &&
    (actual.kind === "running" || actual.kind === "queued") &&
    PIPELINE_STAGES.indexOf(beat.stage) < PIPELINE_STAGES.indexOf(stage)
  ) {
    // Held back until the beat resolves — the rail advances as a step
    // of the choreography, not as a side effect of the poll.
    return { presentation: { kind: "pending", meta: "" }, progress: 0 };
  }

  return { presentation: actual, progress };
}

function currentKinds(run: PipelineRun | null): RowKinds {
  if (run === null) return {};
  return Object.fromEntries(
    PIPELINE_STAGES.map((stage) => [stage, rowPresentation(run.stages[stage]).kind]),
  );
}

interface BeatTrack {
  /** run.startedAt of the run these kinds belong to. */
  runKey: number | null;
  kinds: RowKinds;
  beat: Beat | null;
}

/**
 * Timer driver. Observes the run's kinds during render (the codebase's
 * render-time-adjustment pattern — no setState-in-effect), starts a beat on a
 * fresh terminal transition, and walks it filling → advancing → gone on the
 * DESIGN.md offsets. Returns the active beat for beatPresentation.
 */
export function useCompletionBeat(run: PipelineRun | null): Beat | null {
  const reducedMotion = usePrefersReducedMotion();
  const [track, setTrack] = useState<BeatTrack>({ runKey: null, kinds: {}, beat: null });

  // Render-time observation: diff the store's truth against the last look.
  const kinds = currentKinds(run);
  const runKey = run?.startedAt ?? null;
  const sameRun = runKey === track.runKey;
  if (!sameRun || PIPELINE_STAGES.some((stage) => kinds[stage] !== track.kinds[stage])) {
    const started = sameRun && !reducedMotion ? startBeat(track.kinds, kinds) : null;
    // A retry or re-roll resets the stage: its beat vanishes with it — no debris.
    const live =
      sameRun && track.beat !== null && kinds[track.beat.stage] === track.beat.target
        ? track.beat
        : null;
    setTrack({ runKey, kinds, beat: started ?? live });
  }

  const { beat } = track;
  useEffect(() => {
    if (beat === null) return;
    const timer = setTimeout(
      () =>
        setTrack((current) =>
          current.beat === beat ? { ...current, beat: nextPhase(beat) } : current,
        ),
      beat.phase === "filling" ? FILL_HOLD_MS : ADVANCE_HOLD_MS - FILL_HOLD_MS,
    );
    return () => clearTimeout(timer);
  }, [beat]);

  return beat;
}
