# Prompt to Playable

**Type a character. Play it.**

![A brass robot butler generated from a text prompt, walking and waving on the playable stage](docs/media/hero.gif)

**[▶ Play it live](https://prompt-to-playable.vercel.app)** — no key, no signup. You're driving a character in about 15 seconds.

A browser demo that turns a text prompt into a playable game character with the [Meshy API](https://www.meshy.ai): untextured mesh → rig check → PBR texture → auto-rig → five animation clips — then the character drops into a third-person playground. Every stage shows the real API call that made it happen.

Bring your own Meshy key and it generates *your* character. 41 credits, and you approve the mesh after the first 11. The wait is the show: the pipeline rail streams progress, credits, and copyable `curl` for each stage.

MIT licensed. Built with Next.js, React Three Fiber, and the Meshy API.

## Quickstart (60 seconds)

```bash
git clone https://github.com/serafinsanchez/prompt-to-playable.git
cd prompt-to-playable
npm install
npm run dev
```

Open http://localhost:3000. The pre-generated gallery works with no key at all.

There is no free test key for the generation flow: Meshy retired its shared one on September 16, 2026. For real generation, get a key at [meshy.ai](https://www.meshy.ai) — the demo's key field sends it per-request from your browser session; the server never stores it.

## How the pipeline works

Five stages on Meshy's **v2** API, chained by task id: each stage hands its id to the next as `input_task_id` or `rig_task_id`. No downloading and re-uploading between stages.

| # | Stage | Endpoint | Key parameters | Credits |
|---|-------|----------|----------------|---------|
| 1 | Mesh | `POST /openapi/v2/text-to-3d` | `ai_model: "meshy-t3"`, `topology: "triangle"`, `should_texture: false`, `target_polycount: 15000`, `pose_mode: "t-pose"` | 10 |
| 2 | Rig check | `POST /openapi/v2/rigging/check` | `input_task_id` (the mesh) | 1 |
| 3 | PBR texture | `POST /openapi/v2/retexture` | `input_task_id` (the mesh), `texture_model: "meshy-7"`, `enable_pbr: true`, `texture_resolution: "2k"` | 10 |
| 4 | Auto-rig | `POST /openapi/v2/rigging` | `input_task_id` (the textured model), `skeleton_template: "mixamo"`, `height_meters: 1.7` | 5 |
| 5 | Animate | `POST /openapi/v2/animations` | `rig_task_id`, `action_ids` (idle, walk, run, jump, and a wave) | 15 |

**41 credits total.** The demo pauses after stage 2: you see the mesh and whether Meshy can rig it, 11 credits in, before the other 30 are spent. Failed tasks auto-refund. Every stage is a task you poll at `GET /openapi/v2/tasks/{id}` until `SUCCEEDED`. The last one returns a single GLB holding all five clips.

The first stage's request, exactly as the demo sends it for "a bronze knight" (the demo appends the pose and game-asset phrasing to every prompt):

```bash
curl -X POST https://api.meshy.ai/openapi/v2/text-to-3d \
  -H "Authorization: Bearer $MESHY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "prompt": "a bronze knight, full body game character, standing in a neutral pose, symmetrical, empty hands, no held objects, low-poly, game ready",
    "ai_model": "meshy-t3",
    "topology": "triangle",
    "should_texture": false,
    "target_polycount": 15000,
    "pose_mode": "t-pose",
    "target_formats": ["glb"]
  }'
```

Every request/response the demo makes is visible in the UI — the API panel next to each stage shows the live call with a copyable `curl` (key masked, always). Each stage's request is defined once, as `stageRequests` in [`lib/meshy/client.ts`](lib/meshy/client.ts): the client posts it and the panel displays it.

![The robot butler waving on stage beside the gallery, whose receipts list each stage's credit cost](docs/media/hero.png)

*Every number on a gallery receipt is what that character really cost and how long it really took.*

## A few implementation notes

- **The server never keeps your key.** It lives in browser `sessionStorage` and rides each request as a header through a dumb passthrough proxy (`app/api/meshy/[...path]`) that mirrors Meshy's real REST paths. No accounts, no database, nothing server-held.
- **Meshy's signed URLs expire after 3 days.** The gallery script downloads every file the moment its task succeeds, and the demo never treats a Meshy URL as permanent.
- **Rate limits are states, not errors.** `rate_limit_exceeded` backs off, honoring `Retry-After`. `pending_task_limit_reached` waits for a free slot and keeps polling. Each has its own copy in the rail.
- **The gallery is pre-generated** by [`scripts/pregen`](scripts/pregen), then optimized with gltf-transform so the first playable frame lands fast on ordinary broadband. All eight characters were made on the same v2 stages a visitor runs, at 41 credits each.
- **Live runs take about three minutes.** The eight gallery characters were made on December 31, 2026. Seven took 2.6 to 3 minutes each and one waited on a slow animation task for 5.4. Yours depends on Meshy's queue.
- **Ask Meshy T3 for triangles if you animate.** T3 makes quads by default. Our knight was made in quads, and he came back from the animation task with his metallic, roughness and normal maps gone. We put them back by hand. The seven characters made in triangles kept theirs.

## Why characters stretch, and how to fix yours

Auto-rigging ties each point of a mesh to the bones nearest to it. Nearest isn't always right. A shield on the back sits beside the arm, so the arm pulls on it. The inside of one thigh sits beside the other leg. In a T-pose nothing shows. In a run or a jump those points follow two bones that move apart, and the skin between them stretches.

Press **Check the skin** under the gallery. It plays all five clips, measures every edge, and paints what overstretches red, with the worst case in centimeters and the clip it happens in. **Repaired** shows the same character fixed. Characters you generate are repaired when they take the stage, and **Save repaired GLB** gives you that version. It costs no credits.

To avoid it in the first place, prompt for fitted clothes, empty hands and nothing on the back.

Deeper docs live in [`docs/`](docs/) — [PRD](docs/PRD.md), [architecture](ARCHITECTURE.md), and the build log.

## Built with

[Next.js](https://nextjs.org) (App Router) · [React Three Fiber](https://r3f.docs.pmnd.rs) + drei · [Meshy API](https://docs.meshy.ai) · Zustand · Tailwind v4

## License

[MIT](LICENSE)
