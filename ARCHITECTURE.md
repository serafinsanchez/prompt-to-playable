# Architecture — Prompt to Playable

> Source of truth for system shape, stack decisions, data model, and cross-cutting concerns. Read before triaging architecturally-loaded specs. Append to the Trade-off log when material decisions change.
>
> **Slim by design.** This is a 3-day, no-database, no-auth demo; the one architecturally load-bearing area is the Meshy pipeline orchestration (§3–§4). API behavior reference: https://docs.meshy.ai (API v2). `llms-full.txt` is Meshy's own v2 docs dump, fetched 2026-12-31 from https://docs.meshy.ai/api/v2/llms-full.txt; the site wins if they differ.

**Last updated:** 2027-01-01
**Status:** V1 scope frozen; Meshy integration moved to API v2

**Verified live:** all eight gallery characters were generated on v2 on 2026-12-31 through this pipeline, at 41 credits each. (The knight went first, as a quad mesh, and was repaired by hand; see the Trade-off log.) Seven took 2.6 to 3 minutes from prompt to five clips; one waited on a slow animation task and took 5.4. The runs were driven from Node, not through the deployed app.

---

## 0. Context

See `docs/PRD.md`. Browser demo for indie web-game devs: text prompt → Meshy pipeline (mesh → rig check → texture → rig → animate) → playable third-person character. Pre-generated gallery gives instant payoff; BYO Meshy API key unlocks live generation. No accounts, no persistence beyond the visitor's browser.

---

## 1. Stack

| Layer | Choice | Notes |
|---|---|---|
| Language / runtime | TypeScript, Node 20+, ESM | |
| Framework | Next.js App Router (latest stable), React 19 | Static-first; the app is one page + API proxy |
| 3D | React Three Fiber + drei + three | Character controller is ecctrl on rapier |
| Styling | Tailwind v4, `@theme inline` tokens in `app/globals.css` | Per kit conventions; DESIGN.md governs |
| State | Zustand: the pipeline store, and a scene-only store for the skin check | The second holds nothing about a run or the key; no server state |
| Hosting / deploy | Vercel | Preview deploys per PR; prod = submission link |
| Database | **None** | Task ids in `localStorage` are the only persistence |
| Auth | **None** | BYO Meshy key, session-local (see §4) |
| Storage / files | Repo `public/gallery/` for pregenerated GLBs | Meshy assets expire in 3 days → download at pregen time, self-host |
| Asset pipeline | @gltf-transform/core + /functions, programmatic NodeIO API (meshopt, prune, resize textures) | Runs in pregen script; guards the <5s first-frame counter-metric. Tool of record settled by day-0 spike — not the CLI. No KTX2: meshopt alone clears the gate (`scripts/pregen/README.md`) |
| Background jobs / queues | **None** | Client orchestrates; serverless functions stay short-lived |
| Observability | Vercel defaults + structured `console.error` in proxy (no key/PII) | Nothing more for a 3-day demo |
| Testing | Vitest (state machine, fixture transports), Playwright with the proxy mocked, a11y smoke | Meshy retired its shared test-mode key on 2026-09-16, so there is no zero-credit live path. Fixture transports are the automated full-graph coverage; `scripts/spike/run-pipeline.ts` with a real key is the live check (41 credits) |

---

## 2. Data model

No persisted entities. Three client-side shapes matter:

| Shape | Lives in | Purpose / key fields |
|---|---|---|
| `PipelineRun` | Zustand + `localStorage` | One generation attempt: `prompt`, per-stage `{taskId, status, progress, precedingTasks, creditCost, modelUrl, thumbnailUrl, rigCheck, error, errorCode, haltReason}` for mesh / check / texture / rig / animate, timestamps, plus `meshApproved` and `discardedCredits` once the gate is used. Task ids make runs resumable after refresh (Meshy chains by task id). |
| `GalleryEntry` | `public/gallery/manifest.json` (build-time) | `slug`, `prompt`, `glbPath`, `creditTotal`, `generationSeconds`, per-stage credit breakdown, poly count. Written by pregen script only. Receipts record what a character really cost, so the parser also accepts v1 stage names, though no committed entry has them now. |
| `MeshyTask` | transient (API responses) | Mirror of Meshy's task object: `id`, `status` (PENDING → IN_PROGRESS → SUCCEEDED/FAILED/CANCELED), `progress`, `preceding_tasks`, `consumed_credits`, `task_error {code, message}`, and every result under `output`. Typed once in `lib/meshy/types.ts`. |

Conventions: no soft-delete, no audit, no multi-tenancy — nothing to apply them to. `localStorage` schema carries a `version` field so a breaking change can just invalidate old runs.

---

## 3. Service shape

