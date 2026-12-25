# aderugy-desktop

The poker desktop app for Windows, and the local bridge between aderugy.fr and PioSOLVER / PokerTracker 4.

- **Window** (Wails, WebView2, frameless): one 40 px bar of its own (logo, **Play / Study**, the branch's pages,
  solver and PT4 state, settings, window buttons; its empty space moves the window). Play holds HUD, Ranges, Odds and Hands,
  Study holds Pio, Trainer, Spot, Replayer and Converter; Settings is the gear, from both. Ctrl+digit opens a page (in its tooltip), Ctrl+7 Settings. The close button hides the
  window in the tray, like before.
  - **HUD**: the site's /poker/hud (PT4 players, pinned table, notes), same components, in their desktop layout
    (`HudView desktop`: player rail with hands and VPIP/PFR, a bar with the player and the filters, notes in a card).
  - **Odds**: the site's pot odds / fold equity calculator, side by side (`layout="split"`). Rake presets are a copy of the site's
    (`internal/desktop/frontend/src/rake-profiles.json`, refreshed by hand when they change).
  - **Ranges**: preflop charts — hero's position, villain's, then the situations there are for that pair
    (open, vs open, vs 3bet, vs 4bet, vs all-in) on a 13×13 grid, every action's frequency per hand. Fold is
    computed: what the player arrived with (his aggressive range at his previous decision in the pot — heads-up 1 opens,
    2 3-bets, 1 4-bets, 2 5-bets, 1 jams) minus what continues; hands outside it stay blank (`ranges.ts`, `withFold`). The ranges are
    the user's own, on aderugy.fr (table `poker_ranges`, private to each account): the window signs in to
    aderugy.fr to read them (Settings → *Sign in with Google*). See *aderugy.fr account* below.
  - **Hands**: while playing, note a hand by its exact cards (type `AhKd` + Enter, or click two cards; a word if
    you like). It is kept in the window only (`aderugy-desktop.hands`). After the session, each noted hand lists the
    PT4 cash hands with those exact cards within ±1, 6 or 24 h of the note, nearest first (stake, position, table,
    player, result in bb). Pick the right one and tick PT4's own hand tags (`lookup_tags`), written to PT4's
    `tags` table with the hand's `flg_tag`, as PT4 does. Cards in PT4 are 1…52 (rank + 13 × suit, clubs, diamonds,
    hearts, spades: `handNotes.ts`, `pt4/tags.go`). Writing tags needs two more grants:
    `GRANT INSERT, DELETE ON public.tags TO aderugy_ro;` and
    `GRANT UPDATE (flg_tag) ON public.cash_hand_summary TO aderugy_ro;`.
  - **Replayer**: PT4 cash hands replayed step by step, the same component as the site's `/poker/replayer`
    (`src/components/poker/replayer/`). Paste a list of ids in any layout (PT4 `id_hand`, Winamax or Betclic numbers,
    replayer links; `src/lib/replayer/ids.ts`, 500 at most): the list keeps cards, board and result of each hand, ↑ ↓ go
    through it. ← → step, space plays, C turns the known cards over, P / N are the neighbour hands at the table. Once the players are all-in
    their cards are turned over with each one's exact equity on the board so far (`src/lib/replayer/allin.ts`).
    `http://127.0.0.1:7878/replay/<id>` (or `<id>,<id>,…`) is a link that opens hands there; Claude gives these, and the
    Hands page has *Replay* buttons. One hand joins the list, several replace it.
  - **Pio**: a save's tree studied in GTO Wizard's layout. One bar holds the line (flop, then a chip per decision or
    card, actions in their colours); click a step's player to go back to it, its action to switch to another, a card
    to deal another, and the current decision's actions to step forward. Stepping into a turn or river deals a card at
    once (the last one seen on that street). Right-click a step to copy its node id, or the save + node as the MCP tools take them. A turn or
    river the save doesn't hold is solved on the fly as soon as it is opened (the reports too), never behind a button. The grid sits in four tabs: Strategy (views: Strategy, Strategy + EV,
    Strategy + EQ, EV, EQ, EQR), Ranges (both players side by side with combos, equity, EV and equity
    buckets, the equity / EV graph below, all without scrolling), Breakdown (made hands and draws) and Turns / Rivers (the report on every card,
    loaded on its own; rivers a save lacks solved on the fly on request). On the right: the players, pot and pot odds,
    the options as large blocks (frequency, combos, EV; hover isolates, click or 1–9 follows, Backspace goes back),
    then Hands (the combos of the hand hovered or pinned), Summary (every combo, sortable), Filters (suits, hand
    classes, equity and EV bands, applied to the grid) and Notes. The saves folder (with a search) is a drawer opened
    from the bar. **Groups** (in the Turns / Rivers tab, and on a card to deal) opens a second window: the full report on
    every turn / river of the line, with groups of cards. It follows the main window (another node, another card) and
    drives it: a card opens that line in the main window, Backspace and 1–9 act there too. It is a WebView2 popup
    (`window.open`, rendered through a React portal, `popout.tsx`): one React tree, so both windows share their state. The Go
    side handles WebView2's NewWindowRequested and gives these windows a plain window of its own (app icon, dark title bar
    in dark mode), without WebView2's popup address bar (`popout_windows.go`, COM calls by vtable slot in `popout_com_windows.go`: never import go-webview2's `pkg/webview2`, it panics at init; it falls back to WebView2's popup if anything fails). CI starts the Windows exe (`scripts/smoke-windows.ps1`) so a crash at start fails the PR and blocks a release. **σ Spread** (top right of the grid) opens another
    window on the decision shown: each hand's average strategy over every turn / river of the line (`/api/runouts?combos=1`:
    every combo on every card, one call) and how much it moves — σ, σ between cards, σ between combos, % of the cards
    where the action is played, mix — as two grids, a scatter, a sortable table and a hand's detail card by card and combo
    by combo. On the flop only the combos differ. The same for any set of combos: filters (suits, made hands and draws on
    each card or on the street before), hands or combos Ctrl-clicked, groups of your own (kept on this computer), and the
    Groups view with every class and group as one row. Similarity: how alike the range (or the selection) plays on two
    cards, combo by combo, as a card × card matrix, clusters (→ Groups writes them as the runout groups) and the closest
    cards to one (`spread.ts`, `pages/PioSpread.tsx`). Runout groups and reports, and notes on any node, stay on this computer (localStorage, per save and node).
  - **Trainer**: groups of saves to train on (`pages/Trainer.tsx`, the drill in `pages/TrainerDrill.tsx`, logic in `pioTrainer.ts`). A group lists saves and whole
    folders (read at each start, so new solves come in), the hero's side (or both), full hands, flop and turn only
    or one street. Each hand takes a save (each once before any repeats), deals both players a combo from their ranges and
    goes down the tree: the villain plays his combo's strategy, cards come at random, rivers the save lacks are re-solved on
    the fly. Answers are graded like the site's trainers (a roll 0–99 in the combo's frequencies), plus the EV lost against
    the combo's best action; *Pio ↗* opens the decision in the Pio page. 1–9 answer, Space goes on. A hand played
    right never stops, and the next one follows; an action the solver doesn't play (Blunder, Mistake) stops it at once; an
    answer against the roll only (Wrong band) is shown when the hand is over. One to four tables at once: keys go to the table in focus, which moves by itself to the
    one waiting the longest (Tab or a click to choose). Each table shows its own solution: in place of the felt (S to switch back), or under
    the table when its cell is tall enough (two tables); one table alone has it on the right. PioSOLVER holds one save at a time, so every request goes through one
    queue (`solverQueue.ts`: what a table waits for first, then the save already loaded), and what follows each possible
    answer is read while the hero thinks. Any decision played can be tagged (T, before or after answering); *Tagged spots*
    lists them by tag with the last grade, and trains on them from that very decision, with the same hand or another of
    the range (`trainerTags.ts`, `pages/TrainerTags.tsx`). The deal and the end of a hand are quicker than on the site
    (`quick` in `TrainerDrill.tsx`); the actions keep their pace. *To phone* sends the group's boards to the aderugy.fr
    account, to train on `/poker/trainers` without the saves nor the solver: the flop and the turns picked, for the whole
    group or board by board, no river. Every combo of both players keeps its frequencies (2 % steps) and EVs (0.5 % of the
    pot); what follows a line played less than once in 1,000 hands is left out (`src/lib/trainer/savedTree.ts`,
    `pages/TrainerPhone.tsx`, `bridge/trees.go`, table `poker_trainer_trees`, one row per save). About 100 KB a board in a
    3-bet pot and 400 KB in a single-raised one with five turns. A board already there with the same turns isn't read
    again. Groups, results and tags stay on this computer (localStorage).
  - **Converter**: range text between PioSOLVER (`AA,AKs:0.8`) and Flopzilla (`AA,[80.0000]AKs,AcQc[/80.0000]`, as it exports): two boxes, type
    or paste in either and the other follows; the range on the grid underneath (`rangeFormat.ts`). Hands, ranges and
    combos are written the same in both; Pio gets plain hands (99-66 → 99,88,77,66).
  - **Settings**: what the status page held — solver and PT4 state, updates, start with Windows, settings, recent
    requests, log.
