# Gallery QA log: API v2 regeneration (2026-12-31 UTC)

Generated live with `npm run pregen` on Meshy API v2: `meshy-t3` mesh, rig
check, `meshy-7` PBR texture at 2k, rig, and one five-clip animation task.
Credits and seconds in `manifest.json` come from the script. The v1 log and
characters are in git history.

## Credit ledger

| checkpoint | balance |
|---|---|
| before | **5175** |
| after | **4836** |
| **spent** | **339 = 8 × 41, plus 11 for one re-rolled mesh** |

The re-roll was the street samurai. His first mesh faced backwards and the rig
check turned it down ("The character faces away from the camera. Generate it
facing the front."), so it cost 11 credits instead of a full character.

## Per character

`npx tsx scripts/pregen/check-gallery.mts` passes on all eight: five clips that
bind, three PBR maps, walk and run within 1 degree of straight ahead, and skin
that holds together (below).

| character | credits | seconds | tris | rig | download |
|---|---|---|---|---|---|
| knight | 41 | 176 | 14,550 | 1.40 MB | 4.17 MB |
| robot-butler | 41 | 324 | 14,360 | 1.17 MB | 3.78 MB |
| goblin-scout | 41 | 158 | 15,262 | 0.84 MB | 2.50 MB |
| astronaut | 41 | 163 | 15,709 | 0.75 MB | 2.42 MB |
| shield-maiden | 41 | 159 | 15,020 | 1.31 MB | 3.53 MB |
| street-samurai | 41 | 155 | 15,095 | 0.75 MB | 2.27 MB |
| clockwork-puppet | 41 | 180 | 14,543 | 1.39 MB | 3.83 MB |
| desert-ranger | 41 | 174 | 15,108 | 1.19 MB | 3.06 MB |

The butler's extra time was one animation task that sat at 95%.

## Played and looked at

Every character was driven in the app and checked on idle, walk, run and wave:
upright, facing its direction of travel, materials reading as metal, cloth, skin
or wood. Planted feet slide 16 to 21% of ground speed
(`tests/unit/gallery-motion.test.ts` holds the limits).

## Skin stretch, found late and repaired (2027-01-01)

The first version of this log said no character tears. That was wrong: the test
behind it looked at three moments per clip and only at edges that grew by more
than 12 cm. Measured 30 times a second, all eight stretched. An edge counts when
it grows by more than 2 cm and more than 60% of its own length.

| character | edges before | worst before | edges after | worst after |
|---|---|---|---|---|
| knight | 324 | 10.4 cm | 3 | 3.0 cm |
| robot-butler | 93 | 4.3 cm | 0 | |
| goblin-scout | 320 | 9.1 cm | 3 | 2.1 cm |
| astronaut | 375 | 13.3 cm | 8 | 2.8 cm |
| shield-maiden | 367 | 16.3 cm | 1 | 2.3 cm |
| street-samurai | 139 | 5.0 cm | 0 | |
| clockwork-puppet | 138 | 5.5 cm | 0 | |
| desert-ranger | 217 | 6.1 cm | 0 | |

`npm run pregen:skin` made the repair from the files already here, for no
credits. Meshy's own weights stay in each `rig.glb`, so the app's skin check can
show both. `check-gallery.mts` measures again at 60 samples a second, which
finds a few more edges (36 in total, worst 3.3 cm), and fails a character over
3.5 cm or 20 edges, or with a part that comes away from the body. One rod of the puppet's, welded between both hands, was cut.

## The knight was repaired by hand

He was made first, as a quad mesh. His animation GLB came back with base color
only and flat-shaded faces. His metallic-roughness and normal maps were copied
from his own rig GLB (same geometry, same UVs) and his normals were smoothed.
The other seven were made as triangles and needed nothing.

## First frame

Rig plus the idle clip: 0.8 MB (astronaut) to 1.4 MB (the knight, who is the
default). Carrying both sets of weights costs 0.05 to 0.2 MB of that.
