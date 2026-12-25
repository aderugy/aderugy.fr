-- Trainer trees, per user: PioSOLVER saves cut down to their flop and the turns
-- the user picked, sent by aderugy-desktop and played on the site without the
-- saves nor the solver (a phone).
-- Private: every row belongs to one user and only that user can see it.
--
-- A row is one save of one trainer group, gzipped and in base64 (data; the
-- format is src/lib/trainer/savedTree.ts): about 100 KB for a 3-bet pot and
-- 400 KB for a single-raised one, with five turns. Sending a save again
-- replaces its row.
--
-- It takes the place of poker_trainer_packs (0036), hands dealt ahead: those
-- are dropped, the same groups are sent again from the app.

drop table if exists public.poker_trainer_packs;
drop function if exists public.poker_trainer_packs_cap();

create table if not exists public.poker_trainer_trees (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- The trainer group on the user's computer, and its name when sent.
  group_id    uuid not null,
  group_name  text not null default '' check (length(group_name) <= 200),
  -- The save's path in the solves folder; its flop, and the turns kept ("2c 9s").
  file        text not null check (length(file) between 1 and 500),
  board       text not null default '' check (length(board) <= 20),
  turns       text not null default '' check (length(turns) <= 160),
  -- What the tree was made from: the app skips a save it already sent.
  stamp       text not null default '' check (length(stamp) <= 300),
  data        text not null check (length(data) <= 8000000),
  -- What a phone downloads, to show it without reading data.
  bytes       integer generated always as (length(data)) stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (user_id, group_id, file)
);

drop trigger if exists poker_trainer_trees_touch on public.poker_trainer_trees;
create trigger poker_trainer_trees_touch before update of data on public.poker_trainer_trees
  for each row execute function public.touch_updated_at();

-- At most 200 MB a user: the database holds 500. A save sent again counts once.
create or replace function public.poker_trainer_trees_cap() returns trigger
language plpgsql set search_path = '' as $$
begin
  if length(new.data) + coalesce((
       select sum(t.bytes) from public.poker_trainer_trees t
       where t.user_id = new.user_id and not (t.group_id = new.group_id and t.file = new.file)
     ), 0) > 200000000 then
    raise exception 'Your trees take 200 MB already: delete some on aderugy.fr/poker/trainers';
  end if;
  return new;
end $$;

drop trigger if exists poker_trainer_trees_cap on public.poker_trainer_trees;
create trigger poker_trainer_trees_cap before insert or update of data on public.poker_trainer_trees
  for each row execute function public.poker_trainer_trees_cap();

alter table public.poker_trainer_trees enable row level security;

drop policy if exists "own rows" on public.poker_trainer_trees;
create policy "own rows" on public.poker_trainer_trees
  for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Like every poker table (0015_oauth_client_scope): no access for tokens
-- issued to OAuth clients (the Claude connector).
drop policy if exists "no oauth clients" on public.poker_trainer_trees;
create policy "no oauth clients" on public.poker_trainer_trees
  as restrictive for all to authenticated
  using (not (select public.is_oauth_client()))
  with check (not (select public.is_oauth_client()));

comment on table public.poker_trainer_trees is
  'PioSOLVER saves cut down to a flop and a few turns by aderugy-desktop, trained on from the site. Private: own rows only, no OAuth clients.';