- **Topology:** single Next.js app; all real logic client-side; serverless functions are a passthrough layer.
- **Modules:**

| Module | Owns | Exposes | Callers |
|---|---|---|---|
| `lib/meshy/` | Typed Meshy client, pipeline state machine, polling loop | `createPipeline()` (pass `run` to resume), `retryFailedStage()`, `stageRequests`, `createMeshyClient()`, `loadRun()`/`saveRun()`, stage/task types | Web app, `scripts/pregen/`, `scripts/spike/` (isomorphic — any Node script via the direct transport; the pregen script doubles as the "integration code" teaching artifact) |
| `app/api/meshy/[...path]/` | Proxy: header rewrite, passthrough, error mapping | Same surface as Meshy REST (`openapi/v2/*` only) | `lib/meshy/` client (browser transport) |
| `app/api/meshy-asset/` | GET-only asset passthrough: single-host allowlist (`assets.meshy.ai`), no key, redirects refused | `?url=` → streamed asset bytes | Browser loaders only — thumbnails, clip binding, downloads (via the `lib/meshy/assets.ts` rewrite applied at consumption boundaries; pipeline state keeps raw signed URLs so Node callers fetch directly) |
| `components/pipeline/` | Stage rail UI, API-call panel, key entry | React components | `app/page.tsx` |
| `lib/skin/` | Finding and repairing overstretched skin. Plain arrays: no three.js, no glTF, no DOM | `inspectSkin()`, `repairSkin()`, `measureSkin()`, and the names of the `_MESHY_*` attributes and `meshyTriangles` extra that gallery rigs carry (`original.ts`) | `scripts/pregen/`, the browser's skin worker |
| `lib/glb/` | Reading and rewriting GLBs | `skin.ts`, `merge.ts` (gltf-transform), `patch-skin.ts` (no library, runs in the browser) | `scripts/pregen/`, the skin check's download |
| `components/scene/` | R3F canvas, playground, character controller, clip binding, the skin check and its worker | `<Playground character={...}>`, `<SkinCheck download={...}>` | `app/page.tsx` |
| `scripts/pregen/` | Gallery generation + gltf-transform optimization + manifest | `npm run pregen` | Build-time only |

- **API style:** the proxy mirrors Meshy's REST exactly — no invented surface. `POST /api/meshy/openapi/v2/text-to-3d`, `GET /api/meshy/openapi/v2/tasks/{id}` etc. Rationale: the on-screen API panel shows *real Meshy paths*, and the proxy stays a 30-line passthrough instead of a bespoke API.
- **Error envelope:** Meshy's own error bodies pass through untouched, along with `Retry-After`; proxy adds `{ proxyError }` only for its own failures (missing key header, network).
- **Public/internal split:** everything public; the REST proxy refuses requests without a key header and allowlists Meshy paths only; the asset proxy is keyless by design (the signed query *is* the capability) and allowlists exactly one host with redirects refused (no open proxy either way).

---

## 4. Cross-cutting concerns

