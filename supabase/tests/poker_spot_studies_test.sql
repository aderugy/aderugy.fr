-- Migration 0035: poker_spot_studies — own rows only, no OAuth clients.
--
-- Run after stub.sql and every migration (see oauth_scope_test.sql for the
-- commands), from the repository root:
--   psql -d t -f supabase/tests/poker_spot_studies_test.sql   # ends with ALL CHECKS PASSED
-- It re-applies 0035 first: the migration must be re-runnable.
\set ON_ERROR_STOP 1
\i supabase/migrations/0035_poker_spot_studies.sql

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

insert into public.poker_spot_studies (id, name, data) values
  ('5a000000-0000-4000-8000-000000000001', 'Ac Qd 5s 76s', '{"board":["Ac","Qd","5s"]}');
select pg_temp.check(
  (select user_id = 'aaaaaaaa-0000-4000-8000-0000000000a1' from public.poker_spot_studies),
  'user_id defaults to the signed-in user');
update public.poker_spot_studies set name = 'renamed', updated_at = '2000-01-01' where id = '5a000000-0000-4000-8000-000000000001';
select pg_temp.check(
  (select updated_at > '2001-01-01' from public.poker_spot_studies),
  'updating stamps updated_at');
select pg_temp.refused(
  $$insert into public.poker_spot_studies (user_id, name, data) values ('bbbbbbbb-0000-4000-8000-0000000000b2', 'x', '{}')$$,
  'a row for another user');
select pg_temp.refused(
  $$insert into public.poker_spot_studies (name, data) values (repeat('x', 201), '{}')$$,
  'a name over 200 characters');
commit;

-- ================================================== another user
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000b2","role":"authenticated"}';
select pg_temp.check((select count(*) from public.poker_spot_studies) = 0, 'another user sees no spot');
delete from public.poker_spot_studies;
commit;

-- ================================================== OAuth client (Claude connector)
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000a1","role":"authenticated","client_id":"claude-client"}';
select pg_temp.check((select count(*) from public.poker_spot_studies) = 0, 'an OAuth client sees no spot');
select pg_temp.refused(
  $$insert into public.poker_spot_studies (name, data) values ('x', '{}')$$,
  'an OAuth client cannot add a spot');
commit;

select pg_temp.check((select count(*) from public.poker_spot_studies) = 1, 'the spot survived the other users');

\echo ALL CHECKS PASSED
