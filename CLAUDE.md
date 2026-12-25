@AGENTS.md

# aderugy.fr — notes for Claude

Arthur's personal site and tools, plus the Windows desktop companion app, in one repo.
The README is the setup manual; this file is what you need to change code safely.

## Map

| Path | What |
|---|---|
| `src/app/` | Next.js App Router pages: `agenda`, `poker` (calculator, spots, trainers, hud, live, replayer), `maths`, `flashcards`, `jobs`, `projects`, `api/mcp` |
| `src/lib/` | Pure logic, unit-tested (`*.test.ts` beside the code) |
| `src/server/` | Server-only data access and actions (Supabase), including the MCP connector tools (`src/server/mcp/`) |
| `src/components/` | React components per tool |
| `supabase/migrations/` | SQL migrations, numbered `NNNN_name.sql` |
| `supabase/functions/` | Edge Functions (Google Calendar sync and push, web push); shared code and its tests in `_shared/` |
| `supabase/tests/` | pgTAP tests (`*_test.sql`) |
| `content/maths/` | Maths path content (MDX, YAML graph); see `docs/maths/` |
| `docs/<tool>/design.md` | Design notes per tool: read the one for the tool you touch |
| `tools/aderugy-desktop/` | The Windows app (Go + Wails + React). Its own `CLAUDE.md` |

**Shared code.** The desktop window imports the site's `src/` as `@/`. A change in
`src/components/poker/`, `src/lib/solver/`, `src/lib/hud/`, `src/lib/poker.ts` or
`src/app/globals.css` lands in both the site and the desktop app: check both.

## Commands

```bash
npm ci
npx next typegen           # generates PageProps / LayoutProps / RouteContext; tsc fails without it
npx tsc --noEmit
npx eslint .
npm test                   # node:test via tsx, ~5 s
npm run maths:check        # after editing content/maths/graph.yaml
```

The "Checks" workflow runs the same typegen, tsc, eslint and tests ("Web CI" job) when a
pull request touches the site. `scripts/ci/scope.mjs` decides what runs, for GitHub and for
Vercel: docs, `.claude/` and desktop-only changes skip the site checks and the Vercel build.
Vercel builds a preview of the other branches; there is no local `.env` in cloud sessions, so
`next build` and `next dev` against Supabase are not expected to work there.

## Rules that bite

- **Migrations** are applied by Supabase's GitHub integration as soon as they reach
  `main`. Always through a pull request (the "Backup database" check dumps the DB first),
  with a number no other open pull request uses ("Migration numbers" check). Add RLS and a
  pgTAP test for new tables, like the existing ones.
- **Merging desktop changes releases them.** A push to `main` touching the desktop paths
  builds and publishes a new `aderugy-desktop-v*` release that installed apps pick up
  automatically. Treat a desktop merge as a deploy.
- **The repository is public.** No secrets, dumps, or personal data (hands, notes) in
  commits, logs or artifacts.
- Next.js here is 16.x: read `node_modules/next/dist/docs/` before using an API you
  are not sure of (see AGENTS.md above).

## Product conventions (Arthur's decisions)

- Dense UI: icons and short words over sentences; hints go in tooltips.
- No text in the interface that explains how to use it (intro paragraphs, "click here to…",
  helper lines under controls). The design must be intuitive on its own: if it needs a
  sentence, rework it first. As a last resort, put the explanation in an info box opened
  from an ⓘ icon, closed by default and usable by touch. This applies to mockups too.
- Poker action colours come from `src/lib/solver/colors.ts` (Pio palette by default,
  per-user choice in the desktop Settings): the standard in every poker tool, site and desktop.
- Changing node / selection must not reset UI state (tabs, filters, scroll) unless the
  thing it points to no longer exists.
- Maths content and UI are in French; the rest of the site and the desktop app are in English.

## Pull requests

- One topic per pull request, branch `claude/<short-topic>`, title `Area: what changed`
  (e.g. `Pio: lock icon on node-locked decisions`).
- Run the commands above before pushing, and say in the description what you could not
  check (for example a Windows-only behaviour).
- For a visible change, show it: desktop pages with `npm run shots` (see
  `tools/aderugy-desktop/CLAUDE.md`), site pages from the Vercel preview. Arthur judges the
  picture before merging, so a revert after release is not the way to find out.
