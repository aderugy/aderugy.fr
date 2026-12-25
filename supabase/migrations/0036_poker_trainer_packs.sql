-- Trainer packs, per user: hands dealt ahead by aderugy-desktop on PioSOLVER
-- saves, played on the site without the saves nor the solver (a phone).
-- Private: every row belongs to one user and only that user can see it.
--
-- A row is one pack: a few hundred hands of a trainer group, gzipped and in
-- base64 (data; the format is src/lib/trainer/pack.ts). id is the group's own
-- id, so sending a group again replaces its pack. Both the size of a pack and
-- the number of packs are capped: the solver's trees never come here.

create table if not exists public.poker_trainer_packs (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null default '' check (length(name) <= 200),
  hands       integer not null check (hands between 1 and 2000),
  data        text not null check (length(data) <= 2000000),
  -- What a phone downloads, to show it without reading data.
  bytes       integer generated always as (length(data)) stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists poker_trainer_packs_user_updated on public.poker_trainer_packs (user_id, updated_at desc);

drop trigger if exists poker_trainer_packs_touch on public.poker_trainer_packs;
create trigger poker_trainer_packs_touch before update on public.poker_trainer_packs
  for each row execute function public.touch_updated_at();

-- At most 50 packs a user. A pack sent again passes: it takes the place of its row.
create or replace function public.poker_trainer_packs_cap() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.poker_trainer_packs p where p.id = new.id)
     and (select count(*) from public.poker_trainer_packs p where p.user_id = new.user_id) >= 50 then
    raise exception 'You already have 50 packs: delete one first';
  end if;
  return new;
end $$;

drop trigger if exists poker_trainer_packs_cap on public.poker_trainer_packs;
create trigger poker_trainer_packs_cap before insert on public.poker_trainer_packs
  for each row execute function public.poker_trainer_packs_cap();

alter table public.poker_trainer_packs enable row level security;

drop policy if exists "own rows" on public.poker_trainer_packs;
create policy "own rows" on public.poker_trainer_packs
  for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Like every poker table (0015_oauth_client_scope): no access for tokens
-- issued to OAuth clients (the Claude connector).
drop policy if exists "no oauth clients" on public.poker_trainer_packs;
create policy "no oauth clients" on public.poker_trainer_packs
  as restrictive for all to authenticated
  using (not (select public.is_oauth_client()))
  with check (not (select public.is_oauth_client()));

comment on table public.poker_trainer_packs is
  'Trainer hands dealt ahead by aderugy-desktop, played on the site. Private: own rows only, no OAuth clients.';
