## Learned User Preferences

- Prefers tracking work in the in-repo markdown backlog (`docs/backlog.md` inbox plus `docs/backlog/phase-*.md`) as the task system of record, aligned with backlog-intake / backlog-triage skills.
- Frontend UI work uses `/craft-ui` (visual review gate at 4 viewports); backend / infra work uses `kickoff-spec` (tests-pass gate). Triage tags each spec with `kind: ui | backend | infra` so dispatch is unambiguous.
- `DESIGN.md` at repo root is the source of truth for visual decisions (brand, tokens, type, motion, forbidden defaults). `CLAUDE.md` covers code; `DESIGN.md` covers pixels. Don't overload one with the other.
- If `DESIGN.md` does not exist, run the `design-md-builder` skill **before** any UI work. `/craft-ui` Phase 0 will halt without it.
- After any UI change, invoke the `design-reviewer` subagent ("have the design-reviewer check this"). It is read-only and produces a structured PASS / NEEDS CHANGES / FAIL report against `DESIGN.md`. Apply its diff suggestions, re-invoke, repeat until PASS.
- The Stop hook in `.claude/settings.json` runs `scripts/check-tokens.sh` automatically. If the script fails, fix the violations or update `DESIGN.md` via `/forbid` if the rule itself is wrong.
- Wants the newest Meshy models used. Before choosing or keeping a model, check the live guide (https://docs.meshy.ai/en/api/v2/models) for current releases instead of relying on memory.

## Learned Workspace Facts

- Next.js App Router + React Three Fiber + Tailwind v4 on Vercel; no database, no auth — the only persistence is Meshy task ids in `localStorage` and the visitor's API key in `sessionStorage`.
- Meshy API is CORS-blocked from browsers by design: all calls go through the `app/api/meshy/[...path]` passthrough proxy (path-allowlisted, key header rewritten, nothing stored). Every Meshy call is API v2 (`openapi/v2/*`). Behavior reference: https://docs.meshy.ai; `llms-full.txt` is Meshy's own v2 docs dump, fetched 2026-12-31 from https://docs.meshy.ai/api/v2/llms-full.txt; the site wins if they differ.
- `.gitignore` ignores `docs/`, although the existing files there are tracked. Edits to tracked docs commit normally; a new spec, plan or media file needs `git add -f` or it is silently left out.
- After changing `lib/skin/`, rerun `npm run pregen:skin`, then `npm run pregen:gameready`, then `npx tsx scripts/pregen/check-gallery.mts`. The browser picks up the new code by itself, but the committed gallery GLBs and their downloads stay as the old repair left them. All three are offline and spend no credits.

<!-- Add only durable, high-signal facts (not one-off debugging). Exclude secrets. -->
