-- =============================================================================
-- tests/db/test_018_activity_feed.sql: ISSUE-018 tests for the activity_feed
-- view (db/migrations/004_activity_feed.sql, ADR-028).
--
-- HOW TO RUN (dev project only, never prod):
--   Apply db/migrations/004_activity_feed.sql first.
--   Supabase dashboard → SQL Editor → New query → paste this whole file → Run.
--     PASS: "Success. No rows returned".
--     FAIL: an error whose message starts with the [label] of the failed check.
--   Or locally, against a throwaway Postgres: tests/db/run_local.sh
--
-- SAFE TO RE-RUN: everything happens in one transaction that is rolled back at
-- the end. Test rows use t018-…@example.test addresses. The setup adds an
-- event year past the newest one, so "this year" holds only this file's rows.
--
-- Callers are simulated as in test_003_rls.sql: each check runs one statement
-- as `anon` or as a signed-in `authenticated` user, the way PostgREST would.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- Test helpers. They live in pg_temp, so they vanish with the rollback.
-- -----------------------------------------------------------------------------

-- Named fixture ids, so each do-block can find the rows the setup created.
-- They're kept in transaction-local custom settings (t018.<name>), not in a
-- table. The Supabase SQL Editor flags any CREATE TABLE without RLS, even a
-- temporary one, and the fix it suggests breaks the script. The settings
-- vanish with the final rollback.
create function pg_temp.remember(p_name text, p_id uuid)
returns uuid
language sql
as $$
  select set_config('t018.' || p_name, p_id::text, true)::uuid
$$;

create function pg_temp.fx(p_name text)
returns uuid
language plpgsql
stable
as $$
declare
  stored constant text := current_setting('t018.' || p_name, true);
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
  values (gen_random_uuid(), 't018-auth-' || p_tag || '@example.test')
  returning id
$$;

-- Runs one statement as PostgREST would for this caller: as `anon` when
-- p_auth_user_id is null (signed out), otherwise as `authenticated` with JWT
-- claims whose `sub` is that auth user. Returns the number of rows the
-- statement returned (SELECT) or affected (INSERT/UPDATE/DELETE).
-- The role is switched back before returning. If the statement raises, the
-- caller's exception block rolls back its subtransaction, and that undoes the
-- role switch too, because SET LOCAL is transactional.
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

-- Like exec_as, but returns the first column of the first row, as text.
create function pg_temp.value_as(p_auth_user_id uuid, p_sql text)
returns text
language plpgsql
as $$
declare
  original_role constant text := current_user;
  api_role constant text := case when p_auth_user_id is null then 'anon' else 'authenticated' end;
  result text;
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_auth_user_id, 'role', api_role)::text, true);
  execute format('set local role %I', api_role);
  execute p_sql into result;
  execute format('set local role %I', original_role);
  perform set_config('request.jwt.claims', '', true);
  return result;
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
-- (default 42501: permission denied, or a row rejected by an RLS policy).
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