### Key handling (the auth section of this project)
- Key entered client-side; held in React state, mirrored to `sessionStorage` (survives reload, dies with the tab session; one keystroke to clear).
- Sent per request as `x-meshy-key`; proxy rewrites to `Authorization: Bearer` and forwards. Never stored, never logged, never in URLs.
- Tests never reach Meshy: they mock the proxy and use a made-up key. Meshy retired its shared test-mode key on 2026-09-16, so there is no zero-credit live path; the Playground (https://www.meshy.ai/api-playground) and a real key are the only ways to see a real response.

### Pipeline orchestration (the load-bearing area)
- Stage graph: `mesh(10c) → check(1c) → [visitor gate] → texture(10c) → rig(5c) → animate(15c)` = **41 credits/character**. Five stages, five tasks, all API v2.

| Stage | Call | Chains from | What it sends |
|---|---|---|---|
| `mesh` | `POST /openapi/v2/text-to-3d` | prompt | `meshy-t3`, `topology: "triangle"`, `should_texture: false`, 15,000 triangles, t-pose |
| `check` | `POST /openapi/v2/rigging/check` | mesh (`input_task_id`) | nothing else; returns riggable, animatable, body type, reasons |
| `texture` | `POST /openapi/v2/retexture` | mesh (`input_task_id`) | `meshy-7`, PBR, 2k, visitor prompt plus an anti-lettering steer |
| `rig` | `POST /openapi/v2/rigging` | texture (`input_task_id`) | biped, Mixamo skeleton, 1.7 m |
| `animate` | `POST /openapi/v2/animations` | rig (`rig_task_id`) | five `action_ids`; returns one GLB with five clips in that order |

- `stageRequests` in `lib/meshy/client.ts` is the single definition of every request body; the client posts it and the API panel displays it. v2 answers unknown parameters with a 400, so nothing speculative goes in a body.
- Chaining is always by task id — never download-and-reupload. Every read is `GET /openapi/v2/tasks/{id}`, whatever the task type.
- **The gate.** Browser machines pass `gateMesh: true`: once the mesh and its check are in (11c), the run waits at `awaiting-review`. Approve spends the remaining 30c. Re-roll discards the mesh and its verdict and keeps their credits in the total. A mesh the check turned down (`isPlayable`: riggable, animatable, biped) cannot be approved. Node runners never gate; there a "no" fails the run at `check`.
- **Progress: poll every 5s** through the proxy (`POLL_INTERVAL_MS`, matching the `Retry-After: 5` Meshy sends on unfinished tasks); Meshy's 0–100 `progress` field animates the stage rail. SSE consciously rejected (see Trade-off log). `preceding_tasks` is a queue position: 1 is next, and 0 means the task has left the queue (stored as null).
- Failure at any stage: halt pipeline, surface Meshy's `task_error.message` verbatim, branch copy on `task_error.code`, note that failed tasks auto-refund. Retry = `retryFailedStage(run)` (pure): it resets only the failed stage and reuses upstream task ids. Two exceptions: a check that worked and said no restarts from `mesh`, because asking again about the same mesh gets the same answer; and a run that halted because polling itself kept failing (`haltReason`) resumes the same task without spending again. Always a user click — never automatic.
- 429 handling distinguishes `rate_limit_exceeded` (`RateLimitExceededError`: exponential back-off, never sooner than `Retry-After`) from `pending_task_limit_reached` / `concurrent_task_limit_reached` (`TaskLimitReachedError`: surface "queue full, waiting", keep polling at the normal pace). Different copy, different behavior.
- `STORAGE_VERSION` is 4. Runs saved by the v1 app are discarded on load; their stages no longer exist.

### Caching
- Gallery GLBs: static assets with hashed filenames, served with the platform's default revalidating headers (no custom cache rule yet).
- REST proxy responses: `no-store` — task state must always be fresh.
- Asset proxy responses: `public, max-age=31536000, immutable` on success (a signed URL's content never changes; the cache key embeds the signature), `no-store` on error so a transient 403 is never pinned.

### Rate limiting (ours)
- None for V1. The REST proxy only forwards to Meshy with the caller's own key; Meshy's per-account limits are the real limiter. Revisit only if the demo goes viral enough to get the proxy abused as an open relay — path allowlist already blocks non-Meshy targets.
- The asset proxy is a partial exception, accepted for a demo: it is keyless, so abuse is bounded by *our* Vercel egress rather than the abuser's Meshy credits. Mitigations in place: single-host allowlist, redirects refused, and only holders of a valid signed URL (a bearer capability that expires in ~3 days) can fetch anything at all — unsigned requests get Meshy's 403, returned `no-store`.

### Secrets
- Server env: none required for runtime (proxy uses caller's key). Pregen script reads `MESHY_API_KEY` from local env only; never deployed.

### Testing
- Unit (Vitest): pipeline state machine against fixture transports — every branch: happy path, stage failure, both 429 flavors, resume-from-localStorage.
- Live check: `scripts/spike/run-pipeline.ts` with a real key, 41 credits. Run by hand, never in CI.
- E2E: kit's `tests/a11y.spec.ts` + one Playwright flow (load → gallery character controllable).
- No mocking of the state machine itself; only the transport is swapped.

### Migration & deploy
- No schema, no migrations. Deploy = Vercel push; rollback = redeploy previous build.

---

## 5. Evolution

### Reversibility map

| Decision | Reverse cost |
|---|---|
| Poll vs SSE | easy — transport is isolated in `lib/meshy/` |
| Client-side orchestration (no server jobs) | medium — server orchestration would need a queue + state store |
| Proxy mirrors Meshy paths (no bespoke API) | easy |
| Self-hosted pregen gallery | easy |
| Same-origin asset proxy for live assets | easy — one rewrite function (`lib/meshy/assets.ts`) applied at three browser consumption sites |
| Five clips on one skeleton | **hard mid-build** — the controller, scene, and credit budget all assume it → de-risked by day-0 spike |
| Pinned Meshy models and mesh budget | easy: constants in `lib/meshy/client.ts` |
| Mixamo skeleton for live runs | easy: the scene binds clips by the names in the files, not by a fixed bone list |

### Bets we're making

- **Bet:** AnimationClips from 5 separate Meshy animation tasks on the same rigged model bind cleanly to one skeleton client-side. **Held** on v1 (day-0 spike, then all 8 gallery characters). v2 returns the five clips in one file instead, and **held** there too: all 8 characters, with walk and run within 1 degree of straight ahead.
- **Bet:** Meshy text-to-3D + rig succeeds often enough on biped prompts that live generation feels reliable. **Held** on v1: 8/8 first-try rigs (the v1 QA log, in git history). On v2: 8 of 9 meshes passed the rig check, and every one that passed was rigged first try. The ninth faced backwards, the check said so, and the re-roll passed. *Trigger:* the rig check turns down more than ~30% of biped prompts → revisit the prompt scaffold and mesh parameters.
- **Bet:** ~55 credits/character fits the trial credit grant. **Closed:** the balance was topped up and the gallery finished at 8 characters. A v2 character costs 41.

### Deferred decisions

All three resolved by the day-0 spike (2026-08-03) — see the Trade-off log
entry and `scripts/spike/README.md` for evidence.

| Decision | Resolution |
|---|---|
| drei ecctrl vs hand-rolled rapier controller | **ecctrl first.** Clips are clean standard locomotion (idle/walk/run/jump loops on one skeleton, no retargeting) — nothing demands bespoke physics. Shipped on ecctrl; clip blending is ours, in `components/scene/`. |
| Remesh stage in live pipeline | **Was mandatory on v1** (refine output ~583k tris; rigging rejected >300k faces). **Gone since 2026-12-31:** the mesh is generated at its final triangle budget. |
| KTX2 texture compression (beyond meshopt) | **Not applied.** The spike called for it; measured during pregen, meshopt plus texture resize cleared the <5s first-frame gate without the extra native binary (`scripts/pregen/README.md`). Live-generation downloads stay raw. |

### Known wrong choices we're shipping anyway

- `sessionStorage` for the API key is weaker than an httpOnly cookie session — accepted because there are no accounts, the key is the user's own, entered knowingly, scoped to their tab, and the alternative adds a session layer to a 3-day demo. README will say exactly this.
- Polling wastes a few requests vs SSE on minutes-long tasks — accepted for simplicity; one request every 5s is negligible against Meshy's per-second limit.

---

## 6. Trade-off log

Append-only. Newest at the top.

### 2027-01-01 — Repair stretched skin ourselves, in the gallery build and in the browser
- **Problem:** auto-rigging gives each vertex a share of the bones near it, which are not always the ones it hangs from. Shields, backpacks and a goblin's jaw bent with the arms, and skin webbed at armpits and thighs. All eight gallery characters had it: 93 to 375 overstretched edges each, worst 16.3 cm.
- **Chose:** `lib/skin`, plain-array code with no three.js or glTF in it. It plays the character's own clips, finds edges that grow past a limit, and changes the weights behind them. One thing it removes outright: a thin strand welded between two limbs, which no weights can save (one in the gallery, 14 triangles of the puppet's). Pregen runs it on every rig. The browser runs the same code in a Web Worker: on a live character as soon as it is on stage, on a gallery character when someone opens the skin check.
- **Considered:** asking Meshy for better weights (rejected: no v2 endpoint or parameter for it, and re-rolling a rig costs credits with no promise of a better one); Blender (rejected: a visitor can't do it in this app); a general re-skin with heat or geodesic weights (rejected: it would redo the parts that already bend well); doing it in the proxy (rejected: the proxy stays a dumb passthrough).
- **Cost:** gallery rigs keep Meshy's weights as `_MESHY_*` attributes, and removed triangles in the mesh's `meshyTriangles` extra, so the app can show both, which adds 0.05 to 0.2 MB to each `rig.glb`. `character.glb` downloads carry only the repaired set. The check takes a few seconds of worker time.
- **Live downloads:** these were always Meshy's files as served, with no transform pass in the browser (§5, KTX2). Now there is one. Saving a live character repaired rewrites three accessors of Meshy's GLB in the browser (`lib/glb/patch-skin.ts`, no library). Meshy's own file is still offered untouched.
- **State:** `components/scene/skin-store.ts` is a second, scene-only Zustand store. The panel is DOM and the character lives in the canvas. Nothing about a run or the key goes in it.
- **Evidence:** 1,973 overstretched edges across the gallery down to 15 at the repair's 30 samples a second. `check-gallery.mts` measures at 60 and fails above 3.5 cm or 20 edges per character. It also fails when a part strays from what holds it to the body by more than 30% of its size (parts under 20 cm count as 20 cm): an early version of the repair fixed the stretch and left a collar piece floating 12 cm off a jacket.
- **Reversibility:** easy. Meshy's weights are in the files.

### 2026-12-31 — Meshy T3 for the mesh, in triangles
- **Chose:** `meshy-t3` with `topology: "triangle"` at 15,000 triangles. The mesh goes from 5 to 10 credits, a character from 36 to 41, and the gate from 6 to 11.
- **Considered:** staying on `meshy-t2.5` (rejected: it is the previous smart-topology model. Meshy's guide lists it for rigged characters, but the only reason it gives is that rigging with `include_fingers` rejects quads. This pipeline doesn't rig fingers, and triangles would satisfy it anyway); `meshy-7.5` (rejected: it is the high-detail model, about 2M faces for 20 credits, and rigging takes at most 380,000 triangles, so it would need the remesh stage back); T3 in its default quads (rejected on evidence, below).
- **Evidence:** the first T3 character was made in quads. Its rig GLB had all its PBR maps, but its animation GLB, the one file the app loads, had only base color, and every face was flat-shaded. The seven made in triangles kept every map and came back smooth-shaded. One quad run is a small sample; `check-gallery.mts` now fails any v2 character that is missing a map.
- **Reversibility:** easy (constants in `lib/meshy/client.ts`).
- **Related:** replaces the model choice in "Generate the mesh at its final size" below. The rest of that entry stands.

### 2026-12-31 — Gallery regenerated on v2, from the animation GLB alone
- **Chose:** all eight characters remade with the live pipeline. Pregen builds each one, body and clips, from the animation GLB, and no longer uses the rig GLB.
- **Considered:** the rig GLB for the body plus clips from the animation GLB, as on v1 (rejected: on v2 the two skeletons share bone names but their roots are 90 degrees apart, so the character plays lying on its back. `mergeCharacter` now refuses that pairing); keeping the v1 gallery (rejected: it advertised a pipeline that no longer exists).
- **Evidence:** `check-gallery.mts` passes on all eight, and each was played and looked at in the app. 339 credits in total: 8 × 41, plus 11 for the re-rolled samurai mesh. First playable frame is 0.7 to 1.4 MB, down from about 2.5 to 3.
- **Hand repair, disclosed:** the knight is the quad character. His missing maps were copied from his own rig GLB (same geometry and UVs) and his normals were smoothed, instead of paying for a second knight. A re-run of pregen would not reproduce that file.
- **Reversibility:** the v1 characters are in git history.

### 2026-12-31 — Everything moves to Meshy API v2
- **Chose:** every call is `openapi/v2/*`, and the proxy allowlist refuses anything else. All reads go through `GET /openapi/v2/tasks/{id}`, results sit under `task.output`, errors carry a stable `code`. New graph: mesh → check → texture → rig → animate, 36 credits instead of 55.
- **Considered:** staying on v1 until the deadline (rejected: a public demo that teaches a dying API teaches the wrong thing); swapping paths and keeping the preview → refine → remesh shape (rejected: preview and refine are part of what is being shut down).
- **Reason:** v1 and Text to 3D's preview/refine modes stop working on **2027-03-15**. `meshy-6`, the model we had pinned, is retired on **2027-01-28**.
- **Evidence:** one live run on 2026-12-31 (`scripts/spike/run-pipeline.ts`, "low-poly knight in full plate armor"): every stage succeeded first time, task-reported credits and the balance delta were both 36, and it took about 4.7 minutes (mesh 1.2 min, check 6 s, texture 1.2 min, rig 27 s, animate 1.6 min). One run is not an average, so UI copy still quotes no minutes up front. The 8 gallery characters are still the original v1 / meshy-6 generations, with their 55-credit receipts. What's left is TASK-13 in `docs/backlog.md`.
- **Reversibility:** none needed. v1 is going away.
- **Related:** supersedes the stage graph, parameters, and 429 names in the 2026-08-03 and 2026-08-04 entries below, which stay as history.

### 2026-12-31 — Generate the mesh at its final size; Meshy 7 for texture
- **Chose:** `meshy-t2.5` at 15,000 triangles in a t-pose, with no texture. Then Retexture with `meshy-7`: PBR maps at 2k, guided by the visitor's prompt.
- **Considered:** a dense mesh followed by a remesh, as before (rejected: an extra stage and extra credits to decimate a sculpt into what a smart-topology model builds directly, with edge flow meant for deformation); keeping the a-pose (rejected: arms clear of the torso give auto-skinning cleaner weights); `meshy-n1` for texture, which Meshy also suggests for characters (rejected: it needs a reference image, and this app takes text only; it also makes base color only, and the pipeline asks for PBR maps).
- **Reason:** Meshy's model guide recommends T2.5 for characters that will be rigged and animated. Model ids are pinned, not aliases, so runs repeat and the API panel shows a deliberate choice.
- **Evidence:** the live run came back at 15,023 triangles with real metallic, roughness and normal maps and no emission map. It asked for 4k, and each GLB weighed 23 MB: the normal map is a 4096 PNG too. Same price at 2k, about 8.7 MB when that file's maps are resized, so 2k is what we ask for.
- **Scene follow-up:** real metal maps rendered near-black under an environment light tuned for the gallery's unmapped rigs. Mapped materials now get their own, stronger environment level (`lightMappedMetals`).
- **Reversibility:** easy (constants in `lib/meshy/client.ts`).

### 2026-12-31 — Check the rig before paying for texture; the gate moves after it
- **Chose:** a 1-credit Rigging Check runs straight after the mesh, and the visitor's approve / re-roll pause comes after the check instead of after the mesh. The visitor decides with both the shape and the verdict in view. A mesh that failed the check cannot be approved, only re-rolled.
- **Considered:** gating on the mesh alone as before (rejected: a mesh that looks fine can still be unriggable, and that would surface only after the texture was paid for); checking after texturing (rejected: same verdict, 10 credits later); re-rolling automatically on a "no" (rejected: spending is always the visitor's click).
- **Reason:** finding out costs 6 credits instead of 16. Node runners have nobody to ask, so there a "no" fails the run at `check`.
- **Reversibility:** easy (stage order plus one option flag). It breaks saved runs, hence `STORAGE_VERSION` 4.

### 2026-12-31 — One animation task for all five clips
- **Chose:** a single Animation task with five `action_ids`. It returns one GLB with one clip per action, in the order asked. Clips are matched by position (`clipsByName` in `components/scene/clip-binding.ts`), since clip names are library keys.
- **Considered:** five tasks as before (rejected: same 15 credits, five task slots, and five downloads that each repeat the mesh and textures); one task plus the client-side GLB merger we had built (deleted: nothing in the app imported it, and Meshy now returns that file).
- **Confirmed live:** clips arrive in the order asked, and the GLB is the whole character: same mesh, textures and rest pose as the rig GLB. So the app loads that one file for both the rig and the clips, instead of downloading the character twice.
- **Trade-off:** the clips succeed or fail together, so retrying `animate` re-runs all five.
- **Reversibility:** easy. The gallery still ships one file per clip, and `CharacterSource` accepts both shapes.

### 2026-12-31 — Drop facing normalization; measure the gait instead
- **Chose:** play Meshy's clips as delivered. Deleted `components/scene/clip-facing.ts` and `lib/glb/facing-bake.ts`. Locomotion blending in `components/scene/` works from what the clips contain: walk and run stay in stride phase with each other, playback rate follows each clip's native ground speed measured when the character loads, the hips are anchored so a clip cannot carry the body away from its capsule, and the height of a jump comes from physics, not the clip.
- **Considered:** correcting the old offset with another constant (rejected: it would tune around a wrong premise); hand-set clip speeds (rejected: live characters have different proportions, so a number tuned on the knight is wrong for the next one).
- **Reason:** the old code took idle's hip angle as "forward". Idle is a bladed stance with the hips turned about 40 degrees; walk and run already head straight down +Z, measured at 0 degrees on the committed gallery. Matching every clip to idle and then adding a fixed 90 degree turn made characters walk about 50 degrees off their direction of travel, like a crab. Screenshots confirmed it.
- **Also affected:** the gallery's single-file `character.*.glb` downloads had the same turn baked in, so they were rebuilt from the committed clips at no credit cost. `lib/glb/gait.ts` now measures each walk and run's direction of travel, and `pregen:gameready` and `check-gallery.mts` refuse one that is off-axis. The live v2 knight measured under 1 degree on both.
- **Reversibility:** easy.
- **Related:** replaces the per-clip facing correction described in the US-01b and US-10 work.

### 2026-12-31 — Mixamo bones, no fingers
- **Chose:** rig with `skeleton_template: "mixamo"` and leave `include_fingers` off.
- **Considered:** turning fingers on (rejected: the whole rigging task fails when a hand has no separate fingers, and any prompt can produce mittens, claws, or hooks).
- **Reason:** a failed run costs the visitor far more than static fingers do, and none of the five clips depends on them. Mixamo names let a downloaded character retarget in Unity, Unreal, and Blender without a bone map.
- **Reversibility:** easy (one parameter), if a later check can tell that a mesh has usable hands.

### 2026-08-04 — Meshy POST params pinned after docs review
- **Chose:** preview now sends `ai_model=meshy-6` + `should_remesh=true` (meshy-6 defaults the remesh phase OFF, which silently discarded our quad/polycount request); remesh re-asserts `topology=quad` because its docs default is triangle and remesh output is what gets rigged; refine upgraded to `texture_resolution=4k` with the user prompt prepended to the anti-lettering steer (steer-only `texture_prompt` was dropping the character description). Rig sends `height_meters=1.7` explicitly.
- **Considered:** leaving preview's remesh phase implicit (rejected — meshy-6's default silently dropped topology/polycount, discovered via docs review not a live failure); leaving refine's `texture_prompt` as the anti-lettering steer only (rejected — drops the character description the visitor typed, PBR texture would ignore prompt intent).
- **Evidence:** verified against Meshy API docs, not a live run — no credits spent on this pass. API panel (`components/pipeline/api-descriptor.ts`, derive-don't-duplicate from `lib/meshy/client.ts`) mirrors every new param; `tests/api-panel.spec.ts` passes unchanged against the larger bodies; visual check at 1280px/375px shows the panel box holds (no overflow outside its border, copy-curl button stays reachable) — the JSON body itself does not line-wrap (`white-space: pre` + horizontal scroll inside the `<pre>`), so a long `texture_prompt` scrolls rather than wraps, same pre-existing behavior as any other stage.
- **Deferred:** animation `post_process.extract_armature` noted as a future payload optimization — changes response shape and clip binding, needs its own spike.
- **Reversibility:** easy (constants in `lib/meshy/client.ts`). — **Related:** 2026-08-03 Rig-first generation defaults entry; MESHY_CLAUDE.md deprecated-params gotcha.

### 2026-08-03 — Day-0 spike outcome: 5-clip merge holds; remesh stage mandatory
- **Chose:** keep the 5-clip plan (idle/walk/run/jump/emote as separate Animation tasks, merged client-side) — validated live, no fallback invoked. Insert remesh(30k) between refine and rig permanently. Pipeline = preview → refine → remesh → rig → animate ×5, **55c/character** (was 50).
- **Evidence:** one knight end-to-end; rig first-try success; all 5 clips bind to the rig skeleton with zero missing track targets and play via one AnimationMixer in `/spike` (`scripts/spike/README.md`).
- **Live-API corrections baked into `lib/meshy/`:** animations create is `{rig_task_id, action_id:int}` (action ids: idle 0, walk 30, run 14, jump 466, emote 28); rig/animate GLBs nest under `result.*` (`taskGlbUrl()` absorbs the shape split); rigging rejects >300k faces.
- **Operational findings:** shared remesh queue can hold a task `PENDING` for hours at peak (`preceding_tasks` 477–532 observed) — the stage rail should surface queue depth; raw GLBs are ~8.5 MB (textures dominate) → gallery pregen gets meshopt + KTX2; test-mode key cannot exercise rig/animate (dummy mesh fails pose estimation).
- **Credit reality:** balance 130 after spike (55c spent). Gallery at 8–12 × 55c = 440–660c does not fit — credit-request email drafted in `scripts/spike/README.md` (bet #3's trigger fired).
- **Deferred:** the remesh stage is documented in §4 but not yet in the state machine (`StageId`, `PIPELINE_STAGES`, `STAGE_CREDITS`, `LINEAR_STAGES` are all still 4-stage/50c). Tracked as TASK-11 in the backlog Inbox; blocks live-generation UI specs.
- **Reversibility:** n/a — evidence entry resolving the three deferred decisions above.

### 2026-08-03 — Progress transport: polling over SSE
- **Chose:** GET task every ~4s through the proxy.
- **Considered:** SSE `/:id/stream` passthrough.
- **Reason:** serverless-simple, resilient, and Meshy's `progress` field animates the UI fine at 4s on minutes-long tasks; SSE-through-proxy adds streaming plumbing plus a fallback poller anyway.
- **Reversibility:** easy. — **Related:** PRD §5 secondary metric.

### 2026-08-03 — Locomotion: 5 animation tasks, clips merged client-side
- **Chose:** idle/walk/run/jump/emote as separate Animation tasks (~15c), all clips bound to the rigged skeleton in the client.
- **Considered:** 2 clips (idle+walk); single showcase animation.
- **Reason:** movement feel is the demo's polish bet (PRD §4 confirmation); sliding-feet locomotion would undercut it.
- **Reversibility:** hard mid-build → de-risked by day-0 spike with explicit fallback ladder. — **Related:** PRD §3 cap. 1.

### 2026-08-03 — Client-orchestrated pipeline, stateless passthrough proxy
- **Chose:** browser runs the state machine; `/api/meshy/[...path]` is a ~30-line header-rewriting passthrough with a Meshy-path allowlist.
- **Considered:** server-side orchestration (queue + state store); direct browser calls (impossible — CORS-blocked by design).
- **Reason:** BYO key, Vercel function time limits, zero persistence requirement, and free resumability via task ids in `localStorage`.
- **Reversibility:** medium. — **Related:** PRD §6 stack constraint.

### 2026-08-03 — Gallery is build-time, self-hosted, meshopt-compressed
- **Chose:** pregen script → download GLBs immediately → gltf-transform → `public/gallery/` + manifest.json.
- **Considered:** hotlinking Meshy asset URLs (expire in 3 days — disqualified); runtime generation for gallery (slow, credit-hungry, kills the 15s metric).
- **Reason:** instant payoff, immutable caching, and the script doubles as published example code.
- **Reversibility:** easy. — **Related:** PRD §5 primary + counter-metric.

### 2026-08-03 — Asset downloads go through a same-origin asset proxy
- **Chose:** `/api/meshy-asset?url=` GET-only passthrough allowlisting exactly `https://assets.meshy.ai` (redirects refused); asset URLs are rewritten to proxy form at the browser consumption boundaries (`lib/meshy/assets.ts`, applied in `completion.ts` and `stage-rail.tsx`) — pipeline state and storage keep raw signed URLs so `lib/meshy/` stays isomorphic and Node callers (`scripts/pregen/`, `scripts/spike/`) fetch directly.
- **Considered:** fetching `assets.meshy.ai` directly from the browser (first live browser run proved it impossible — the asset host sends no `Access-Control-Allow-Origin`, so thumbnails silently degraded and the play swap-in crashed the page); widening the existing `/api/meshy/[...path]` allowlist (rejected — that proxy requires `x-meshy-key` and mirrors REST paths; asset URLs are their own auth via signed query).
- **Reason:** the signed query is a bearer capability, so the proxy needs no key handling; strict single-host allowlist prevents SSRF; success responses are `immutable` so browser/CDN caches absorb the thumbnail → swap-in → download repeat loads. Bonus: same-origin URLs make the `download` attribute actually honored.
- **Reversibility:** easy. — **Related:** US-05 CONTEXT CORS note ("verify, don't assume" — verified, it blocks); `CharacterBoundary` added so a failed character load (e.g. expired assets) degrades to the gallery instead of unmounting the app.

### 2026-08-03 — Live-run hardening: poll-failure cap, keyless-resume guard, thumbnail_url rail
- **Chose:** (1) the pipeline machine fails the active stage after `MAX_CONSECUTIVE_TICK_FAILURES` (5) consecutive unexpected tick errors — a resumed run whose task ids Meshy no longer holds (retention ~3 days) otherwise 404-polls forever with no retry/start-over affordance; success or either 429 flavor resets the count. (2) `hydrate()` restores a running run without starting the ticker when sessionStorage holds no key — polling keyless manufactured a "Key rejected" the visitor never earned; `setKey()` resumes via the existing `resumeTicker()` guard. (3) `StageState.thumbnailUrl?` (optional — pre-existing snapshots lack it) persists Meshy's `thumbnail_url`; the stage rail renders it in a plain `<img>` (no CORS check applies to image display) and only falls back to the GLB-snapshot renderer when absent, cutting the rail's live-run cost from ~66 MB of raw meshes to three small PNGs. The fallback path now also disposes material textures (Material.dispose() does not).
- **Considered:** always-visible "Start over" during running (weaker: leaves the unbounded poll loop); STORAGE_VERSION bump for the new field (unnecessary — additive and optional).
- **Reversibility:** easy. — **Related:** 2026-08-03 asset-proxy entry; live-run audit findings #1, #2, #8, #9.

### 2026-08-03 — Rig-first generation defaults + preview gate
- **Chose:** (1) every preview task sends `pose_mode: "a-pose"` + `topology: "quad"` and every refine sends an anti-lettering `texture_prompt` (constants in `lib/meshy/client.ts`, mirrored by the API panel's derive-don't-duplicate descriptor) — a live basketball-player run produced a mid-dunk pose, duplicated feet, and smudged jersey text, all rig-hostile; (2) the store scaffolds live prompts with character phrasing (`lib/meshy/prompt-craft.ts`) and the prompt bar surfaces advisory action-language/held-prop hints, never blocking; (3) browser machines pass `gatePreview: true` so the run pauses at a new `"awaiting-review"` status after preview succeeds — approve continues, re-roll resets the preview stage while folding its consumed credits into `PipelineRun.discardedCredits` (creditsSpent never understates). Node runners (pregen/spike) never gate — they loop on `"running"` and must not deadlock.
- **Considered:** `symmetry_mode`/`is_a_t_pose` (deprecated no-ops — rejected); silently stripping action words from prompts (rejected: misrepresents the visitor's prompt; hint + scaffold instead); STORAGE_VERSION bump (unnecessary — `previewApproved`/`discardedCredits` are additive-optional, and a v3 run resumed mid-preview just meets the gate late).
- **Reversibility:** easy (constants + one option flag). — **Related:** PRD §5 credit-respect; MESHY_CLAUDE.md deprecated-params gotcha; reference-guide.html text-to-3d parameter table.
