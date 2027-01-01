/**
 * US-05 pure logic: prompt slug, generated CharacterSource extraction,
 * download plan (filenames from the prompt slug), 3-day expiry, and the
 * completion receipt copy. All against fixture runs — no network, no DOM.
 */

import { describe, expect, it } from "vitest";
import {
  ASSET_EXPIRY_MS,
  completionReceipt,
  downloadPlan,
  generatedCharacterSource,
  PLAYGROUND_URL,
  promptSlug,
  runAssetsExpired,
} from "../../components/pipeline/completion";
import {
  PIPELINE_STAGES,
  type PipelineRun,
  type StageId,
  type StageState,
} from "../../lib/meshy/types";

const START = 1_700_000_000_000;
const SIX_MINUTES = 6 * 60_000;

function stage(id: StageId, modelUrl: string | null): StageState {
  return {
    stage: id,
    status: "succeeded",
    taskId: `task-${id}`,
    progress: 100,
    precedingTasks: null,
    creditCost: 5,
    modelUrl,
    thumbnailUrl: null,
    startedAt: START,
    completedAt: START + 60_000,
    error: null,
    errorCode: null,
    rigCheck: null,
    haltReason: null,
  };
}

function succeededRun(overrides: Partial<PipelineRun> = {}): PipelineRun {
  const stages = Object.fromEntries(
    PIPELINE_STAGES.map((id) => [id, stage(id, `https://assets.example/${id}.glb`)]),
  ) as Record<StageId, StageState>;
  return {
    prompt: "A Sky Knight, with big wings!",
    status: "succeeded",
    stages,
    startedAt: START,
    completedAt: START + SIX_MINUTES,
    creditsSpent: 41,
    waitingForQueue: false,
    rateLimitBackoffMs: null,
    nextPollAt: null,
    ...overrides,
  };
}

describe("promptSlug", () => {
  it("lowercases, hyphenates, and strips punctuation", () => {
    expect(promptSlug("A Sky Knight, with big wings!")).toBe(
      "a-sky-knight-with-big-wings",
    );
  });

  it("collapses runs of separators and trims edge hyphens", () => {
    expect(promptSlug("  robot -- butler  ")).toBe("robot-butler");
  });

  it("falls back to 'character' when nothing survives", () => {
    expect(promptSlug("!!!")).toBe("character");
  });

  it("caps very long prompts without a trailing hyphen", () => {
    const slug = promptSlug("word ".repeat(30));
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug.endsWith("-")).toBe(false);
  });
});

describe("generatedCharacterSource", () => {
  it("loads the animate GLB once for both slots — it is the whole character", () => {
    expect(generatedCharacterSource(succeededRun())).toEqual({
      rig: "https://assets.example/animate.glb",
      clips: "https://assets.example/animate.glb",
    });
  });

  it("proxies real assets.meshy.ai URLs — browsers cannot fetch them cross-origin", () => {
    const run = succeededRun();
    const signed =
      "https://assets.meshy.ai/uid/tasks/animate/output/merged_animations.glb?Expires=1&Signature=s__&Key-Pair-Id=K1";
    run.stages.animate.modelUrl = signed;

    const url = `/api/meshy-asset?url=${encodeURIComponent(signed)}`;
    expect(generatedCharacterSource(run)).toEqual({ rig: url, clips: url });
  });

  it("returns null when the animate URL is missing", () => {
    const run = succeededRun();
    run.stages.animate.modelUrl = null;
    expect(generatedCharacterSource(run)).toBeNull();
  });
});

describe("downloadPlan", () => {
  it("leads with the complete character, then the bare rig, filenames from the prompt slug", () => {
    expect(downloadPlan(succeededRun())).toEqual([
      {
        label: "five clips, as rigged",
        shortName: "character.glb",
        filename: "a-sky-knight-with-big-wings-character.glb",
        url: "https://assets.example/animate.glb",
      },
      {
        label: "no clips",
        shortName: "rig.glb",
        filename: "a-sky-knight-with-big-wings-rig.glb",
        url: "https://assets.example/rig.glb",
      },
    ]);
  });

  it("proxies real assets.meshy.ai URLs so the download attribute is honored same-origin", () => {
    const run = succeededRun();
    const signed =
      "https://assets.meshy.ai/uid/tasks/animate/output/model.glb?Expires=1&Signature=s__&Key-Pair-Id=K1";
    run.stages.animate.modelUrl = signed;

    expect(downloadPlan(run)[0]?.url).toBe(`/api/meshy-asset?url=${encodeURIComponent(signed)}`);
  });

  it("omits entries whose stage never produced a URL", () => {
    const run = succeededRun();
    run.stages.animate.modelUrl = null;
    expect(downloadPlan(run).map((entry) => entry.shortName)).toEqual(["rig.glb"]);
  });
});

describe("PLAYGROUND_URL", () => {
  it("is the playground's front door — a deeper page would tie us to one endpoint's flow", () => {
    expect(PLAYGROUND_URL).toBe("https://www.meshy.ai/api-playground");
  });
});

describe("runAssetsExpired", () => {
  it("is false the moment the run completes", () => {
    expect(runAssetsExpired(succeededRun(), START + SIX_MINUTES)).toBe(false);
  });

  it("is false one minute before the 3-day mark", () => {
    const now = START + SIX_MINUTES + ASSET_EXPIRY_MS - 60_000;
    expect(runAssetsExpired(succeededRun(), now)).toBe(false);
  });

  it("is true past the 3-day mark", () => {
    const now = START + SIX_MINUTES + ASSET_EXPIRY_MS + 60_000;
    expect(runAssetsExpired(succeededRun(), now)).toBe(true);
  });

  it("is false while the run has no completion timestamp", () => {
    const run = succeededRun({ completedAt: null });
    expect(runAssetsExpired(run, START + ASSET_EXPIRY_MS * 2)).toBe(false);
  });
});

describe("completionReceipt", () => {
  it("reads credits and rounded minutes — numbers are copy", () => {
    expect(completionReceipt(succeededRun())).toBe("41 credits. 6 minutes. Yours.");
  });

  it("uses seconds under a minute and singular forms", () => {
    const run = succeededRun({ creditsSpent: 1, completedAt: START + 42_000 });
    expect(completionReceipt(run)).toBe("1 credit. 42 seconds. Yours.");
  });

  it("singular minute at exactly one minute", () => {
    const run = succeededRun({ completedAt: START + 60_000 });
    expect(completionReceipt(run)).toBe("41 credits. 1 minute. Yours.");
  });
});