-- -----------------------------------------------------------------------------
-- Fixtures, created as the table owner (RLS doesn't apply):
--   * a new, current event year; "prior year" is the year before it
--   * profiles: admin, a, b, former (deactivated), each with a country, so the
--     trigger logs a claim for each; and a stranger with no profile
--   * messages this year: msg_a, msg_former, msg_long (by b, 141 characters)
--   * a message and a claim in the prior year
--   * times, newest first: msg_a, claim b, claim a, msg_long, msg_former,
--     claim former, claim admin. Claims and messages are interleaved, so a feed
--     that merely put one kind after the other would fail [newest-first]
-- -----------------------------------------------------------------------------
do $$
declare
  current_year integer;
  base constant timestamptz := now();
  new_id uuid;
begin
  select coalesce(max(year), extract(year from current_date)::integer) + 1 into current_year
  from public.event_settings;
  insert into public.event_settings (year, event_date, theme_title)
  values (current_year, make_date(current_year, 2, 15), 'T018 Theme');

  insert into public.users (name, email, role, country, auth_user_id)
  values ('T018 Admin', 't018-admin@example.test', 'admin', 'T018 Gondor',
          pg_temp.remember('admin_auth', pg_temp.new_auth_user('admin')))
  returning id into new_id;
  perform pg_temp.remember('admin', new_id);

  insert into public.users (name, email, country, flag_url, auth_user_id)
  values ('T018 A', 't018-a@example.test', 'T018 Arnor', 'https://example.test/a.png',
          pg_temp.remember('a_auth', pg_temp.new_auth_user('a')))
  returning id into new_id;
  perform pg_temp.remember('a', new_id);

  insert into public.users (name, email, country, auth_user_id)
  values ('T018 B', 't018-b@example.test', 'T018 Bree', pg_temp.remember('b_auth', pg_temp.new_auth_user('b')))
  returning id into new_id;
  perform pg_temp.remember('b', new_id);

  insert into public.users (name, email, country, auth_user_id, is_active, deactivated_at)
  values ('T018 Former', 't018-former@example.test', 'T018 Fornost',
          pg_temp.remember('former_auth', pg_temp.new_auth_user('former')), false, now())
  returning id into new_id;
  perform pg_temp.remember('former', new_id);

  perform pg_temp.remember('stranger_auth', pg_temp.new_auth_user('stranger'));

  insert into public.messages (user_id, text, created_at)
  values (pg_temp.fx('a'), 'T018 hello', base - interval '1 minute') returning id into new_id;
  perform pg_temp.remember('msg_a', new_id);
  insert into public.messages (user_id, text, created_at)
  values (pg_temp.fx('b'), repeat('é', 141), base - interval '4 minutes') returning id into new_id;
  perform pg_temp.remember('msg_long', new_id);
  insert into public.messages (user_id, text, created_at)
  values (pg_temp.fx('former'), repeat('x', 140), base - interval '5 minutes') returning id into new_id;
  perform pg_temp.remember('msg_former', new_id);

  -- The trigger stamped every claim with now(); spread them out.
  update public.country_claims c
  set claimed_at = base - case c.user_id
    when pg_temp.fx('b') then interval '2 minutes'
    when pg_temp.fx('a') then interval '3 minutes'
    when pg_temp.fx('former') then interval '6 minutes'
    else interval '7 minutes' end
  where c.user_id in (pg_temp.fx('admin'), pg_temp.fx('a'), pg_temp.fx('b'), pg_temp.fx('former'));

  -- Newer than everything else, so only the year can keep them out.
  insert into public.messages (user_id, text, event_year, created_at)
  values (pg_temp.fx('a'), 'T018 last year', current_year - 1, base);
  insert into public.country_claims (user_id, country, event_year, claimed_at)
  values (pg_temp.fx('b'), 'T018 Old Bree', current_year - 1, base);
end
$$;

-- -----------------------------------------------------------------------------
-- [definition] The view runs as the caller, and only `authenticated` may read it.
-- -----------------------------------------------------------------------------
do $$
begin
  assert (select 'security_invoker=true' = any (reloptions) from pg_class where oid = 'public.activity_feed'::regclass),
    '[definition-invoker] activity_feed must have security_invoker = true, or it bypasses RLS';
  assert has_table_privilege('authenticated', 'public.activity_feed', 'select'),
    '[definition-select] authenticated may read activity_feed';
  assert not has_table_privilege('anon', 'public.activity_feed', 'select, insert, update, delete, truncate, references, trigger'),
    '[definition-anon] anon has no privilege on activity_feed';
  assert not has_table_privilege('authenticated', 'public.activity_feed', 'insert, update, delete, truncate, references, trigger'),
    '[definition-read-only] authenticated may only read activity_feed';
end
$$;

-- -----------------------------------------------------------------------------
-- [both-kinds] [newest-first] What a member sees, in the order the app asks for.
-- -----------------------------------------------------------------------------
do $$
declare
  feed constant text := pg_temp.value_as(pg_temp.fx('a_auth'), $sql$
    select string_agg(f.kind || ':' || coalesce(f.actor_name, '(none)') || ':' || coalesce(f.country, '-'), ' | '
                      order by f.occurred_at desc, f.id desc)
    from public.activity_feed f
  $sql$);
begin
  assert feed = 'message:T018 A:- | claim:T018 B:T018 Bree | claim:T018 A:T018 Arnor | message:T018 B:- | '
             || 'message:(none):- | claim:(none):T018 Fornost | claim:T018 Admin:T018 Gondor',
    format('[both-kinds] [newest-first] a member''s feed was: %s', feed);
end
$$;

-- The actor's flag comes along; people without one have null.
do $check$
begin
  perform pg_temp.expect_rows('actor-flag', pg_temp.fx('a_auth'),
    $$select 1 from public.activity_feed where actor_name = 'T018 A' and actor_flag_url = 'https://example.test/a.png'$$, 2);
  perform pg_temp.expect_rows('actor-no-flag', pg_temp.fx('a_auth'),
    $$select 1 from public.activity_feed where actor_name = 'T018 B' and actor_flag_url is null$$, 2);
end
$check$;

-- A removed person's items stay, without their name for members. The admin, who may see deactivated profiles, sees it.
do $check$
begin
  perform pg_temp.expect_rows('former-hidden-from-members', pg_temp.fx('a_auth'),
    $$select 1 from public.activity_feed where actor_name is null and actor_flag_url is null$$, 2);
  perform pg_temp.expect_rows('former-named-for-admin', pg_temp.fx('admin_auth'),
    $$select 1 from public.activity_feed where actor_name = 'T018 Former'$$, 2);
end
$check$;

-- Previews: messages only, cut at 140 characters (not bytes), and marked when cut.
do $check$
begin
  perform pg_temp.expect_rows('preview-short', pg_temp.fx('a_auth'),
    format($$select 1 from public.activity_feed where id = %L and message_preview = 'T018 hello'$$, pg_temp.fx('msg_a')), 1);
  perform pg_temp.expect_rows('preview-cut', pg_temp.fx('a_auth'),
    format($$select 1 from public.activity_feed where id = %L and message_preview = repeat('é', 140) || '…'$$, pg_temp.fx('msg_long')), 1);
  perform pg_temp.expect_rows('preview-exactly-140', pg_temp.fx('a_auth'),
    format($$select 1 from public.activity_feed where id = %L and message_preview = repeat('x', 140)$$, pg_temp.fx('msg_former')), 1);
  perform pg_temp.expect_rows('preview-none-for-claims', pg_temp.fx('a_auth'),
    $$select 1 from public.activity_feed where kind = 'claim' and message_preview is not null$$, 0);
end
$check$;

-- -----------------------------------------------------------------------------
-- [prior-year] Last year's rows are left out: for members (RLS would do it
-- too), and for the table owner, whom RLS doesn't limit, so the view's own
-- year filter is what's being checked.
-- -----------------------------------------------------------------------------
do $check$
begin
  perform pg_temp.expect_rows('prior-year-member', pg_temp.fx('a_auth'),
    $$select 1 from public.activity_feed where message_preview = 'T018 last year' or country = 'T018 Old Bree'$$, 0);
  do $$
  begin
    assert not exists (
      select 1 from public.activity_feed where message_preview = 'T018 last year' or country = 'T018 Old Bree'
    ), '[prior-year-owner] the view itself must filter on the current event year';
  end
  $$;
