# Pregen — gallery generation + optimization (TASK-06a)

Runs the curated prompt list (`prompts.ts`) through the shared five-stage
`lib/meshy/` pipeline state machine, downloads every GLB the moment its task
succeeds (Meshy's signed URLs die in 3 days), optimizes them with the
programmatic @gltf-transform NodeIO API, and writes `public/gallery/<slug>/`
plus `manifest.json` with real receipts. This script is also the project's
published example of driving the Meshy pipeline from Node — read
`runner.ts` first.

## How to run

```bash
# rebuild the retired v1 knight from the day-0 spike-output/: no network, no credits.
# Handy for testing the optimizer; it is not how the gallery was made.
npm run pregen -- --offline --out .pregen/offline

# LIVE: 41 credits per character (mesh 10, check 1, texture 10, rig 5, animate 15).
MESHY_API_KEY=msy_... npm run pregen

# try new prompts or models without touching public/gallery
MESHY_API_KEY=msy_... npm run pregen -- --out .pregen/gallery --only knight,astronaut

# rebuild the single-file downloads from the gallery files (free, offline)
npm run pregen:gameready

# QA every committed character (free, offline)
npx tsx scripts/pregen/check-gallery.mts
```

A live run makes four characters at a time. Both QA scripts take a gallery folder
as an argument, so a staged gallery can be checked before it replaces the real one.

Live runs are resumable per character: every pipeline snapshot is persisted
to `.pregen/runs/<slug>.json` (gitignored, versioned via `lib/meshy/storage`).
A crashed run restarts polling its stored task ids instead of re-spending
credits, and prompts already present in `manifest.json` are skipped. All eight
curated prompts are in the manifest today, so a live run has nothing to
do until you add a prompt or remove an entry.

A dropped request is retried on the next poll; after five in a row the run
stops and says why. If the rig check turns a mesh down, the next attempt makes
a new mesh, which costs 11 more credits. Each character gets two attempts.

## Optimization path chosen: meshopt + texture resize — NO KTX2

ARCHITECTURE §5 resolved "meshopt + texture resize + KTX2" for pregen, with
the note that **the <5s first-frame budget is the gate, not any specific
codec**, and that programmatic KTX2 requires the external `toktx` binary.
Measured on the spike knight (2026-08-03, API v1), meshopt alone clears the gate:

| file | raw | optimized | treatment |
|---|---|---|---|
| rig.glb | 8.49 MB | **2.44 MB** | dedup → prune → texture 2048→1024 PNG → meshopt |
| animate-*.glb ×5 | 8.50–8.56 MB each | **~33 KB each** | strip mesh/material/texture, keep named nodes + clip → meshopt |
| full character | ~51 MB | **~2.6 MB** | first playable frame = rig + idle ≈ 2.5 MB |

KTX2 is therefore **not** applied — it would add a native-binary dependency
for headroom we do not need. Revisit if a future character's rig lands over
~4 MB. The two clip insights doing the heavy lifting:

1. Meshy ships the full mesh and textures inside the animation GLB, but the
   app only reads its animations, so clips are stripped to animation-only
   files. API v2 returns all five clips in one GLB; `splitClips` cuts it back
   into one file per clip, in `ANIMATION_CLIPS` order, so the first frame waits
   for idle alone. It throws if the count isn't five.
2. `EXT_meshopt_compression` + `KHR_mesh_quantization` decode in drei's
   `useGLTF` out of the box; no loader changes needed.

## Receipts

`manifest.json` carries real numbers only: per-stage `consumed_credits` as
reported by each task, and generation seconds (each stage's create-to-finish
time, summed). All eight committed characters list the five v2 stages and total
41. The validator also accepts the v1 stage list, never a mix. Offline mode
rebuilds the retired v1 knight with his day-0 receipt (55 credits, 431s) and refuses to run without `spike-output/run.json` —
receipts are never invented.

## Files

- `index.ts` — CLI: mode selection, wiring, per-character loop
- `runner.ts` — drives one character through the `lib/meshy/` state machine
- `optimize.ts` — the NodeIO pass (rig vs clip treatments, codec decision)
- `manifest.ts` — `GalleryEntry` shape, validator, receipts, file writer
- `gameready.ts`: merges each character's rig + clips into one core-glTF file
- `check-gallery.mts`: the QA gate. Clips bind, walk and run travel along +Z, and
  the merged file needs no glTF extensions
- `offline.ts` — rebuilds the knight from `spike-output/` (zero network)
- `prompts.ts` — curated biped prompts (spike guidance baked in)
