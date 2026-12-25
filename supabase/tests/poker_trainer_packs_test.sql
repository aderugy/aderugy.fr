-- Migration 0036: poker_trainer_packs — own rows only, no OAuth clients, capped.
--
-- Run after stub.sql and every migration (see oauth_scope_test.sql for the
-- commands), from the repository root:
--   psql -d t -f supabase/tests/poker_trainer_packs_test.sql   # ends with ALL CHECKS PASSED
-- It re-applies 0036 first: the migration must be re-runnable.
\set ON_ERROR_STOP 1
\i supabase/migrations/0036_poker_trainer_packs.sql

insert into auth.users values
  ('aaaaaaaa-0000-4000-8000-0000000000a1', 'arthur@x'),
  ('bbbbbbbb-0000-4000-8000-0000000000b2', 'other@x');

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not ok then raise exception 'FAIL: %', what; end if;
  raise notice 'ok   %', what;
end $$;
grant execute on function pg_temp.check(boolean, text) to authenticated, anon;

create function pg_temp.refused(stmt text, what text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    raise notice 'ok   % (%)', what, sqlerrm;
    return;
  end;
  raise exception 'FAIL: not refused: %', what;
end $$;
grant execute on function pg_temp.refused(text, text) to authenticated, anon;

-- ================================================== Arthur, desktop session
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000a1","role":"authenticated"}';

insert into public.poker_trainer_packs (id, name, hands, data) values
  ('9a000000-0000-4000-8000-000000000001', 'SRP BB vs BTN', 200, 'H4sIAAAA');
select pg_temp.check(
  (select user_id = 'aaaaaaaa-0000-4000-8000-0000000000a1' and bytes = 8 from public.poker_trainer_packs),
  'user_id defaults to the signed-in user, bytes is the size of data');
select pg_temp.refused(
  $$insert into public.poker_trainer_packs (id, user_id, hands, data) values (gen_random_uuid(), 'bbbbbbbb-0000-4000-8000-0000000000b2', 1, 'x')$$,
  'a row for another user');
select pg_temp.refused(
  $$insert into public.poker_trainer_packs (id, hands, data) values (gen_random_uuid(), 1, repeat('x', 2000001))$$,
  'a pack over 2 MB');
select pg_temp.refused(
  $$insert into public.poker_trainer_packs (id, hands, data) values (gen_random_uuid(), 2001, 'x')$$,
  'a pack over 2000 hands');

insert into public.poker_trainer_packs (id, hands, data) select gen_random_uuid(), 1, 'x' from generate_series(1, 49);
select pg_temp.refused(
  $$insert into public.poker_trainer_packs (id, hands, data) values (gen_random_uuid(), 1, 'x')$$,
  'a 51st pack');
insert into public.poker_trainer_packs (id, name, hands, data)
  values ('9a000000-0000-4000-8000-000000000001', 'sent again', 100, 'H4sIAAAAAAAA')
  on conflict (id) do update set name = excluded.name, hands = excluded.hands, data = excluded.data;
select pg_temp.check(
  (select name = 'sent again' and bytes = 12 from public.poker_trainer_packs where id = '9a000000-0000-4000-8000-000000000001'),
  'with 50 packs, one sent again still replaces its row');
commit;

-- ================================================== another user
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000b2","role":"authenticated"}';
select pg_temp.check((select count(*) from public.poker_trainer_packs) = 0, 'another user sees no pack');
select pg_temp.refused(
  $$insert into public.poker_trainer_packs (id, hands, data) values ('9a000000-0000-4000-8000-000000000001', 1, 'x')
    on conflict (id) do update set data = excluded.data$$,
  'taking over the pack of another user');
delete from public.poker_trainer_packs;
commit;

-- ================================================== OAuth client (Claude connector)
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000a1","role":"authenticated","client_id":"claude-client"}';
select pg_temp.check((select count(*) from public.poker_trainer_packs) = 0, 'an OAuth client sees no pack');
select pg_temp.refused(
  $$insert into public.poker_trainer_packs (id, hands, data) values (gen_random_uuid(), 1, 'x')$$,
  'an OAuth client cannot add a pack');
commit;

select pg_temp.check((select count(*) from public.poker_trainer_packs) = 50, 'the packs survived the other users');

\echo ALL CHECKS PASSED
