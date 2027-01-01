"use client";

import { useId, useState, type MouseEvent } from "react";
import { patchSkin } from "../../lib/glb/patch-skin";
import { repairLines, stretchLine } from "./skin-copy";
import { useSkin } from "./skin-store";
import type { SkinWeights } from "./skin-view";

const BUTTON =
  "rounded-md border px-3 py-1.5 font-mono text-xs uppercase tracking-caps transition-transform duration-(--duration-fast) ease-(--ease-stage) focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent active:scale-95 disabled:cursor-not-allowed disabled:opacity-60 disabled:active:scale-100 motion-reduce:transition-none";
const QUIET = "border-border bg-surface text-foreground enabled:hover:border-muted";
const PRESSED = "border-foreground bg-elevated text-foreground enabled:hover:border-muted";
/** One of two joined options. */
const OPTION =
  "flex-1 rounded-sm px-3 py-1.5 font-mono text-xs uppercase tracking-caps transition-transform duration-(--duration-fast) ease-(--ease-stage) focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent active:scale-95 motion-reduce:transition-none";

/**
 * After a mouse click, give the keyboard back to the character: with a button
 * still focused, Space would press it again instead of jumping. Keyboard users
 * (detail 0) keep their place.
 */
const click = (act: () => void) => (event: MouseEvent<HTMLButtonElement>) => {
  if (event.detail > 0) event.currentTarget.blur();
  act();
};

const WEIGHTS: [SkinWeights, string][] = [
  ["meshy", "As rigged"],
  ["repaired", "Repaired"],
];

/** A live character's file, as Meshy serves it and as the visitor should save it. */
export interface SkinDownload {
  url: string;
  filename: string;
}

/** Saves a live character with the repaired weights. Gallery files already have them. */
function SaveRepaired({ url, filename }: SkinDownload) {
  const report = useSkin((state) => state.report);
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");

  const save = async () => {
    if (!report) return;
    setState("saving");
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(String(response.status));
      const glb = patchSkin(new Uint8Array(await response.arrayBuffer()), report);
      const href = URL.createObjectURL(new Blob([glb], { type: "model/gltf-binary" }));
      Object.assign(document.createElement("a"), { href, download: filename }).click();
      setTimeout(() => URL.revokeObjectURL(href), 60_000);
      setState("idle");
    } catch {
      setState("failed");
    }
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <button
        type="button"
        data-testid="skin-save"
        onClick={click(() => void save())}
        disabled={!report || state === "saving"}
        className={`${BUTTON} ${QUIET}`}
      >
        {state === "saving" ? "Saving…" : "Save repaired GLB"}
      </button>
      {state === "failed" && (
        <p role="alert" className="font-mono text-xs text-error">
          The file didn&apos;t come back. Try again.
        </p>
      )}
    </div>
  );
}

function Findings() {
  const { source, status, report, weights, painted, setWeights, setPainted, retry } = useSkin();

  if (status === "failed") {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3">
        <p className="font-mono text-xs text-error">The check didn&apos;t finish.</p>
        <button type="button" data-testid="skin-retry" onClick={click(retry)} className={`${BUTTON} ${QUIET}`}>
          Check again
        </button>
      </div>
    );
  }
  if (!source || !report) {
    return (
      <p role="status" data-testid="skin-measuring" className="font-mono text-xs text-muted">
        Playing five clips, measuring every edge.
      </p>
    );
  }
  const repaired = weights === "repaired";
  return (
    <>
      <div role="group" aria-label="Skin weights" className="flex gap-1 rounded-md border border-border p-1">
        {WEIGHTS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            data-testid={`skin-${value}`}
            aria-pressed={weights === value}
            onClick={click(() => setWeights(value))}
            className={`${OPTION} ${weights === value ? "bg-border text-foreground hover:bg-border/70" : "text-muted hover:text-foreground"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <p role="status" data-testid="skin-stretch" className="font-mono text-sm text-foreground">
        {stretchLine(report, weights)}
      </p>
      <button
        type="button"
        role="switch"
        data-testid="skin-paint"
        aria-checked={painted}
        onClick={click(() => setPainted(!painted))}
        className="group flex items-baseline justify-between rounded-sm px-1 py-1 font-mono text-xs text-muted transition-transform duration-(--duration-fast) ease-(--ease-stage) hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent active:scale-95 motion-reduce:transition-none"
      >
        Paint stretch red
        <span aria-hidden="true" className="uppercase tracking-caps text-foreground">
          {painted ? "On" : "Off"}
        </span>
      </button>
      {repaired ? (
        <ul data-testid="skin-repairs" className="flex flex-col gap-1 font-mono text-xs text-muted">
          {repairLines(report, source.rig.bones.map((bone) => bone.name)).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : (
        report.before.edges > 0 && (
          <p className="font-sans text-xs text-muted">
            Rigging ties each point to the nearest bones, not the part it belongs to, so an arm can drag a
            shield. Run and jump to see it. To avoid it, prompt for fitted clothes, empty hands and a bare back.
          </p>
        )
      )}
    </>
  );
}

/**
 * The skin check: where the character on stage overstretches, why, and the
 * same character repaired. Desktop only, like the other details over the scene.
 */
export function SkinCheck({ download }: { download: SkinDownload | null }) {
  const { source, file, open, setOpen } = useSkin();
  const panelId = useId();
  if (!source) return null;

  return (
    <div className="pointer-events-auto hidden min-h-0 flex-col items-start gap-3 md:flex">
      <button
        type="button"
        data-testid="skin-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={click(() => setOpen(!open))}
        className={`${BUTTON} shrink-0 ${open ? PRESSED : QUIET}`}
      >
        {open ? "Close skin check" : "Check the skin"}
      </button>
      {open && (
        <section
          id={panelId}
          aria-label="Skin check"
          data-testid="skin-panel"
          className="flex min-h-0 w-full flex-col gap-3 rounded-md border border-border bg-surface p-3 transition-[opacity,translate] duration-(--duration-normal) ease-(--ease-stage) starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none"
        >
          {/* Only this part scrolls, so Save stays in view on a short screen. */}
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
            <Findings />
          </div>
          {download?.url === file && download && <SaveRepaired key={download.url} {...download} />}
        </section>
      )}
    </div>
  );
}
