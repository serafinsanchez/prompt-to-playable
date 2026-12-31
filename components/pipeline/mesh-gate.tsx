"use client";

/**
 * Mesh gate — the blockout review. The machine pauses at "awaiting-review"
 * once the untextured mesh and its rig check are in; the rest of the spend
 * (texture → rig → animate) waits for a human eye. Approve continues; re-roll
 * discards the mesh (spend stays counted — honesty over comfort) and builds a
 * fresh one. When the check says no, approving would only buy a failed rig, so
 * the button is gone and re-roll takes over as the primary action. Start over is
 * here because a re-roll repeats the prompt: it is the only way out for a prompt
 * the check keeps turning down. Keyless or rejected-key restores can look but
 * not spend: the store guards both, so approve and re-roll disable for both.
 */

import { useEffect, useRef, useState } from "react";
import { describeRigCheck, isPlayable } from "../../lib/meshy/pipeline";
import { GATE_CREDITS, TOTAL_CREDITS } from "../../lib/meshy/types";
import { usePrefersReducedMotion } from "../scene/use-prefers-reduced-motion";
import { meshArtifacts } from "./artifacts";
import { ArtifactLightbox } from "./artifact-lightbox";
import { usePipeline } from "./use-pipeline";

const PRIMARY =
  "rounded-md bg-accent px-3 py-2 font-mono text-xs uppercase tracking-caps text-accent-foreground shadow-[0_0_20px_-6px_var(--color-accent)] transition-transform duration-(--duration-fast) ease-(--ease-stage) hover:bg-accent/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-elevated active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none motion-reduce:transition-none motion-reduce:active:scale-100";
const SECONDARY =
  "rounded-md border border-border px-3 py-2 font-mono text-xs uppercase tracking-caps text-muted transition-transform duration-(--duration-fast) ease-(--ease-stage) hover:border-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none motion-reduce:active:scale-100";

export function MeshGate() {
  const run = usePipeline((state) => state.run);
  const apiKey = usePipeline((state) => state.apiKey);
  const keyError = usePipeline((state) => state.keyError);
  const approve = usePipeline((state) => state.approveMesh);
  const reroll = usePipeline((state) => state.rerollMesh);
  const startOver = usePipeline((state) => state.startOver);
  const [thumbState, setThumbState] = useState<"loading" | "loaded" | "failed">("loading");
  const [enlarged, setEnlarged] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  const containerRef = useRef<HTMLDivElement>(null);

  const gated = run?.status === "awaiting-review";

  // The gate can appear above the visitor's scroll position (mobile bottom
  // sheet especially) — bring it into view or the pipeline just looks stalled.
  useEffect(() => {
    if (!gated) return;
    containerRef.current?.scrollIntoView({
      block: "nearest",
      behavior: reducedMotion ? "auto" : "smooth",
    });
  }, [gated, reducedMotion]);

  if (!gated || run === null) return null;

  const thumbnail = run.stages.mesh.thumbnailUrl;
  const check = run.stages.check.rigCheck;
  const playable = check !== null && isPlayable(check);
  // Mirrors the store's own approve/reroll guards: no key, or a rejected key,
  // means the click would be silently swallowed — disable instead.
  const blocked = apiKey === "" || keyError !== null;

  return (
    <div
      ref={containerRef}
      data-testid="mesh-gate"
      // status: the run stopping to ask a question is exactly what a screen
      // reader needs announced.
      role="status"
      className="flex flex-col gap-3 rounded-md border border-border bg-elevated p-3"
    >
      <h3 className="font-mono text-xs uppercase tracking-caps text-accent">
        Mesh check
      </h3>
      {/* Above the thumbnail: on a phone, anything below it starts off screen,
          and a missing approve button needs its reason next to it. */}
      <p
        data-testid="gate-verdict"
        className={`font-mono text-xs ${playable ? "text-success" : "text-warning"}`}
      >
        {playable
          ? "Rig check: riggable, two legs."
          : `Rig check: no. ${check !== null ? describeRigCheck(check) : ""}`}
      </p>

      {/* Meshy's pre-rendered PNG, big enough to judge pose and symmetry. The
          aspect box is reserved up front so the image decoding never shoves
          the buttons under the pointer; it pulses while loading and the image
          clips in (the 220ms completion beat). Signed URLs die in ~3 days —
          a dead image collapses the box; the rail's thumbnail still works. */}
      {thumbnail !== null && thumbState !== "failed" && (
        <button
          type="button"
          data-testid="gate-enlarge"
          aria-label="Enlarge mesh"
          onClick={() => {
            setEnlarged(true);
          }}
          className={`block aspect-square w-48 self-center cursor-zoom-in md:w-full overflow-hidden rounded-sm border border-border bg-background transition-colors duration-(--duration-fast) ease-(--ease-stage) hover:border-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent active:scale-95 active:border-accent motion-reduce:transition-none motion-reduce:active:scale-100 ${
            thumbState === "loading" ? "animate-pulse motion-reduce:animate-none" : ""
          }`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- signed Meshy PNG; next/image optimizes nothing here */}
          <img
            src={thumbnail}
            alt="Untextured mesh, ready for review"
            draggable={false}
            onLoad={() => setThumbState("loaded")}
            onError={() => setThumbState("failed")}
            className={
              thumbState === "loaded"
                ? "size-full object-cover transition-[transform,opacity] duration-(--duration-normal) ease-(--ease-stage) starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none"
                : "hidden"
            }
          />
        </button>
      )}

      {enlarged && (
        <ArtifactLightbox
          artifacts={meshArtifacts(run)}
          initialIndex={0}
          onClose={() => {
            setEnlarged(false);
          }}
        />
      )}

      {playable ? (
        <>
          <p className="font-mono text-xs text-foreground">
            Bare geometry, no color yet. Standing in a T-pose? Two arms, two
            legs? Hands empty and clear of the body?
          </p>
          <p className="font-mono text-xs text-muted">
            {TOTAL_CREDITS - GATE_CREDITS} credits ride on this mesh.
          </p>
        </>
      ) : (
        <p className="font-mono text-xs text-foreground">
          A re-roll repeats the same prompt. Start over to change it.
        </p>
      )}

      {blocked && (
        <p data-testid="gate-keyless" className="font-mono text-xs text-muted">
          Add your key to decide.
        </p>
      )}

      {/* The phone sheet is shorter than the gate: pin the decision to its
          bottom edge (past its padding) so the run never stops with no visible
          way on. */}
      <div className="sticky -bottom-4 -mx-3 -mb-3 flex flex-wrap gap-2 rounded-b-md border-t border-border bg-elevated p-3 md:static md:m-0 md:border-t-0 md:p-0">
        {playable && (
          <button
            type="button"
            data-testid="gate-approve"
            onClick={approve}
            disabled={blocked}
            className={PRIMARY}
          >
            Looks right
          </button>
        )}
        <button
          type="button"
          data-testid="gate-reroll"
          onClick={reroll}
          disabled={blocked}
          className={playable ? SECONDARY : PRIMARY}
        >
          Re-roll — {GATE_CREDITS}c
        </button>
        <button
          type="button"
          data-testid="start-over"
          onClick={startOver}
          className={SECONDARY}
        >
          Start over
        </button>
      </div>
    </div>
  );
}
