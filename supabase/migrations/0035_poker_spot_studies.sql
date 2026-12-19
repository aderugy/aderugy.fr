-- Spot studies, per user: the desktop app's Spot page saves them here (signed
-- in to aderugy.fr from the desktop window). Private: every row belongs to one
-- user and only that user can see it.
--
-- A row is one study: hero's hand vs villain's range on a board, with the tree
-- of branches (hero's actions, villain's range split across his replies), the
-- pot, stacks, rake and EQR. The tree is the page's own model, kept as JSON
-- (data): only the page reads it, and its shape follows the page.

create table if not exists public.poker_spot_studies (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null default '' check (length(name) <= 200),
  data        jsonb not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists poker_spot_studies_user_updated on public.poker_spot_studies (user_id, updated_at desc);

drop trigger if exists poker_spot_studies_touch on public.poker_spot_studies;
create trigger poker_spot_studies_touch before update on public.poker_spot_studies
  for each row execute function public.touch_updated_at();

alter table public.poker_spot_studies enable row level security;

drop policy if exists "own rows" on public.poker_spot_studies;
create policy "own rows" on public.poker_spot_studies
  for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Like every poker table (0015_oauth_client_scope): no access for tokens
-- issued to OAuth clients (the Claude connector).
drop policy if exists "no oauth clients" on public.poker_spot_studies;
create policy "no oauth clients" on public.poker_spot_studies
  as restrictive for all to authenticated
  using (not (select public.is_oauth_client()))
  with check (not (select public.is_oauth_client()));

comment on table public.poker_spot_studies is
  'Spot studies of one user (desktop Spot page). Private: own rows only, no OAuth clients.';
