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
bind, three PBR maps, and walk and run within 1 degree of straight ahead.

| character | credits | seconds | tris | rig | download |
|---|---|---|---|---|---|
| knight | 41 | 176 | 14,550 | 1.21 MB | 4.17 MB |
| robot-butler | 41 | 324 | 14,360 | 1.10 MB | 3.78 MB |
| goblin-scout | 41 | 158 | 15,262 | 0.78 MB | 2.50 MB |
| astronaut | 41 | 163 | 15,709 | 0.66 MB | 2.42 MB |
| shield-maiden | 41 | 159 | 15,020 | 1.23 MB | 3.53 MB |
| street-samurai | 41 | 155 | 15,095 | 0.70 MB | 2.27 MB |
| clockwork-puppet | 41 | 180 | 14,543 | 1.32 MB | 3.83 MB |
| desert-ranger | 41 | 174 | 15,108 | 1.13 MB | 3.06 MB |

The butler's extra time was one animation task that sat at 95%.

## Played and looked at

Every character was driven in the app and checked on idle, walk, run and wave:
upright, facing its direction of travel, materials reading as metal, cloth, skin
or wood. Planted feet slide 16 to 21% of ground speed
(`tests/unit/gallery-motion.test.ts` holds the limits). Skin stretch was
measured across all five clips and no character tears.

## The knight was repaired by hand

He was made first, as a quad mesh. His animation GLB came back with base color
only and flat-shaded faces. His metallic-roughness and normal maps were copied
from his own rig GLB (same geometry, same UVs) and his normals were smoothed.
The other seven were made as triangles and needed nothing.

## First frame

Rig plus the idle clip: 0.7 MB (astronaut) to 1.4 MB (clockwork puppet). The
default character, the knight, is about 1.2 MB.
