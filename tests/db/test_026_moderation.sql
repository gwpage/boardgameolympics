-- =============================================================================
-- tests/db/test_026_moderation.sql: ISSUE-026 tests for deleting messages
-- (the admin's moderation). Nothing new in the database: the grant, the
-- policy and the cascade are 001_schema.sql's and 002_rls.sql's. This file
-- pins down what the board's and the admin panel's Delete rely on (ADR-039).
--
-- HOW TO RUN (dev project only, never prod):
--   Supabase dashboard → SQL Editor → New query → paste this whole file → Run.
--     PASS: "Success. No rows returned".
--     FAIL: an error whose message starts with the [label] of the failed check.
--   Or locally, against a throwaway Postgres: tests/db/run_local.sh
--
-- SAFE TO RE-RUN: everything happens in one transaction that is rolled back at
-- the end. Test rows use t026-…@example.test addresses. The setup adds an
-- event year past the newest one, so "this year" holds only this file's rows.
--
-- Callers are simulated as in test_003_rls.sql and test_018_activity_feed.sql:
-- each check runs one statement as `anon` or as a signed-in `authenticated`
-- user, the way PostgREST would. The delete statements end in `returning id`,
-- as the app's .delete().eq('id', …).select('id') does.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- Test helpers. They live in pg_temp, so they vanish with the rollback.
-- (The same helpers as test_018_activity_feed.sql, with t026 names.)
-- -----------------------------------------------------------------------------

-- Named fixture ids, kept in transaction-local settings (t026.<name>), not in a
-- table: the Supabase SQL Editor flags any CREATE TABLE without RLS, even a
-- temporary one. The settings vanish with the final rollback.
create function pg_temp.remember(p_name text, p_id uuid)
returns uuid
language sql
as $$
  select set_config('t026.' || p_name, p_id::text, true)::uuid
$$;

create function pg_temp.fx(p_name text)
returns uuid
language plpgsql
stable
as $$
declare
  stored constant text := current_setting('t026.' || p_name, true);
begin
  -- Never set → null. Set and then rolled back → ''.
  if stored is null or stored = '' then
    raise exception 'test bug: no fixture named %', p_name;
  end if;
  return stored::uuid;
end;
$$;

-- Creates a Supabase Auth user (id and email only) and returns its id.
create function pg_temp.new_auth_user(p_tag text)
returns uuid
language sql
as $$
  insert into auth.users (id, email)
  values (gen_random_uuid(), 't026-auth-' || p_tag || '@example.test')
  returning id
$$;

-- Runs one statement as PostgREST would for this caller: as `anon` when
-- p_auth_user_id is null (signed out), otherwise as `authenticated` with JWT
-- claims whose `sub` is that auth user. Returns the number of rows the
-- statement returned (SELECT) or affected (INSERT/UPDATE/DELETE).
-- SET LOCAL is transactional, so a statement that raises also undoes the
-- role switch when the caller's exception block rolls back.
create function pg_temp.exec_as(p_auth_user_id uuid, p_sql text)
returns bigint
language plpgsql
as $$
declare
  original_role constant text := current_user;
  api_role constant text := case when p_auth_user_id is null then 'anon' else 'authenticated' end;
  row_total bigint;
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_auth_user_id, 'role', api_role)::text, true);
  execute format('set local role %I', api_role);
  execute p_sql;
  get diagnostics row_total = row_count;
  execute format('set local role %I', original_role);
  perform set_config('request.jwt.claims', '', true);
  return row_total;
end;
$$;

-- Fails unless the statement, run as the caller, returns or affects exactly
-- p_expected rows.
create function pg_temp.expect_rows(p_label text, p_auth_user_id uuid, p_sql text, p_expected bigint)
returns void
language plpgsql
as $$
declare
  actual bigint := pg_temp.exec_as(p_auth_user_id, p_sql);
begin
  assert actual = p_expected,
    format('[%s] expected %s row(s), got %s', p_label, p_expected, actual);
end;
$$;

-- Fails unless the statement, run as the caller, raises SQLSTATE p_sqlstate
-- (default 42501: permission denied).
create function pg_temp.expect_error_as(p_label text, p_auth_user_id uuid, p_sql text,
                                        p_sqlstate text default '42501')
returns void
language plpgsql
as $$
begin
  begin
    perform pg_temp.exec_as(p_auth_user_id, p_sql);
  exception when others then
    if sqlstate = p_sqlstate then
      return;
    end if;
    raise exception '[%] expected SQLSTATE % but got % (%)', p_label, p_sqlstate, sqlstate, sqlerrm;
  end;
  raise exception '[%] expected SQLSTATE % but the statement succeeded', p_label, p_sqlstate;