- **Bridge**: the site asks it for a Decision of a `.cfr` save (strategy, range, equity, EV and EV per action)
  instead of a CSV pasted from PioViewer, and for PT4 HUDs. It keeps answering on `http://127.0.0.1:7878` as before,
  window open or not.

- **Game mode** (switch in the bar, or *Game mode* in the tray menu): while you play, PioSOLVER is stopped and every
  solver request is refused, whoever asks — aderugy.fr, the window's Pio page, Claude — with `423 game_mode`. *Normal*
  mode is the usual behaviour: the solver starts on demand. The choice is saved (`"gameMode"` in the config), so it
  survives a restart; the settings form never changes it. The HUD, ranges and odds keep working: only the solver is
  cut. Tray dot and header dot turn blue.
- **Claude** (`--mcp`): a test MCP server, read-only, see *Claude (MCP)* below.

Closing the window hides it in the tray; *Quit* in the tray menu quits. Started with Windows, it opens in the tray
only (`--background`).

Design and phase 0 results: project doc `poker/pio-bridge.md`.

Go, one `.exe`, shipped as a per-user installer that keeps itself up to date. The bridge stays thin: it runs the solver and returns its data as is
(chips, 1326-value vectors in solver hand order). Poker logic (labels, bb, combos, totals) belongs to the site.

