/**
 * US-07: the completion-beat engine — pure sequencing logic behind the
 * signature stage-completion moment. The hook drives phases with timers;
 * the pure parts are tested here: transition detection, phase order, the
 * fill-hold override, the rail-advance gate.
 */

import { describe, expect, it } from "vitest";
import {
  ADVANCE_HOLD_MS,
  BEAT_STAGGER_MS,
  FILL_HOLD_MS,
  beatPresentation,
  nextPhase,
  startBeat,
  type Beat,
} from "../../components/pipeline/completion-beat";
import type { RowKind, RowPresentation } from "../../components/pipeline/stage-meta";

const row = (kind: RowKind, meta = ""): RowPresentation => ({ kind, meta });

const beat = (
  stage: Beat["stage"],
  target: Beat["target"] = "succeeded",
  phase: Beat["phase"] = "filling",
): Beat => ({ stage, target, phase });

describe("beat offsets", () => {
  it("derives from DESIGN.md tokens: fast fill hold, 60ms stagger scale", () => {
    expect(FILL_HOLD_MS).toBe(120);
    expect(BEAT_STAGGER_MS).toBe(60);
    // fill (120) → tick → +stagger thumbnail → +stagger rail advance
    expect(ADVANCE_HOLD_MS).toBe(FILL_HOLD_MS + 2 * BEAT_STAGGER_MS);
  });
});

describe("startBeat", () => {
  it("starts filling when a running stage lands, whichever way it lands", () => {
    // Failed and refused get equal weight with the tick.
    for (const target of ["succeeded", "refused", "failed"] as const) {
      expect(startBeat({ check: "running" }, { check: target })).toEqual(beat("check", target));
    }
  });

  it("detects queued → succeeded (a queued task can land off one poll)", () => {
    expect(startBeat({ texture: "queued" }, { texture: "succeeded" })).toEqual(beat("texture"));
  });

  it("ignores stages first observed already terminal (resume from storage)", () => {
    // Hydrating a half-done run must not replay old completions as beats.
    expect(startBeat({}, { mesh: "succeeded", rig: "failed" })).toBeNull();
  });

  it("ignores stages that had already landed, and non-terminal transitions", () => {
    expect(
      startBeat(
        { mesh: "succeeded", check: "pending", texture: "running" },
        { mesh: "succeeded", check: "running", texture: "queued" },
      ),
    ).toBeNull();
  });
});

describe("nextPhase", () => {
  it("walks filling → advancing → done", () => {
    const advancing = nextPhase(beat("mesh"));
    expect(advancing).toEqual(beat("mesh", "succeeded", "advancing"));
    expect(nextPhase(advancing!)).toBeNull();
  });
});

describe("beatPresentation — the fill hold", () => {
  it("holds a landing stage at running 100% while filling", () => {
    for (const target of ["succeeded", "refused"] as const) {
      const out = beatPresentation("check", row(target, "1c · 0:08"), 87, beat("check", target));
      expect(out).toEqual({ presentation: { kind: "running", meta: "100%" }, progress: 100 });
    }
  });

  it("holds a failing stage at running with its last real progress", () => {
    const out = beatPresentation("rig", row("failed", "failed"), 42, beat("rig", "failed"));
    expect(out).toEqual({ presentation: { kind: "running", meta: "42%" }, progress: 42 });
  });

  it("reveals the landed kind once the beat advances — tick/cross entrance plays", () => {
    const landed = row("succeeded", "5c · 1:22");
    const out = beatPresentation("mesh", landed, 100, beat("mesh", "succeeded", "advancing"));
    expect(out.presentation).toEqual(landed);
  });
});

describe("beatPresentation — the rail-advance gate", () => {
  it("holds the next row at pending through both phases, running or queued", () => {
    for (const phase of ["filling", "advancing"] as const) {
      for (const next of [row("running", "3%"), row("queued", "#3 in queue")]) {
        const out = beatPresentation("animate", next, 3, beat("rig", "succeeded", phase));
        expect(out).toEqual({ presentation: { kind: "pending", meta: "" }, progress: 0 });
      }
    }
  });

  it("never rewrites landed rows on either side of the beat", () => {
    const landed = row("succeeded", "10c · 0:58");
    expect(beatPresentation("texture", landed, 100, beat("mesh")).presentation).toEqual(landed);
    expect(beatPresentation("mesh", landed, 100, beat("texture")).presentation).toEqual(landed);
  });

  it("passes rows through untouched when no beat is active", () => {
    const out = beatPresentation("texture", row("running", "42%"), 42, null);
    expect(out).toEqual({ presentation: { kind: "running", meta: "42%" }, progress: 42 });
  });
});