end;
$$;

-- Whether a message still exists, seen as the table owner (RLS doesn't apply).
create function pg_temp.message_exists(p_id uuid)
returns boolean
language sql
stable
as $$
  select exists (select 1 from public.messages where id = p_id)
$$;

-- -----------------------------------------------------------------------------
-- Fixtures, created as the table owner (RLS doesn't apply):
--   * a new, current event year; "prior year" is the year before it
--   * profiles: admin; members a and b; a deactivated admin; and a stranger
--     signed in with no profile
--   * this year's messages: msg_liked (by a, liked by a and b), msg_a (by a),
--     msg_b (by b, liked by a), msg_admin_target (by b)
--   * a prior-year message by a: the archive
-- -----------------------------------------------------------------------------
do $$
declare
  current_year integer;
  new_id uuid;
begin
  select coalesce(max(year), extract(year from current_date)::integer) + 1 into current_year
  from public.event_settings;
  insert into public.event_settings (year, event_date, theme_title)
  values (current_year, make_date(current_year, 2, 15), 'T026 Theme');

  insert into public.users (name, email, role, auth_user_id)
  values ('T026 Admin', 't026-admin@example.test', 'admin', pg_temp.remember('admin_auth', pg_temp.new_auth_user('admin')))
  returning id into new_id;
  perform pg_temp.remember('admin', new_id);

  insert into public.users (name, email, auth_user_id)
  values ('T026 A', 't026-a@example.test', pg_temp.remember('a_auth', pg_temp.new_auth_user('a')))
  returning id into new_id;
  perform pg_temp.remember('a', new_id);

  insert into public.users (name, email, auth_user_id)
  values ('T026 B', 't026-b@example.test', pg_temp.remember('b_auth', pg_temp.new_auth_user('b')))
  returning id into new_id;
  perform pg_temp.remember('b', new_id);

  insert into public.users (name, email, role, auth_user_id, is_active, deactivated_at)
  values ('T026 Former Admin', 't026-former-admin@example.test', 'admin',
          pg_temp.remember('former_admin_auth', pg_temp.new_auth_user('former-admin')), false, now());

  perform pg_temp.remember('stranger_auth', pg_temp.new_auth_user('stranger'));

  insert into public.messages (user_id, text) values (pg_temp.fx('a'), 'T026 liked') returning id into new_id;
  perform pg_temp.remember('msg_liked', new_id);
  insert into public.message_likes (message_id, user_id)
  values (pg_temp.fx('msg_liked'), pg_temp.fx('a')), (pg_temp.fx('msg_liked'), pg_temp.fx('b'));

  insert into public.messages (user_id, text) values (pg_temp.fx('a'), 'T026 by a') returning id into new_id;
  perform pg_temp.remember('msg_a', new_id);

  insert into public.messages (user_id, text) values (pg_temp.fx('b'), 'T026 by b') returning id into new_id;
  perform pg_temp.remember('msg_b', new_id);
  insert into public.message_likes (message_id, user_id) values (pg_temp.fx('msg_b'), pg_temp.fx('a'));

  insert into public.messages (user_id, text) values (pg_temp.fx('b'), 'T026 admin target') returning id into new_id;
  perform pg_temp.remember('msg_admin_target', new_id);

  insert into public.messages (user_id, text, event_year)
  values (pg_temp.fx('a'), 'T026 last year', current_year - 1) returning id into new_id;
  perform pg_temp.remember('msg_old', new_id);
end
$$;

-- -----------------------------------------------------------------------------
-- [refused] Nobody but an active admin can delete a message. RLS makes a
-- refused delete match no rows (it "succeeds" with 0), which is why the app
-- asks for the id back and treats no row as a failure.
-- -----------------------------------------------------------------------------
do $check$
begin
  -- A member, even the message's own author: members can't delete (SPEC § Message Board: the admin can).
  perform pg_temp.expect_rows('member-own', pg_temp.fx('a_auth'),
    format($$delete from public.messages where id = %L returning id$$, pg_temp.fx('msg_a')), 0);
  perform pg_temp.expect_rows('member-other', pg_temp.fx('a_auth'),
    format($$delete from public.messages where id = %L returning id$$, pg_temp.fx('msg_b')), 0);
  perform pg_temp.expect_rows('member-all', pg_temp.fx('b_auth'), $$delete from public.messages returning id$$, 0);

  -- A deactivated admin has lost admin rights (is_admin() checks is_active).
  perform pg_temp.expect_rows('deactivated-admin', pg_temp.fx('former_admin_auth'),
    format($$delete from public.messages where id = %L returning id$$, pg_temp.fx('msg_a')), 0);

  -- Signed in with no profile: nothing.
  perform pg_temp.expect_rows('stranger', pg_temp.fx('stranger_auth'),
    format($$delete from public.messages where id = %L returning id$$, pg_temp.fx('msg_a')), 0);

  -- Signed out: refused outright (anon has no grant on messages). The statement
  -- alone can't prove there's no DELETE grant, since its WHERE clause also needs
  -- SELECT, which anon lacks too; so check the grant itself as well.
  perform pg_temp.expect_error_as('anon', null,
    format($$delete from public.messages where id = %L$$, pg_temp.fx('msg_a')));
  assert not has_table_privilege('anon', 'public.messages', 'delete'),
    '[anon-no-grant] anon must have no DELETE on messages';
  assert not has_table_privilege('anon', 'public.messages', 'select'),
    '[anon-no-grant] anon must have no SELECT on messages';

  assert pg_temp.message_exists(pg_temp.fx('msg_a')), '[refused-kept] msg_a must still exist';
  assert pg_temp.message_exists(pg_temp.fx('msg_b')), '[refused-kept] msg_b must still exist';
  assert (select count(*) from public.message_likes where message_id = pg_temp.fx('msg_b')) = 1,
    '[refused-kept] msg_b''s like must still exist';
end
$check$;

-- -----------------------------------------------------------------------------
-- [admin-delete] The admin deletes a liked message: the message, its likes and
-- its activity feed entry all go, and nothing else does.
-- -----------------------------------------------------------------------------
do $check$
declare
  feed_before bigint;
begin
  feed_before := pg_temp.exec_as(pg_temp.fx('a_auth'), $$select 1 from public.activity_feed$$);
  perform pg_temp.expect_rows('feed-has-it', pg_temp.fx('a_auth'),
    format($$select 1 from public.activity_feed where id = %L$$, pg_temp.fx('msg_liked')), 1);

  -- One row back: the id the app asks for.
  perform pg_temp.expect_rows('admin-delete', pg_temp.fx('admin_auth'),
    format($$delete from public.messages where id = %L returning id$$, pg_temp.fx('msg_liked')), 1);

  assert not pg_temp.message_exists(pg_temp.fx('msg_liked')), '[admin-delete-gone] the message must be gone';
  assert (select count(*) from public.message_likes where message_id = pg_temp.fx('msg_liked')) = 0,
    '[admin-delete-likes] its likes must go with it (ON DELETE CASCADE)';
  perform pg_temp.expect_rows('admin-delete-feed', pg_temp.fx('a_auth'),
    format($$select 1 from public.activity_feed where id = %L$$, pg_temp.fx('msg_liked')), 0);
  perform pg_temp.expect_rows('admin-delete-feed-others-stay', pg_temp.fx('a_auth'),
    $$select 1 from public.activity_feed$$, feed_before - 1);

  -- Other messages and their likes are untouched.
  assert pg_temp.message_exists(pg_temp.fx('msg_b')), '[admin-delete-others] msg_b must still exist';
  assert (select count(*) from public.message_likes where message_id = pg_temp.fx('msg_b')) = 1,
    '[admin-delete-others] msg_b''s like must still exist';

  -- Deleting it again: nothing left to delete, so no row (the app says to reload).
  perform pg_temp.expect_rows('admin-delete-again', pg_temp.fx('admin_auth'),
    format($$delete from public.messages where id = %L returning id$$, pg_temp.fx('msg_liked')), 0);

  -- Any author's message: the admin's rights don't depend on who wrote it.
  perform pg_temp.expect_rows('admin-delete-any-author', pg_temp.fx('admin_auth'),
    format($$delete from public.messages where id = %L returning id$$, pg_temp.fx('msg_admin_target')), 1);
end
$check$;

-- -----------------------------------------------------------------------------
-- [archive] Earlier years' messages can't be deleted through the API, even by
-- the admin: a DELETE with a WHERE clause also needs the row to pass the
-- SELECT policy, which shows only the current year (ADR-017). The archive
-- stays whole; only the SQL Editor could remove an old message.
-- -----------------------------------------------------------------------------
do $check$
begin
  perform pg_temp.expect_rows('archive-admin', pg_temp.fx('admin_auth'),
    format($$delete from public.messages where id = %L returning id$$, pg_temp.fx('msg_old')), 0);
  assert pg_temp.message_exists(pg_temp.fx('msg_old')), '[archive-kept] last year''s message must still exist';
end
$check$;

rollback;