## Install

1. Download [aderugy-desktop-Setup.exe](https://github.com/aderugy/aderugy.fr/releases/latest/download/aderugy-desktop-Setup.exe)
   and run it. No admin rights: it installs to `%LOCALAPPDATA%\Programs\aderugy-desktop`, adds a Start menu entry
   and (box ticked by default) starts with Windows. It shows up in *Settings → Apps* with an uninstaller.
2. The installer is not code-signed, so SmartScreen says "Windows protected your PC" the first time:
   *More info* → *Run anyway*.
3. Coming from **PioBridge** (the app's name up to 0.4.x): PioBridge doesn't update itself to aderugy-desktop, so
   install aderugy-desktop once by hand. Setup quits PioBridge and uninstalls it (a portable `PioBridge.exe` is
   only closed: delete the file). On its first start aderugy-desktop copies the settings and the aderugy.fr
   sign-in from `%APPDATA%\PioBridge`; the window's own storage (HUD table, pinned players) starts empty.
4. Settings live in `%APPDATA%\aderugy-desktop`; install, update and uninstall never touch them.

## Updates

- An installed bridge checks the GitHub releases of this repo 2 minutes after it starts, then every 6 hours.
- A newer version is downloaded, checked against its SHA-256 and installed **once the bridge has been unused for
  5 minutes** (site pings like `/api/health` and `/pt4/status` don't count as use), so it never restarts in the
  middle of a session. The silent installer closes the bridge, replaces the exe and starts it again (a few
  seconds; PioSOLVER, if it was running, starts again on the next request).
- *Check for updates* (tray menu or status page) installs a newer version right away.
- Turn automatic updates off on the status page (*Install updates automatically*), or `"autoUpdate": false` in
  the config.
- Local builds (`./build.sh`) are version `dev` and never update themselves.
- Install log of the last update: `%APPDATA%\aderugy-desktop\update-install.log`.

## Releases

Automatic: every push to `main` that changes aderugy-desktop (the same paths as the CI) publishes a release through
[`.github/workflows/aderugy-desktop-release.yml`](../../.github/workflows/aderugy-desktop-release.yml). Its version is the latest
`aderugy-desktop-vX.Y.Z` tag with the patch number + 1, and the release creates that tag on the pushed commit.

To bump the major or minor number, push the tag yourself; the workflow releases it the same way:

```sh
git tag aderugy-desktop-v1.0.0 && git push origin aderugy-desktop-v1.0.0
```

It runs vet and the tests, builds the exe with the version stamped in, builds the installer with Inno Setup
(`installer/aderugy-desktop.iss`) on a Windows runner and publishes a release with `aderugy-desktop-Setup-X.Y.Z.exe`, its
`.sha256` and `aderugy-desktop-Setup.exe` (same file, fixed name for the download link). Versions are `X.Y.Z` and must
go up; drafts and pre-releases are ignored by the updater.

## Use

1. Start aderugy-desktop from the Start menu: the window opens, and an icon appears in the tray (next to the clock, maybe
   under ^). Starting it again brings the running one's window to the front.
2. Icon: the logo (`internal/desktop/frontend/src/logo.svg`) with a dot in place of its pink one: **green** ready · **amber** working · **red** error · **grey** PioSOLVER not found.
   Hover it for the loaded save; click it for the menu:
   - open aderugy-desktop (the window)
   - solves folder
   - restart solver
   - check for updates
   - start with Windows
   - quit
3. Settings page of the window (or the old status page, `http://127.0.0.1:7878/` in a browser): state, recent
   requests, the log and the settings.
   - Config: `%APPDATA%\aderugy-desktop\config.json`.
   - Log: `%APPDATA%\aderugy-desktop\bridge.log`.
   - The window's own storage (HUD table, pinned players, page): `%APPDATA%\aderugy-desktop\webview`.
   - Defaults: `D:\Programs\PioSOLVER\PioSOLVER3-edge.exe`, `D:\Poker\Solvers`, port 7878, allowed sites
     `https://aderugy.fr`, `https://www.aderugy.fr`, `http://localhost:3000`, solver stopped after 15 min idle.
4. The first time aderugy.fr calls the bridge, Chrome asks to let the site reach apps on this computer: allow.

## API (GET only, JSON)

`file` = path of a `.cfr` relative to the solves folder, forward slashes (e.g.
`BB vs BTN/Second souffle/8h5d3d.cfr`). `id` = solver node id (`r:0`, `r:0:c:c:As`, …).

| Endpoint | Returns |
|---|---|
| `/api/health` | version, state (`idle` · `starting` · `ready` · `busy` · `error` · `pio_missing`), loaded save |
| `/api/files?dir=` | folders and `.cfr` files |
| `/api/tree?file=` | board (from the root: the tree info `#Board#` can be wrong → `infoBoardMatches`), root, first decision, effective stack, the save's date (`modified`, Unix ms), tree info, starting ranges |
| `/api/hand-order` | the 1326 combos in solver order (`2d2c … AsAh`); every vector follows it |
| `/api/node?file=&id=` | node + children |
| `/api/decision?file=&id=&stats=1&villain=1` | node, children (= actions, in strategy row order), `strategy` (rows × 1326), `range`, `villainRange`, `globalFreq`, and with `stats`: `equity`, `equityWeights`, `equityTotal`, `ev`, `evWeights`, `childEv` (EV of each action), with `villain` also `villainEquity*` and `villainEv` / `villainEvWeights` (the other player's equity and EV), `notes` |
| `/api/runouts?file=&id=` | `id` = a split node (where the turn or river is dealt). Per card: the decision after it (`node`, `children`), `strategy` (each option's average frequency over the actor's range), `equity` and `ev` by player (solver's equity total 0–1, EV in chips averaged with `calc_ev`'s weights), `notes`. Runs `load_all_nodes` once per save first. With `after=` (e.g. `c`, `c:b150`): the same line below every card instead of the card's first decision (a later node of the street on every runout). Cards the save doesn't hold (rivers of a `no_rivers` save, whose split is flagged `UNSOLVED`) come back with `node.solved: false` and the note `not in the save`; with `resolve=1` they are read anyway (PioSOLVER re-solves each river on the fly, about 1 s each) and noted `re-solved on the fly`. |

`/api/health` also says `gameMode` (true: every solver endpoint answers `423 game_mode`).

A node is `{id, type, player, last, board, pot: {oop, ip, start}, children, flags, solved}`.
- `last` is the action token: `c`, `f`, `b495`, or a card.
- `bNNN` and `pot.oop` / `pot.ip` are the chips each player has put in **during the whole hand**, not the bet
  on that street.
- EVs are in chips, on the basis PioSOLVER's window shows: counted from the decision, so folding is 0 and the
  two players' EVs add up to the pot less rake. The solver's own `calc_ev` counts from the start of the tree; the
  bridge adds back what the player had put in (`pot.oop` / `pot.ip`) at that decision.
- Combos out of range are `null` in EV and equity.
- Averages over the range: weight by `evWeights` / `equityWeights`. `equityTotal` is the solver's own figure.

Errors: `{error, message}` with a code:
- `not_in_save` (409: river of a `no_rivers` save; `&resolve=1` lets the solver re-solve it)
- `not_a_decision`
- `bad_node_id`
- `forbidden_path` · `not_cfr` · `not_found`
- `game_mode` (423: game mode is on, the solver is off until it is switched back to normal)
- `solving` (409: a solve job has the solver; reads work again when it ends)
- `pio_missing` · `solver_unavailable` · `solver_error`
- `origin_not_allowed`

## PokerTracker 4 (the HUD on /poker/hud)

The bridge also reads the local PokerTracker 4 database (PostgreSQL) so the site can show the HUD of the players
at the table, and reads/writes their PT4 notes. A role with `SELECT`, plus `INSERT, UPDATE` on `notes` only; every
session opens with `default_transaction_read_only = on`, and only the note save switches its own transaction to
read-write.

1. Create the role once (pgAdmin, or `psql -U postgres -d "PT4 DB"`):
   ```sql
   CREATE ROLE aderugy_ro LOGIN PASSWORD '…';
   GRANT CONNECT ON DATABASE "PT4 DB" TO aderugy_ro;
   GRANT USAGE ON SCHEMA public TO aderugy_ro;
   GRANT SELECT ON ALL TABLES IN SCHEMA public TO aderugy_ro;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO aderugy_ro;
   ALTER ROLE aderugy_ro SET default_transaction_read_only = on;
   -- player notes (optional: without it, saving a note answers pt4_no_write)
   GRANT INSERT, UPDATE ON public.notes TO aderugy_ro;
   ```
2. Status page → Settings → *PokerTracker 4 database*:
   `postgres://aderugy_ro:PASSWORD@localhost:5432/PT4%20DB` (space = `%20`, `@` in the password = `%40`).
   The status card then shows `connected · … · last hand #N`.
3. Check the stats against PT4 for a regular: `http://127.0.0.1:7878/pt4/verify?id=<id_player>` (the id is in
   `/pt4/players?q=name`). It compares the unfiltered totals with PT4's own `cash_cache` counters, mismatches first.

How it works (`internal/pt4/`):
- A small built-in PostgreSQL client (`pgwire.go`: protocol 3, SCRAM-SHA-256 / MD5, simple queries): no driver to
  download.
- The first time a player is asked for, all his hands are loaded (one indexed query on
  `cash_hand_player_statistics`, about 0.6 s for 60 000 hands) and kept in memory; afterwards only hands with a
  higher `id_hand` are fetched, when `max(id_hand)` moves (checked at most every 2 s). Up to 200 players stay
  cached.
- A HUD for a filter (stakes, last N hands, last N days) is computed from those hands in a few ms and cached until
  new hands arrive.
- `stats.go` re-derives every stat of the HUD layout by its PT4 name from the `flg_*` / `enum_*` columns and
  `cash_hand_summary.str_aggressors_*` / `str_actors_*`. The four custom stats exported with the HUD use PT4's own
  formulas. Positions come from PT4's `lookup_positions`.

| Endpoint | Returns |
|---|---|
| `/pt4/status` | `configured`, `connected`, `database` (no password), `error`, `maxHand`, `cachedPlayers` |
| `/pt4/players?q=` | up to 25 cash players whose name contains `q` (prefix matches first) with their hand count |
| `/pt4/limits` | stakes that have hands |
| `/pt4/hud?ids=1,2&limits=3,4&last=500&days=30` | per player: `name`, `site`, `hands` (matching), `total`, `stats`: `{name: [[num, den] × 7]}` — index 0 all positions, then BB, SB, EP, MP, CO, BTN |
| `/pt4/verify?id=` | the check against `cash_cache` |
| `/pt4/verify-all?n=20` | the same for the `n` players with the most hands, added up by stat (fewest matching players first, with the worst player for each) — save it and send it back to fix formulas |
| `/pt4/notes?ids=1,2` | PT4 player notes: `{notes: {"1": {id, color, date, text, rich}}}` (players without one absent) |
| `/pt4/autonotes?ids=1,2` | PT4's auto-generated notes (`notes_auto`, read-only): `{autonotes: {"1": [{category, text, count, hands, updated}]}}`, by category then most frequent |
| `POST /pt4/notes` `{player, color, text, expected}` | saves a note (JSON only); `expected` = the `date` it was loaded with (`""` for a new one), 409 `note_changed` with PT4's current note if it changed meanwhile |
| `POST /pt4/reload` `{}` | forgets every cached hand and HUD so the next requests read PT4 again (JSON only): after hands were deleted, re-imported or recalculated in PT4. New hands need nothing, they are picked up within 2 s. Button "Reload from PT4" in the HUD settings menu |
| `/pt4/hand?id=` or `?no=` | one cash hand for the replayer: stake, table, date, players (position, PT4 hole cards 1…52, result), PT4 tags, the room's original text from `cash_hand_histories`, previous / next hand at the table. `no` takes PT4's `hand_no` or Winamax's HandId (`20382316-165-1733482507`) |
| `POST /pt4/hands` `{refs}` | the replayer's list: up to 500 ids or hand numbers → for each hand found, in that order, date, stake, board, and the user's position, cards and result (accounts in `pt4/replay.go`) |
| `/replay/<ids>` | a link to click: brings the window up on these hands (`bridge/replay.go`) and answers with a small page. `POST /app/replay` `{refs}` does it from the site |
| `POST /pt4/sql` `{sql, max}` | Claude's `pt4_query` only (refused to any web page): one `SELECT`, no `;`, run as a subquery with a row limit (≤ 500) in a `READ ONLY` transaction rolled back after, 30 s `statement_timeout`. The role's note and tag grants can't write through it |

Notes (`notes.go`): table `notes`, `enum_type = 'P'`, `id_x` = player, one per player. The text is wxWidgets rich text;
the site edits plain text (one line per paragraph) and a save keeps the note's `<paragraphlayout>` (font, margins)
but drops inline formatting — `rich: true` warns about it. A new note takes `max(id_note) + 1` under
`LOCK TABLE notes IN EXCLUSIVE MODE`; every save moves `date_note`, which is the version checked against `expected`.

Errors: `pt4_not_configured`, `pt4_error` (with the database's message).

## aderugy.fr account (the Ranges page)

The window signs in to aderugy.fr like the site does — Google, through Supabase — but in the default browser, since
Google refuses sign-in inside an embedded webview (`internal/account`):

1. *Sign in with Google* opens `…supabase.co/auth/v1/authorize?provider=google&redirect_to=http://127.0.0.1:7878/auth/callback`
   with a PKCE challenge.
2. After Google, Supabase sends the browser back to the bridge's `/auth/callback` with a code, which the bridge
   exchanges (with the verifier only it has) for a session, kept in `%APPDATA%\aderugy-desktop\account.json` and
   refreshed on its own.
3. `GET /app/ranges` reads `poker_ranges` through PostgREST with that session: row level security returns the
   user's rows only.

**One-time Supabase setting**: *Authentication → URL Configuration → Redirect URLs* must list
`http://127.0.0.1:7878/auth/callback` (with another port if the bridge's port was changed). Without it Supabase
sends the browser to the Site URL instead and the window never gets signed in.

## Security

- Listens on `127.0.0.1` only (no firewall prompt, not reachable from the LAN).
- `Host` must be `127.0.0.1` / `localhost` (DNS rebinding).
- CORS only for the allowed sites. Answers Chrome's Private Network preflight.
- Only `.cfr` under the solves folder (symlinks resolved).
- Node ids limited to `r`, digits, `c`, `f`, `bN`, cards: nothing else reaches the solver.
- No raw-command endpoint.
- Status page and settings: same origin + per-run token.
- The window doesn't use the network API: Wails's asset server hands its requests to the Go side in-process
  (`bridge.AppHandler`), so its settings endpoints (`/app/*`) aren't on the port at all. The only `/app` routes
  there are `POST /app/show` (a second aderugy-desktop.exe bringing the window up), refused to anything sending an
  `Origin`, i.e. any browser, and `POST /app/replay` (allowed sites, JSON only).
- `GET /replay/<ids>` can be followed from any site, since Claude's links must work: it only takes hand ids, only
  brings the window up, returns nothing about the hands, and is refused when it isn't a top-level navigation.
- PT4: read-only role and read-only sessions; the search text is quoted (and its `%` / `_` escaped), every other
  parameter is a number. The one write (`POST /pt4/notes`) needs JSON, so a browser sends a preflight the guard
  only answers for allowed sites; it touches only `notes`.
- The solver runs hidden, inside a job object: it dies with the bridge.
- Game mode: the solver manager refuses every request before starting anything (`423 game_mode`).
- `--mcp` goes through the same API and guards as the site: no raw command, no path outside the solves folder. Solves
  write only new files under `<solves>/Claude/`, and only local programs can start them.

## Layout

| Path | What |
|---|---|
| `cmd/aderugy-desktop/` | the app (window + tray on Windows, headless elsewhere for tests); `app.ico` (the logo, `internal/desktop/frontend/src/logo.svg`) compiled into `rsrc_windows_amd64.syso` for the exe, window and installer icon (see `app.rc` to rebuild it) |
| `cmd/devwindow/` | the window's pages and API on `http://127.0.0.1:5180`, to work on them in a browser on any OS |
| `internal/desktop/` | the window (Wails): `desktop_windows.go`, and `frontend/` (Vite + React + Tailwind, importing the site's `src/` as `@/`) |
| `cmd/probe/` | PioProbe, the phase 0 recorder |
| `internal/upi/` | UPI client: start (hidden, job object), `set_end_string`, one command at a time, `show_node` parsing |
| `internal/bridge/` | config, solver manager (start on demand, reload on change, retry once after a crash, idle stop), HTTP API, status page, the window's API (`app_routes.go`) |
| `internal/mcp/` | `--mcp`: the MCP server for Claude (JSON-RPC on stdio, tools relaying to the running app's API, summaries) |
| `internal/equity/` | all-in equity engine (Flopzilla-like range analysis, no PioSOLVER): 7-card evaluator, Pio / Flopzilla range parser, exact enumeration (heads-up sweep with card removal; multiway tuples) or Monte Carlo, 2–10 players; served to the window as `POST /app/equity` (`internal/bridge/equity.go`) |
| `internal/solve/` | solve specs: range parser, board, betting tree → `add_line` lines and expected node ids |
| `internal/pt4/` | PokerTracker 4: PostgreSQL client, hand loading and cache, stat catalogue, check against `cash_cache` |
| `internal/tray/`, `internal/winutil/` | tray icon (the logo, `logo-32.png`, with a state dot) and menu; single instance, start with Windows, open URL / folder, run the installer |
| `internal/update/` | finds the newest `aderugy-desktop-v*` release, downloads and checks its installer |
| `installer/` | Inno Setup script for the per-user installer |
| `testdata/pt4_fixture.sql` | four hands with known stats for the PT4 integration test |
| `testdata/` | real solver transcripts (`probe-8h5d3d*.txt`, licence line redacted) + `replay_pio.py` that replays them + `fake_pio.py` |

## Build and test

- `./build.sh` (Git Bash / WSL) or `.\build.ps1` (PowerShell): with Docker, `node:22` builds the window's pages,
  then `golang:1.26` runs `go mod tidy`, vet and tests and builds both `.exe` into `dist/`. The exe needs
  `-tags desktop,production` (Wails) and the pages built first (they are embedded).
- Every pull request touching the bridge (or run by hand from the Actions tab) runs `.github/workflows/aderugy-desktop-ci.yml`, which keeps the built exe as the
  `aderugy-desktop-exe` artifact of the run: a way to try a branch before tagging a release (a `dev` build, it never
  updates itself).
- Working on the pages: `npm run build` in `internal/desktop/frontend`, then `go run ./cmd/devwindow` and open
  `http://127.0.0.1:5180` (or `npm run dev` with devwindow running, for hot reload).
- Without Windows or PioSOLVER: `npm run mock` in `internal/desktop/frontend` serves the real pages on a fake
  bridge (`mock/bridge.ts`: generated solver data, sample ranges), and `npm run shots` saves screenshots of
  Pio, Trainer, Spread, Ranges, Odds, Converter and Settings into `shots/` (Chrome from `CHROME_PATH`, Playwright or
  `PATH`). CI keeps them as the `aderugy-desktop-shots` artifact of each run.
- Tests: they drive the HTTP API against `testdata/replay_pio.py`, which replays the real solver's answers. They
  need `python3` and are skipped without it.
- What they check:
  - EV(node) = Σ strategy × EV(action) on the flop and a turn;
  - pots and bet tokens;
  - river refused;
  - the tree info's wrong `#Board#` flagged;
  - path traversal, id injection, foreign origin, DNS rebinding, CSRF on settings;
  - Private Network preflight;
  - solver crash → restart + retry;
  - idle stop / restart;
  - PioSOLVER missing.
- PT4: unit tests on the stats, and every stat of the site's layout (`src/lib/hud/layout.json`) must be in the
  catalogue. The integration test runs when `PT4_TEST_DSN` points to a PostgreSQL holding an empty PT4 schema
  (`pg_dump -s` of a real database) plus `testdata/pt4_fixture.sql`.

## Claude (MCP)

`aderugy-desktop.exe --mcp` is an MCP server for Claude Desktop or Claude Code, on stdin/stdout: Claude reads saves and
runs new solves. Investigation and next steps: project doc `poker/pio-mcp.md`.

- It never starts PioSOLVER itself: each tool call becomes a request to the aderugy-desktop already running (port
  from the config), which keeps the one solver process and its queue. If the app isn't running, the tools say so.
- Answers are summaries (≈ 1–3 k characters): Claude never receives a 1326-value vector.
- Game mode applies: the tools answer that the solver is off and Claude is told not to retry; a running solve stops.
- No dependency: the JSON-RPC loop is in `internal/mcp/server.go` (protocol versions 2024-11-05 to 2025-11-25).
- Log: stderr (Claude's MCP logs) and `%APPDATA%\aderugy-desktop\mcp.log`.

| Tool | What Claude gets |
|---|---|
| `pio_status` | app version, solver state, game mode, loaded save, PioSOLVER version, solves folder |
| `pio_list_files` | folders and `.cfr` saves of a folder (size, date) |
| `pio_tree_info` | board, starting pot, effective stack, tree info lines (sizings, rake…), combos per range, first decision and its actions |
| `pio_node` | a node (who acts, board, pot) and its actions in words (`bet 45 (75% pot)`, `call 45`, `raise to 135 …`) or dealt cards |
| `pio_decision_summary` | per action: frequency, combos, EV over the range; range equity and EV; how often the node is reached; with `hands: ["88","AKs"]`, those hands' action mix, EV per action and equity |
| `pio_solve_plan` | checks a spec (board, ranges, pot, stack, tree, accuracy, time limit) and builds its tree, nothing run: combos per range, decisions, lines, sizes, accuracy in chips |
| `pio_tree_build` | builds a spec's tree in PioSOLVER and saves it unsolved (`buildOnly` job) |
| `pio_solve_queue` | plans every board of a set (e.g. a flop subset), then queues one job each; they run one after the other |
| `pio_solve_script` | writes `Claude/scripts/<name>.txt`, a PioSOLVER script that builds, solves and saves each tree, nothing run |
| `pio_solve_start` | starts a solve job (see below); returns the job at once |
| `pio_job` | a job's state, phase, exploitability now vs. target, last readings, root EVs, warnings, the save to read; without `id`, the recent jobs |
| `pio_job_cancel` | stops a running job (solver killed, nothing saved) |
| `pt4_query` | one read-only `SELECT` on the PT4 database (schema cheat sheet in the tool's description), rows as compact text; Claude links hands to `http://127.0.0.1:7878/replay/<id_hand>`, which opens them in the app |
| `pt4_hand` | one hand: stake, table, players (position, cards, result in bb), tags, original history, replayer links (app and site) |

**Solve jobs** (`internal/solve`, `internal/bridge/jobs.go`).
- The spec: board (3–5 cards: the tree starts on that street), PioSOLVER range text (`AA,AKs:0.5,99-66,A9s+,AsKh`), pot
  and stack in chips at NL1000 sizings (1 bb = 10 chips), an optional tree (per street: OOP/IP bets in % of the pot,
  raises as multiples of the bet faced; all-in above 67 % of the stack left, also offered under 2.5 pots; 3 bets a
  street), accuracy (% of the pot, default 0.25 for SRPs; the MCP contract asks for 0.1 in 3bet pots), a time limit
  (default 20 min) and an optional rake (`rakePct` + `rakeCap` in chips, sent as `set_rake`; the MCP contract asks the
  user before solving when the rake isn't given, offering the NL100 default 5.5 % capped at 40 chips = 4 bb).
- Jobs queue up (`queued` state, `queuePosition`) and run one at a time in order; cancelling a queued job takes it out of
  the queue. A queued job's save name is reserved, so two queued jobs never share a file. `buildOnly` skips the solve.
- `POST /jobs/script` writes the same commands as a job (with `go` + `wait_for_solver` and no time limit) into a script
  file; the hand order comes from the solver (read once, then cached).
- The bridge turns the tree into `add_line` lines (cumulative chips per player, as in PioSOLVER's docs), sends
  ranges / board / pot / stack / lines / info lines, `build_tree`, then compares `show_all_lines` with the planned
  nodes (a difference becomes a warning on the job).
- It solves in 15-second slices (`go 15 seconds`, `wait_for_solver`, `calc_results`) until the exploitability is
  under the target or the time is up, then `dump_tree … full` to `<solves>/Claude/<name>.cfr` (never overwrites:
  ` (2)`…). The tree stays loaded: reads of the new save answer at once.
- One job at a time. Meanwhile every solver read answers `409 solving` (the site and the window included), the tray
  and header dots are amber with the progress. Only local programs can start one (`POST /jobs/*` refuses anything
  sending an `Origin`). Jobs are kept in memory (the last 20), not across restarts.

Amounts are in chips, as the solver gives them; EVs are averaged with `calc_ev`'s weights, as the site does.

**Set up in Claude Desktop** (Windows): *Settings → Developer → Edit config*, then in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "aderugy-desktop": {
      "command": "C:\\Users\\<you>\\AppData\\Local\\Programs\\aderugy-desktop\\aderugy-desktop.exe",
      "args": ["--mcp"]
    }
  }
}
```

Restart Claude Desktop; the `pio_*` tools appear. Claude Code: `claude mcp add aderugy-desktop -- "<path to the exe>" --mcp`.

**Updates.** While Claude Desktop runs `--mcp`, the exe is in use. The installer moves it aside
(`aderugy-desktop.exe.old-<date>`) instead of failing to overwrite it, and the app deletes those files when it starts.
Restart Claude Desktop after an update to use the new version.

