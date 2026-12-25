-- Migration 0037: poker_trainer_trees — own rows only, no OAuth clients, capped.
--
-- Run after stub.sql and every migration (see oauth_scope_test.sql for the
-- commands), from the repository root:
--   psql -d t -f supabase/tests/poker_trainer_trees_test.sql   # ends with ALL CHECKS PASSED
-- It re-applies 0037 first: the migration must be re-runnable.
\set ON_ERROR_STOP 1
\i supabase/migrations/0037_poker_trainer_trees.sql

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

insert into public.poker_trainer_trees (group_id, group_name, file, board, turns, data) values
  ('9a000000-0000-4000-8000-000000000001', 'SRP', 'SRP/BB vs BTN/Kh7d2c.cfr', 'Kh 7d 2c', 'As 3d', 'H4sIAAAA');
select pg_temp.check(
  (select user_id = 'aaaaaaaa-0000-4000-8000-0000000000a1' and bytes = 8 from public.poker_trainer_trees),
  'user_id defaults to the signed-in user, bytes is the size of data');
select pg_temp.refused(
  $$insert into public.poker_trainer_trees (user_id, group_id, file, data) values ('bbbbbbbb-0000-4000-8000-0000000000b2', gen_random_uuid(), 'a', 'x')$$,
  'a row for another user');
select pg_temp.refused(
  $$insert into public.poker_trainer_trees (group_id, file, data) values (gen_random_uuid(), 'a', repeat('x', 8000001))$$,
  'a tree over 8 MB');

insert into public.poker_trainer_trees (group_id, group_name, file, data)
  values ('9a000000-0000-4000-8000-000000000001', 'renamed', 'SRP/BB vs BTN/Kh7d2c.cfr', 'H4sIAAAAAAAA')
  on conflict (user_id, group_id, file) do update set group_name = excluded.group_name, data = excluded.data;
select pg_temp.check(
  (select count(*) = 1 and min(group_name) = 'renamed' and min(bytes) = 12 from public.poker_trainer_trees),
  'a save sent again replaces its row');

insert into public.poker_trainer_trees (group_id, file, data)
  select '9a000000-0000-4000-8000-000000000002', 'big ' || i, repeat('x', 7999000) from generate_series(1, 25) i;
select pg_temp.refused(
  $$insert into public.poker_trainer_trees (group_id, file, data) values ('9a000000-0000-4000-8000-000000000002', 'one more', repeat('x', 7999000))$$,
  'more than 200 MB');
insert into public.poker_trainer_trees (group_id, file, data)
  values ('9a000000-0000-4000-8000-000000000002', 'big 1', repeat('y', 7999000))
  on conflict (user_id, group_id, file) do update set data = excluded.data;
delete from public.poker_trainer_trees where group_id = '9a000000-0000-4000-8000-000000000002';
select pg_temp.check((select count(*) from public.poker_trainer_trees) = 1, 'near the limit, a save sent again still replaces its row');
commit;

-- ================================================== another user
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000b2","role":"authenticated"}';
select pg_temp.check((select count(*) from public.poker_trainer_trees) = 0, 'another user sees no tree');
-- The same group and save are another row for them.
insert into public.poker_trainer_trees (group_id, file, data)
  values ('9a000000-0000-4000-8000-000000000001', 'SRP/BB vs BTN/Kh7d2c.cfr', 'x')
  on conflict (user_id, group_id, file) do update set data = excluded.data;
update public.poker_trainer_trees set data = 'mine';
delete from public.poker_trainer_trees;
commit;

-- ================================================== OAuth client (Claude connector)
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000a1","role":"authenticated","client_id":"claude-client"}';
select pg_temp.check((select count(*) from public.poker_trainer_trees) = 0, 'an OAuth client sees no tree');
select pg_temp.refused(
  $$insert into public.poker_trainer_trees (group_id, file, data) values (gen_random_uuid(), 'a', 'x')$$,
  'an OAuth client cannot add a tree');
commit;

select pg_temp.check((select count(*) = 1 and min(data) = 'H4sIAAAAAAAA' from public.poker_trainer_trees), 'the tree survived the other users');
select pg_temp.check(to_regclass('public.poker_trainer_packs') is null, 'the packs of 0036 are gone');

\echo ALL CHECKS PASSED
