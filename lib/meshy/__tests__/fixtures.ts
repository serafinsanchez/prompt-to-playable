/**
 * Scripted fixture transport for client/pipeline tests — no key, no network.
 *
 * Pattern reproduced from the proven print-pipeline fixture transport: a table
 * keyed by "METHOD /path", each key holding an ordered list of responses;
 * repeat calls walk the list and the last entry repeats. An entry can also
 * throw a typed error to script 429s.
 *
 * v2 reads every task type from one route, so a GET key may name the exact
 * task (`GET /openapi/v2/tasks/mesh-0001`) or collapse the id
 * (`GET /openapi/v2/tasks/:id`). The exact key wins, which lets a whole run be
 * scripted per task without depending on poll order.
 */

import type { MeshyTask, MeshyTaskOutput, RigCheck, TaskStatus } from "../types";
import type { MeshyTransport, TransportInit } from "../transport";

export type FixtureEntry = { body: unknown } | { error: Error };

export type FixtureTable = Record<string, FixtureEntry[]>;

export interface RecordedCall {
  /** "METHOD /path" with a trailing task id collapsed to `:id`. */
  key: string;
  /** The path as requested, id included. */
  path: string;
  body: unknown;
}

/** Fixture ids look like `mesh-0001`, so a trailing one collapses to `:id`. */
export function fixtureKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${path.replace(/\/[a-z]+-\d{4}$/, "/:id")}`;
}

export function makeFixtureTransport(table: FixtureTable): {
  transport: MeshyTransport;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const counts = new Map<string, number>();

  const transport = async (path: string, init?: TransportInit): Promise<unknown> => {
    const method = (init?.method ?? "GET").toUpperCase();
    const key = fixtureKey(method, path);
    calls.push({ key, path, body: init?.body });

    const exactKey = `${method} ${path}`;
    const tableKey = table[exactKey] ? exactKey : key;
    const entries = table[tableKey];
    if (!entries || entries.length === 0) {
      throw new Error(`no fixture for "${exactKey}"`);
    }
    const seen = counts.get(tableKey) ?? 0;
    counts.set(tableKey, seen + 1);
    const entry = entries[Math.min(seen, entries.length - 1)]!;
    if ("error" in entry) throw entry.error;
    return entry.body;
  };

  return { transport, calls };
}

// ---------------------------------------------------------------------------
// Task builders — the v2 shape: every documented field present, null when empty
// ---------------------------------------------------------------------------

export function task(
  id: string,
  status: TaskStatus,
  extras: Partial<MeshyTask> = {},
): MeshyTask {
  return {
    id,
    status,
    progress: status === "SUCCEEDED" ? 100 : 0,
    preceding_tasks: null,
    consumed_credits: null,
    task_error: null,
    output: null,
    ...extras,
  };
}

/** What a create returns in v2: the new task itself, not a bare `{ result: id }`. */
export function created(id: string): MeshyTask {
  return task(id, "PENDING", { preceding_tasks: 1 });
}

function succeededWith(id: string, credits: number, output: MeshyTaskOutput): MeshyTask {
  return task(id, "SUCCEEDED", { consumed_credits: credits, output });
}

/** Text to 3D and Retexture: the GLB is under `output.model_urls`. */
export function succeeded(
  id: string,
  credits: number,
  glb = `https://assets.meshy.test/${id}.glb`,
): MeshyTask {
  return succeededWith(id, credits, {
    model_urls: { glb, fbx: null, obj: null, usdz: null, stl: null },
    thumbnail_url: null,
  });
}

/** A rig check that worked. Defaults to a playable biped; override to script a "no". */
export function checkSucceeded(
  id: string,
  verdict: Partial<RigCheck> = {},
  credits = 1,
): MeshyTask {
  return succeededWith(id, credits, {
    riggable: true,
    animatable: true,
    animation_type: "biped",
    reasons: [],
    ...verdict,
  });
}

/** Rigging: the GLB is under `output.rigged_character_glb_url`. */
export function rigSucceeded(id: string, credits: number): MeshyTask {
  return succeededWith(id, credits, {
    rigged_character_glb_url: `https://assets.meshy.test/${id}.glb`,
  });
}

/** Animation with `action_ids`: one GLB holding every clip. */
export function animationSucceeded(id: string, credits: number): MeshyTask {
  return succeededWith(id, credits, {
    animation_glb_url: `https://assets.meshy.test/${id}.glb`,
  });
}

export function failed(id: string, message: string, code: string | null = null): MeshyTask {
  // consumed_credits is always 0 on FAILED — Meshy auto-refunds.
  return task(id, "FAILED", {
    consumed_credits: 0,
    task_error: { code, message, doc_url: null },
  });
}