end
$check$;

-- -----------------------------------------------------------------------------
-- [outsiders] Signed out: refused. Signed in without an active profile: nothing.
-- -----------------------------------------------------------------------------
do $check$
begin
  perform pg_temp.expect_error_as('anon', null, $$select 1 from public.activity_feed$$);
  perform pg_temp.expect_rows('stranger', pg_temp.fx('stranger_auth'), $$select 1 from public.activity_feed$$, 0);
  perform pg_temp.expect_rows('deactivated', pg_temp.fx('former_auth'), $$select 1 from public.activity_feed$$, 0);
end
$check$;

-- -----------------------------------------------------------------------------
-- [deleted-message] When the admin deletes a message, its feed item goes too.
-- -----------------------------------------------------------------------------
do $check$
begin
  perform pg_temp.expect_rows('deleted-message-delete', pg_temp.fx('admin_auth'),
    format($$delete from public.messages where id = %L$$, pg_temp.fx('msg_a')), 1);
  perform pg_temp.expect_rows('deleted-message-gone', pg_temp.fx('a_auth'),
    format($$select 1 from public.activity_feed where id = %L$$, pg_temp.fx('msg_a')), 0);
  perform pg_temp.expect_rows('deleted-message-others-stay', pg_temp.fx('a_auth'), $$select 1 from public.activity_feed$$, 6);
end
$check$;

rollback;
