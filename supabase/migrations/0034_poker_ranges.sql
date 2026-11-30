-- Preflop ranges, per user: PioBridge's Ranges page reads them (signed in to
-- aderugy.fr from the desktop window). Private: every row belongs to one user
-- and only that user can see it.
--
-- A row is one range of one chart of the user's range tool, as exported:
--
--   collection  the set it comes from        "Mes ranges NL 25 - 50"
--   grp         the folder in that set        OR, Call, 3bet, C3bet, 4bet, C4bet, 5bet, CAI
--   name        the range's name              "BB vs SB", "BTN vs CO 3bet or fold"
--   hero        position read from the name   BB      (null when the name has none: "BvB")
--   villain     the other position            SB      (null for an open raise)
--   variant     what the name adds            "3bet or fold", "Théorie" ("" when nothing)
--   range       the range, PokerStove style   "AA-TT,AKs,[50]99,A5s-A3s[/50]"
--   sort        order inside the folder
--
-- The page turns folders into decisions (OR → open; Call + 3bet → vs open;
-- C3bet + 4bet → vs 3bet; C4bet + 5bet → vs 4bet; CAI → vs all-in).

create table if not exists public.poker_ranges (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  collection  text not null,
  grp         text not null,
  name        text not null,
  hero        text,
  villain     text,
  variant     text not null default '',
  range       text not null,
  sort        integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (user_id, collection, grp, name)
);

create index if not exists poker_ranges_user_collection on public.poker_ranges (user_id, collection);

alter table public.poker_ranges enable row level security;

drop policy if exists "own rows" on public.poker_ranges;
create policy "own rows" on public.poker_ranges
  for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Like every poker table (0015_oauth_client_scope): no access for tokens
-- issued to OAuth clients (the Claude connector). PioBridge signs in as a
-- first-party session, not as an OAuth client.
drop policy if exists "no oauth clients" on public.poker_ranges;
create policy "no oauth clients" on public.poker_ranges
  as restrictive for all to authenticated
  using (not (select public.is_oauth_client()))
  with check (not (select public.is_oauth_client()));

comment on table public.poker_ranges is
  'Preflop ranges of one user (PioBridge Ranges page). Private: own rows only, no OAuth clients.';
