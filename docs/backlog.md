# Backlog

Single source of truth for **what we might build**, **what is scheduled**, and **what is done**. Phase goals and acceptance criteria can live in `docs/ROADMAP.md` when you add it; this file tracks **work items** and **status**.

## How to use

1. **New ideas, bugs, chores** → add to **Inbox** below (or ask an agent to use backlog intake). Use prefixes `US-`, `BUG-`, `TASK-` and increment numbers per type.
2. **Triage** → move inbox items into the right **phase file** under `docs/backlog/`, or archive small fixes in `docs/backlog/inbox-archive.md`. During triage, tag every spec with a `kind:` so kickoff dispatches the right execution lane.
3. **Status** → update checkboxes / tables when work moves.

## Spec `kind`

Every triaged spec gets one. Drives which execution skill runs and which verification gate applies.

| `kind` | Use for | Execution | Verification gate |
|--------|---------|-----------|-------------------|
| `ui` | Visible interface work — pages, components, design system | `/craft-ui` | Visual review loop (4 viewports, rubric pass) |
| `backend` | API routes, data, business logic, server code | `kickoff-spec` | Tests pass |
| `infra` | Build, deploy, tooling, CI, dependencies | `kickoff-spec` | Tests pass + smoke check |

## Status key

| Marker | Meaning |
|--------|---------|
| `[ ]` | Not started |
| `[~]` | In progress |
| `[x]` | Done |
| `[!]` | Blocked |

## Phases

| Phase | Theme | Status | Work items |
|-------|-------|--------|------------|
| P0 | Foundation — prove the pipeline, stand the stage | **Complete** — 0 open / 4 done | `docs/backlog/phase-0-foundation.md` |
| P1 | The demo — playable gallery + live generation | **Open** — 1 open / 11 done, triaged 2026-08-03 | `docs/backlog/phase-1-the-demo.md` |
| P2 | Polish + content + ship | **Open** — 4 open / 4 done, triaged 2026-08-03 (US-08, US-09, US-10 added 2026-08-04) | `docs/backlog/phase-2-ship.md` |

## Inbox

_Untriaged items land here first._

_P0 items triaged 2026-08-03 → `docs/backlog/phase-0-foundation.md` #1–#4. P1 items triaged 2026-08-03 → `docs/backlog/phase-1-the-demo.md` #1–#8. P2 items triaged 2026-08-03 → `docs/backlog/phase-2-ship.md` #1–#5 (originals in `docs/backlog/inbox-archive.md`)._

### [ ] TASK-13: Finish verifying the live pipeline on Meshy API v2
**Description:** The eight gallery characters were made on API v2 on 2026-12-31 from Node and play in the app. These are the parts those runs did not cover. v1 stops working on 2027-03-15.
**Acceptance criteria:**
- [x] One prompt goes mesh → check → texture → rig → animate, and the character plays with all five clips on the right keys
- [x] Reported `consumed_credits` match `STAGE_CREDITS` (41 total)
- [x] End-to-end time is recorded (2.6 to 5.4 minutes, eight runs)
- [x] Test-mode key retried on v2: Meshy retired it on 2026-09-16, so every reference is gone
- [x] Texture at the 2k setting looks right in the scene
- [ ] One run started from the deployed app with a visitor key
- [ ] A mesh the rig check turns down is seen at the gate with usable copy
**Priority:** P1
**Notes:** Costs 41 credits. The rig check did turn down one mesh during the gallery run ("The character faces away from the camera. Generate it facing the front."), but Node has no gate, so nobody has seen that verdict in the live UI yet.
