/**
 * US-04: the request behind every pipeline stage, for display. The bodies come
 * from the same `stageRequests` the client posts, so the panel can't drift from
 * what was sent; this file only decides which task id each stage chains off.
 *
 * The visitor's key appears NOWHERE here by construction: these functions
 * take only the run snapshot. Display shows a masked header; the curl uses
 * a $MESHY_API_KEY env placeholder (ARCHITECTURE §4: never logged, never
 * displayed).
 */

import { stageRequests, type StageRequest } from "../../lib/meshy/client";
import { MESHY_API_BASE_URL } from "../../lib/meshy/transport";
import {
  STAGE_CREDITS,
  type PipelineRun,
  type StageId,
  type StageState,
} from "../../lib/meshy/types";
import { creditCount } from "./stage-meta";

/** What the display header masks the proxy key header to — fixed copy, never interpolated. */
export const MASKED_KEY_HEADER = "x-meshy-key: •••";

/** The stage's request, with `<mesh-task-id>`-style placeholders until the real ids exist. */
export function stageRequest(run: PipelineRun, stage: StageId): StageRequest {
  const taskId = (upstream: StageId): string =>
    run.stages[upstream].taskId ?? `<${upstream}-task-id>`;

  switch (stage) {
    case "mesh":
      return stageRequests.mesh(run.prompt);
    case "check":
      return stageRequests.check(taskId("mesh"));
    case "texture":
      return stageRequests.texture(taskId("mesh"), run.prompt);
    case "rig":
      return stageRequests.rig(taskId("texture"));
    case "animate":
      return stageRequests.animate(taskId("rig"));
  }
}

/** Runnable reproduction against the real host; key stays an env var. */
export function stageCurl(request: StageRequest): string {
  // Close-escape-reopen every single quote so prompts like "a knight's
  // sword" survive the shell ('…'\''…').
  const payload = JSON.stringify(request.body, null, 2).replace(/'/g, `'\\''`);
  return [
    `curl -X POST ${MESHY_API_BASE_URL}${request.path} \\`,
    `  -H "Authorization: Bearer $MESHY_API_KEY" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '${payload}'`,
  ].join("\n");
}

/** Credit line: published price until the task is terminal, then the truth. */
export function creditCopy(state: StageState, stage: StageId): string {
  if (state.status === "succeeded") {
    return `${creditCount(state.creditCost ?? 0)} consumed`;
  }
  if (state.status === "failed") {
    // Only claim auto-refund when the refund actually happened (cost 0).
    const cost = state.creditCost ?? 0;
    return cost > 0
      ? `${creditCount(cost)} consumed — no auto-refund reported`
      : `0 credits — failed tasks auto-refund`;
  }
  return creditCount(STAGE_CREDITS[stage]);
}
