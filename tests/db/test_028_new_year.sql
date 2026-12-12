-- =============================================================================
-- tests/db/test_028_new_year.sql: ISSUE-028 tests for Start New Year, the
-- start_new_year() function in db/migrations/009_start_new_year.sql
-- (ADR-045; SPEC.md § Yearly Lifecycle; ADR-008).
--
-- HOW TO RUN (dev project only, never prod):
--   First apply db/migrations/009_start_new_year.sql.
--   Supabase dashboard → SQL Editor → New query → paste this whole file → Run.
--     PASS: "Success. No rows returned".
--     FAIL: an error whose message starts with the [label] of the failed check.
--   Or locally, against a throwaway Postgres: tests/db/run_local.sh
--
-- SAFE TO RE-RUN: everything happens in one transaction that is rolled back at
-- the end, so dev stays in the year it's in. Test rows use
-- t028-…@example.test addresses. The setup adds an event year past the newest
-- one ("this year" below), and the reset then starts the year after it ("next
-- year"). While it runs (a second or two) it holds a lock on every profile,
-- because the reset touches them all, and it briefly adds a trigger to
-- public.users and one to public.event_settings to force a failure. The
-- rollback takes all of it away.
--
-- Callers are simulated as in test_003_rls.sql and test_024_admin_users.sql:
-- each check runs one statement as `anon` or as a signed-in `authenticated`
-- user, the way PostgREST would.
--
-- WHAT A RESET MUST DO (ISSUE-028's acceptance criteria)
--   * only an active admin may start a year, and only a year after the
--     current one;
--   * it adds the new year's event_settings row, so current_event_year()
--     moves to it, and the board, the activity feed and the claims start
--     empty, while last year's rows stay in the database;
--   * every profile loses its country and flag and goes back to "no
--     response"; accounts, roles, active status and sign-in links stay;
--   * clearing countries logs no claims, and flag files stay in storage;
--   * last year's pending invitations stop working;
--   * it all happens or none of it does.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- Test helpers. They live in pg_temp, so they vanish with the rollback.
-- (The same helpers as test_024_admin_users.sql, with t028 names, plus a few
-- for years and for "did anything change?".)
-- -----------------------------------------------------------------------------

-- Named fixture values, kept in transaction-local settings (t028.<name>), not
-- in a table: the Supabase SQL Editor flags any CREATE TABLE without RLS,
-- even a temporary one. The settings vanish with the final rollback.
create function pg_temp.remember(p_name text, p_id uuid)
returns uuid
language sql
as $$
  select set_config('t028.' || p_name, p_id::text, true)::uuid
$$;

create function pg_temp.remember_text(p_name text, p_value text)
returns text
language sql
as $$
  select set_config('t028.' || p_name, p_value, true)
$$;

create function pg_temp.recall(p_name text)
returns text
language plpgsql
stable
as $$
declare
  stored constant text := current_setting('t028.' || p_name, true);
begin
  -- Never set → null. Set and then rolled back → ''.
  if stored is null or stored = '' then
    raise exception 'test bug: no fixture named %', p_name;
  end if;
  return stored;
end;
$$;

create function pg_temp.fx(p_name text)
returns uuid
language sql
stable
as $$
  select pg_temp.recall(p_name)::uuid
$$;

-- "This year": the event year the setup adds, current until the reset.
create function pg_temp.this_year()
returns integer
language sql
stable
as $$
  select pg_temp.recall('this_year')::integer
$$;

-- "Next year": the year the reset starts.
create function pg_temp.next_year()
returns integer
language sql
stable
as $$
  select pg_temp.this_year() + 1
$$;

-- Creates a Supabase Auth user with a confirmed address and returns its id.
create function pg_temp.new_auth_user(p_email text)
returns uuid
language sql
as $$
  insert into auth.users (id, email, email_confirmed_at)
  values (gen_random_uuid(), p_email, now())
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

-- Runs a query as the caller (as exec_as does) and returns its first column
-- of its first row, as text.
create function pg_temp.scalar_as(p_auth_user_id uuid, p_sql text)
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
-- (default 42501: permission denied). The exception block is a savepoint, so
-- a refused call is undone the way PostgREST undoes a failed request: its
-- whole transaction rolls back.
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

-- The call the New Year panel makes (public/js/admin-new-year.js): next
-- year, on 13 February, unless told otherwise. Named arguments, as
-- supabase-js sends them. A null title or description is sent as null.
create function pg_temp.start_sql(
  p_year integer default null,
  p_title text default 'T028 Next Theme',
  p_desc text default ''
)
returns text
language sql
stable
as $$
  select format(
    'select public.start_new_year(new_year => %s, event_date => %L, theme_title => %s, theme_desc => %s)',
    coalesce(p_year, pg_temp.next_year()),
    make_date(pg_temp.next_year(), 2, 13),
    quote_nullable(p_title),
    quote_nullable(p_desc)
  )
$$;

-- Everything a reset could touch, as one hash: every event_settings row,
-- every profile (every column), every invitation, and how many claims,
-- messages, likes and stored files there are. Equal hashes before and after
-- a refused call mean it changed nothing.
create function pg_temp.fingerprint()
returns text
language sql
stable
as $$
  select md5(concat_ws('|',
    (select string_agg(s::text, ',' order by s.year) from public.event_settings s),
    (select string_agg(u::text, ',' order by u.id) from public.users u),
    (select string_agg(i::text, ',' order by i.id) from public.invitations i),
    (select count(*)::text from public.country_claims),
    (select count(*)::text from public.messages),
    (select count(*)::text from public.message_likes),
    (select count(*)::text from storage.objects)
  ))
$$;

-- What a reset must leave alone on every profile: everything but country,
-- flag_url and rsvp. Accounts, roles, active status, sign-in links,
-- invitations, registration.
create function pg_temp.accounts_fingerprint()
returns text
language sql
stable
as $$
  select md5(coalesce(string_agg(
    row(u.id, u.name, u.email, u.role, u.is_active, u.deactivated_at, u.auth_user_id,
        u.invitation_id, u.registered_at, u.created_at)::text,
    ',' order by u.id), ''))
  from public.users u
$$;

-- A profile as the table owner sees it (RLS doesn't apply).
create function pg_temp.profile(p_id uuid)
returns public.users
language sql
stable
as $$
  select * from public.users where id = p_id
$$;

-- An invitation as the table owner sees it.
create function pg_temp.invitation(p_id uuid)
returns public.invitations
language sql
stable
as $$
  select * from public.invitations where id = p_id
$$;

-- claim_membership(token) as the given signed-in user: its outcome.
create function pg_temp.claim_outcome(p_auth_user_id uuid, p_token text default null)
returns text
language sql
as $$
  select pg_temp.scalar_as(p_auth_user_id,
    format('select outcome from public.claim_membership(%L)', p_token))
$$;

-- The trigger function that forces a failure part-way through a reset. A
-- custom SQLSTATE, so the test knows it was this failure and nothing else.
create function pg_temp.forced_failure()
returns trigger
language plpgsql
as $$
begin
  raise exception 't028: forced failure on % of %', tg_op, tg_table_name
    using errcode = 'T0028';
end;
$$;

-- -----------------------------------------------------------------------------
-- Fixtures, created as the table owner (RLS doesn't apply), all in "this
-- year", the new current event:
--   * the admin; member m; a removed admin; a stranger signed in with no
--     profile; an offline guest (no login yet, as the admin registers them)
--   * every one of them has a country, and m and the removed admin a flag,
--     with m's flag file in storage; RSVPs of every kind
--   * two messages, each with a meeple; country claims (logged by the
--     trigger as the countries are set)
--   * a pending link for 2 people, already used by one (link_guest), and a
--     pending email invitation to t028-invited@example.test, unused
-- -----------------------------------------------------------------------------
do $$
declare
  this_year integer;
  new_id uuid;
begin
  select coalesce(max(year), extract(year from current_date)::integer) + 1 into this_year
  from public.event_settings;
  perform pg_temp.remember_text('this_year', this_year::text);
  insert into public.event_settings (year, event_date, theme_title, theme_desc)
  values (this_year, make_date(this_year, 2, 15), 'T028 This Theme', 'T028 this year''s blurb');

  insert into public.users (name, email, role, auth_user_id, country, rsvp)
  values ('T028 Admin', 't028-admin@example.test', 'admin',
          pg_temp.remember('admin_auth', pg_temp.new_auth_user('t028-admin@example.test')),
          'T028 Hostland', 'attending')
  returning id into new_id;
  perform pg_temp.remember('admin', new_id);

  insert into public.users (name, email, auth_user_id, country, flag_url, rsvp)
  values ('T028 M', 't028-m@example.test',
          pg_temp.remember('m_auth', pg_temp.new_auth_user('t028-m@example.test')),
          'T028 Ruritania', 'https://example.test/storage/v1/object/public/flags/t028-m/1.png', 'attending')
  returning id into new_id;
  perform pg_temp.remember('m', new_id);

  insert into public.users (name, email, role, auth_user_id, is_active, deactivated_at, country, flag_url, rsvp)
  values ('T028 Former Admin', 't028-former-admin@example.test', 'admin',
          pg_temp.remember('former_admin_auth', pg_temp.new_auth_user('t028-former-admin@example.test')),
          false, now(), 'T028 Elsewhere', 'https://example.test/flags/t028-former.png', 'not_attending')
  returning id into new_id;
  perform pg_temp.remember('former_admin', new_id);

  perform pg_temp.remember('stranger_auth', pg_temp.new_auth_user('t028-stranger@example.test'));

  insert into public.users (name, email, country, rsvp)
  values ('T028 Offline', 't028-offline@example.test', 'T028 Freedonia', 'not_attending')
  returning id into new_id;
  perform pg_temp.remember('offline', new_id);

  -- m's flag file: it must still be there after the reset (the archive).
  insert into storage.objects (bucket_id, name) values ('flags', pg_temp.fx('m') || '/t028-flag.png')
  returning id into new_id;
  perform pg_temp.remember('m_flag_file', new_id);

  insert into public.messages (user_id, text) values (pg_temp.fx('m'), 'T028 by m, this year')
  returning id into new_id;
  perform pg_temp.remember('msg_m', new_id);
  insert into public.messages (user_id, text) values (pg_temp.fx('admin'), 'T028 by the admin, this year')
  returning id into new_id;
  perform pg_temp.remember('msg_admin', new_id);
  insert into public.message_likes (message_id, user_id) values (pg_temp.fx('msg_m'), pg_temp.fx('admin'));
  insert into public.message_likes (message_id, user_id) values (pg_temp.fx('msg_admin'), pg_temp.fx('m'));

  insert into public.invitations (type, max_uses) values ('link', 2)
  returning id into new_id;
  perform pg_temp.remember('inv_link', new_id);
  insert into public.invitations (type, email) values ('email', 't028-invited@example.test')
  returning id into new_id;
  perform pg_temp.remember('inv_email', new_id);
end
$$;

-- The link works this year: one person joins with it, leaving one use. After
-- the reset, the second person must be refused ([tokens]), which shows it's
-- the new year that stopped it, not the link itself.
do $check$
declare
  outcome text;
begin
  perform pg_temp.remember('link_guest_auth', pg_temp.new_auth_user('t028-link-guest@example.test'));
  outcome := pg_temp.claim_outcome(pg_temp.fx('link_guest_auth'),
    (pg_temp.invitation(pg_temp.fx('inv_link'))).token);
  assert outcome = 'created', format('[setup-link] the link works this year: expected created, got %s', outcome);
  assert (pg_temp.invitation(pg_temp.fx('inv_link'))).use_count = 1
     and (pg_temp.invitation(pg_temp.fx('inv_link'))).status = 'pending',
    '[setup-link] one use taken, one left';

  -- The setup is what the tests think it is.
  assert public.current_event_year() = pg_temp.this_year(), '[setup] this year is the current event year';
  perform pg_temp.expect_rows('setup-board', pg_temp.fx('m_auth'), 'select id from public.messages', 2);
  perform pg_temp.expect_rows('setup-likes', pg_temp.fx('m_auth'), 'select id from public.message_likes', 2);
  -- One claim per profile given a country: the admin, m, the removed admin and the offline guest.
  perform pg_temp.expect_rows('setup-claims', pg_temp.fx('m_auth'), 'select id from public.country_claims', 4);
end
$check$;

-- -----------------------------------------------------------------------------
-- [who] Only an active admin may start a new year. A member, a removed
-- admin, a signed-in stranger and anon are all refused (42501), and nothing
-- changes.
-- -----------------------------------------------------------------------------
do $check$
declare
  before constant text := pg_temp.fingerprint();
begin
  perform pg_temp.expect_error_as('who-member', pg_temp.fx('m_auth'), pg_temp.start_sql());
  perform pg_temp.expect_error_as('who-former-admin', pg_temp.fx('former_admin_auth'), pg_temp.start_sql());
  perform pg_temp.expect_error_as('who-stranger', pg_temp.fx('stranger_auth'), pg_temp.start_sql());
  -- anon has no EXECUTE at all, which is also 42501.
  perform pg_temp.expect_error_as('who-anon', null, pg_temp.start_sql());

  assert pg_temp.fingerprint() = before, '[who-unchanged] a refused call changes nothing';
  assert public.current_event_year() = pg_temp.this_year(), '[who-year] still this year';
end
$check$;

-- -----------------------------------------------------------------------------
-- [year] The new year must come after the current one (22023). The same year
-- again, an earlier one, or none at all are refused, and nothing changes.
-- Years can only go forward: the archive is "every year but the newest", so
-- starting an earlier one would bring nothing back and hide nothing.
-- -----------------------------------------------------------------------------
do $check$
declare
  before constant text := pg_temp.fingerprint();
begin
  perform pg_temp.expect_error_as('year-same', pg_temp.fx('admin_auth'),
    pg_temp.start_sql(p_year => pg_temp.this_year()), '22023');
  perform pg_temp.expect_error_as('year-earlier', pg_temp.fx('admin_auth'),
    pg_temp.start_sql(p_year => pg_temp.this_year() - 1), '22023');
  perform pg_temp.expect_error_as('year-null', pg_temp.fx('admin_auth'),
    format($$select public.start_new_year(new_year => null, event_date => %L, theme_title => 'T028 Next Theme')$$,
           make_date(pg_temp.next_year(), 2, 13)), '22023');

  assert pg_temp.fingerprint() = before, '[year-unchanged] a refused year changes nothing';
end
$check$;

-- -----------------------------------------------------------------------------
-- [fields] The new year's date and theme follow the table's own checks, as
-- the Theme panel's do (001_schema.sql): a date is required (23502); the
-- title isn't blank and is at most 100 characters, the description at most
-- 1,000 (23514). Refused, nothing changes.
-- -----------------------------------------------------------------------------
do $check$
declare
  before constant text := pg_temp.fingerprint();
begin
  perform pg_temp.expect_error_as('fields-blank-title', pg_temp.fx('admin_auth'),
    pg_temp.start_sql(p_title => '   '), '23514');
  perform pg_temp.expect_error_as('fields-null-title', pg_temp.fx('admin_auth'),
    pg_temp.start_sql(p_title => null), '23514');
  perform pg_temp.expect_error_as('fields-long-title', pg_temp.fx('admin_auth'),
    pg_temp.start_sql(p_title => repeat('t', 101)), '23514');
  perform pg_temp.expect_error_as('fields-long-desc', pg_temp.fx('admin_auth'),
    pg_temp.start_sql(p_desc => repeat('d', 1001)), '23514');
  perform pg_temp.expect_error_as('fields-null-date', pg_temp.fx('admin_auth'),
    format($$select public.start_new_year(new_year => %s, event_date => null, theme_title => 'T028 Next Theme')$$,
           pg_temp.next_year()), '23502');

  assert pg_temp.fingerprint() = before, '[fields-unchanged] refused fields change nothing';
end
$check$;

-- -----------------------------------------------------------------------------
-- [rollback-profiles] [rollback-settings] A failure part-way through leaves
-- everything as it was. A trigger raises while the reset clears the
-- profiles, and then, separately, while it adds the new year's row. Whichever
-- of those the function does second, one of the two failures comes after the
-- other step has already happened: that's the "mid-transaction" failure.
-- The call must fail (an exception handler inside the function that carried
-- on would leave the new year half made), and afterwards no new year, no
-- profile changed, no claim, message, like, invitation or file touched.
-- -----------------------------------------------------------------------------
do $check$
declare
  before constant text := pg_temp.fingerprint();
begin
  create trigger t028_forced_failure
    after update on public.users
    for each row execute function pg_temp.forced_failure();
  perform pg_temp.expect_error_as('rollback-profiles', pg_temp.fx('admin_auth'), pg_temp.start_sql(), 'T0028');
  drop trigger t028_forced_failure on public.users;

  assert pg_temp.fingerprint() = before, '[rollback-profiles-unchanged] everything is as it was';
  assert public.current_event_year() = pg_temp.this_year(), '[rollback-profiles-year] still this year';
  assert not exists (select 1 from public.event_settings where year = pg_temp.next_year()),
    '[rollback-profiles-no-row] no row for next year';
  assert (pg_temp.profile(pg_temp.fx('m'))).country = 'T028 Ruritania',
    '[rollback-profiles-country] m still has a country';

  create trigger t028_forced_failure
    after insert on public.event_settings
    for each row execute function pg_temp.forced_failure();
  perform pg_temp.expect_error_as('rollback-settings', pg_temp.fx('admin_auth'), pg_temp.start_sql(), 'T0028');
  drop trigger t028_forced_failure on public.event_settings;

  assert pg_temp.fingerprint() = before, '[rollback-settings-unchanged] everything is as it was';
  assert public.current_event_year() = pg_temp.this_year(), '[rollback-settings-year] still this year';
  assert (pg_temp.profile(pg_temp.fx('m'))).rsvp = 'attending', '[rollback-settings-rsvp] m''s RSVP is kept';
end
$check$;

-- -----------------------------------------------------------------------------
-- [reset] The admin starts next year. The function returns the new
-- event_settings row: the title and description trimmed, as the panel sends
-- them anyway.
-- What it must leave alone is remembered first, to compare afterwards.
-- -----------------------------------------------------------------------------
do $check$
declare
  answer jsonb;
begin
  perform pg_temp.remember_text('accounts_before', pg_temp.accounts_fingerprint());
  perform pg_temp.remember_text('users_before', (select count(*) from public.users)::text);
  perform pg_temp.remember_text('claims_before', (select count(*) from public.country_claims)::text);
  perform pg_temp.remember_text('invitations_before',
    (select string_agg(i::text, ',' order by i.id) from public.invitations i));
  perform pg_temp.remember_text('this_year_row_before',
    (select s::text from public.event_settings s where s.year = pg_temp.this_year()));

  answer := pg_temp.scalar_as(pg_temp.fx('admin_auth'), format(
    'select row_to_json(s) from public.start_new_year(new_year => %s, event_date => %L, theme_title => %L, theme_desc => %L) s',
    pg_temp.next_year(), make_date(pg_temp.next_year(), 2, 13), '  T028 Next Theme  ', E'\n  T028 Next blurb.\nLine two.  \n'))::jsonb;

  assert (answer ->> 'year')::integer = pg_temp.next_year(), format('[reset-row-year] got %s', answer);
  assert answer ->> 'event_date' = make_date(pg_temp.next_year(), 2, 13)::text, format('[reset-row-date] got %s', answer);
  assert answer ->> 'theme_title' = 'T028 Next Theme', format('[reset-row-title] trimmed, got %s', answer);
  assert answer ->> 'theme_desc' = E'T028 Next blurb.\nLine two.',
    format('[reset-row-desc] trimmed, inner line break kept, got %s', answer);
  assert answer ? 'id' and answer ? 'updated_at', format('[reset-row-columns] the whole row, got %s', answer);

  assert exists (
    select 1 from public.event_settings s
    where s.year = pg_temp.next_year() and s.theme_title = 'T028 Next Theme' and s.event_date = make_date(pg_temp.next_year(), 2, 13)
  ), '[reset-saved] next year''s row is in event_settings';
end
$check$;

-- -----------------------------------------------------------------------------
-- [archive] current_event_year() is next year now, for everyone. This year's
-- board, meeples, claims and activity feed are empty to members and the admin
-- alike, while every old row is still in the database.
-- -----------------------------------------------------------------------------
do $check$
begin
  assert public.current_event_year() = pg_temp.next_year(), '[archive-year] current_event_year() is next year';
  assert pg_temp.scalar_as(pg_temp.fx('m_auth'), 'select public.current_event_year()')::integer = pg_temp.next_year(),
    '[archive-year-member] a member gets next year too';
  -- The landing page (signed out) shows next year's date.
  assert pg_temp.scalar_as(null, 'select year || '' '' || event_date from public.get_public_event_info()')
         = pg_temp.next_year() || ' ' || make_date(pg_temp.next_year(), 2, 13),
    '[archive-landing] the landing page gets next year and its date';

  perform pg_temp.expect_rows('archive-board-member', pg_temp.fx('m_auth'), 'select id from public.messages', 0);
  perform pg_temp.expect_rows('archive-board-admin', pg_temp.fx('admin_auth'), 'select id from public.messages', 0);
  perform pg_temp.expect_rows('archive-likes', pg_temp.fx('m_auth'), 'select id from public.message_likes', 0);
  perform pg_temp.expect_rows('archive-claims', pg_temp.fx('m_auth'), 'select id from public.country_claims', 0);
  perform pg_temp.expect_rows('archive-feed-member', pg_temp.fx('m_auth'), 'select id from public.activity_feed', 0);
  perform pg_temp.expect_rows('archive-feed-admin', pg_temp.fx('admin_auth'), 'select id from public.activity_feed', 0);

  -- Still in the database (the table owner sees past RLS).
  assert (select count(*) from public.messages
          where id in (pg_temp.fx('msg_m'), pg_temp.fx('msg_admin')) and event_year = pg_temp.this_year()) = 2,
    '[archive-messages-kept] both of this year''s messages are still there, in this year';
  assert (select count(*) from public.message_likes
          where message_id in (pg_temp.fx('msg_m'), pg_temp.fx('msg_admin'))) = 2,
    '[archive-likes-kept] their meeples are still there';
  assert (select count(*) from public.country_claims where event_year = pg_temp.this_year()) = 4,
    '[archive-claims-kept] this year''s claims are still there';
  assert (select string_agg(i::text, ',' order by i.id) from public.invitations i) = pg_temp.recall('invitations_before'),
    '[archive-invitations-kept] every invitation is still there, exactly as it was';
  assert (select s::text from public.event_settings s where s.year = pg_temp.this_year()) = pg_temp.recall('this_year_row_before'),
    '[archive-settings-kept] this year''s settings row is untouched';
end
$check$;

-- -----------------------------------------------------------------------------
-- [profiles] Every profile, removed people and the admin included, has no
-- country, no flag and RSVP "no response". Nothing else about anyone
-- changed: the same people, roles, active status, sign-in links, invitations
-- and registration.
-- -----------------------------------------------------------------------------
do $check$
begin
  assert not exists (
    select 1 from public.users u
    where u.country is not null or u.flag_url is not null or u.rsvp <> 'no_response'
  ), '[profiles-reset] every profile has no country, no flag and RSVP no_response';
  assert (select count(*) from public.users)::text = pg_temp.recall('users_before'),
    '[profiles-count] the same number of profiles';
  assert pg_temp.accounts_fingerprint() = pg_temp.recall('accounts_before'),
    '[profiles-accounts] names, addresses, roles, active status, sign-in links, invitations and registration are unchanged';
  assert (pg_temp.profile(pg_temp.fx('admin'))).role = 'admin' and (pg_temp.profile(pg_temp.fx('admin'))).is_active,
    '[profiles-admin] the admin is still an active admin';
  assert not (pg_temp.profile(pg_temp.fx('former_admin'))).is_active,
    '[profiles-removed] a removed person stays removed';
  -- Signing in still finds each person's own profile: no new invitation needed.
  assert pg_temp.claim_outcome(pg_temp.fx('m_auth')) = 'existing', '[profiles-sign-in] m signs in as before';
  assert pg_temp.claim_outcome(pg_temp.fx('former_admin_auth')) = 'deactivated', '[profiles-sign-in-removed] still removed';
end
$check$;

-- -----------------------------------------------------------------------------
-- [no-claims] Clearing countries logs no claims (the trigger logs only a
-- change *to* a country). [files] Flag files stay in storage: the reset
-- clears flag_url only.
-- -----------------------------------------------------------------------------
do $check$
begin
  assert (select count(*) from public.country_claims)::text = pg_temp.recall('claims_before'),
    '[no-claims] the reset logged no claims';
  assert not exists (select 1 from public.country_claims where event_year = pg_temp.next_year()),
    '[no-claims-next-year] next year has no claims yet';
  assert exists (select 1 from storage.objects where id = pg_temp.fx('m_flag_file')),
    '[files] m''s flag file is still in storage';
end
$check$;

-- -----------------------------------------------------------------------------
-- [tokens] Last year's pending invitations stop working: claim_membership
-- accepts only this year's (005_membership.sql). The link with a use left and
-- the unused email invitation both say "not invited", and neither is used.
-- New invitations for next year work, including a new email invitation to
-- the same address (create_email_invitations ignores last year's, ADR-042).
-- -----------------------------------------------------------------------------
do $check$
declare
  outcome text;
  users_before constant bigint := (select count(*) from public.users);
  new_link_token text;
  answer text;
begin
  perform pg_temp.remember('second_link_auth', pg_temp.new_auth_user('t028-second@example.test'));
  outcome := pg_temp.claim_outcome(pg_temp.fx('second_link_auth'), (pg_temp.invitation(pg_temp.fx('inv_link'))).token);
  assert outcome = 'not_invited', format('[tokens-link] last year''s link: expected not_invited, got %s', outcome);

  perform pg_temp.remember('invited_auth', pg_temp.new_auth_user('t028-invited@example.test'));
  outcome := pg_temp.claim_outcome(pg_temp.fx('invited_auth'));
  assert outcome = 'not_invited', format('[tokens-email] last year''s email invitation: expected not_invited, got %s', outcome);

  assert (select count(*) from public.users) = users_before, '[tokens-no-profile] nobody got in';
  assert (pg_temp.invitation(pg_temp.fx('inv_link'))).use_count = 1
     and (pg_temp.invitation(pg_temp.fx('inv_email'))).use_count = 0,
    '[tokens-unused] neither invitation was used';

  -- A link made now is next year's, and works.
  new_link_token := pg_temp.scalar_as(pg_temp.fx('admin_auth'),
    $$insert into public.invitations (type) values ('link') returning token$$);
  assert (select event_year from public.invitations where token = new_link_token) = pg_temp.next_year(),
    '[tokens-new-link-year] a new link belongs to next year';
  outcome := pg_temp.claim_outcome(pg_temp.fx('second_link_auth'), new_link_token);
  assert outcome = 'created', format('[tokens-new-link] next year''s link: expected created, got %s', outcome);

  -- Inviting the same address again for next year works, and lets them in.
  answer := pg_temp.scalar_as(pg_temp.fx('admin_auth'),
    $$select outcome from public.create_email_invitations(array['t028-invited@example.test'])$$);
  assert answer = 'created', format('[tokens-reinvite] expected a new invitation, got %s', answer);
  outcome := pg_temp.claim_outcome(pg_temp.fx('invited_auth'));
  assert outcome = 'created', format('[tokens-reinvited-joins] expected created, got %s', outcome);
end
$check$;

-- -----------------------------------------------------------------------------
-- [next-year] The new year works: a member posts, and claims a country, and
-- both land in next year, on the board and in the feed.
-- -----------------------------------------------------------------------------
do $check$
begin
  perform pg_temp.expect_rows('next-year-post', pg_temp.fx('m_auth'),
    format($$insert into public.messages (user_id, text) values (%L, 'T028 first post of next year') returning id$$,
           pg_temp.fx('m')), 1);
  perform pg_temp.expect_rows('next-year-claim', pg_temp.fx('m_auth'),
    format($$update public.users set country = 'T028 New Ruritania' where id = %L returning id$$, pg_temp.fx('m')), 1);
  assert (select count(*) from public.messages where event_year = pg_temp.next_year()) = 1,
    '[next-year-post-year] the post is next year''s';
  assert (select count(*) from public.country_claims where event_year = pg_temp.next_year()) = 1,
    '[next-year-claim-year] the claim is next year''s';
  perform pg_temp.expect_rows('next-year-board', pg_temp.fx('m_auth'), 'select id from public.messages', 1);
  perform pg_temp.expect_rows('next-year-feed', pg_temp.fx('m_auth'), 'select id from public.activity_feed', 2);
end
$check$;

-- -----------------------------------------------------------------------------
-- [again] Pressing Start again for the same year (a second tab, a lost
-- answer) is refused: that year is the current one now. Nothing changes.
-- -----------------------------------------------------------------------------
do $check$
declare
  before constant text := pg_temp.fingerprint();
begin
  perform pg_temp.expect_error_as('again', pg_temp.fx('admin_auth'), pg_temp.start_sql(), '22023');
  assert pg_temp.fingerprint() = before, '[again-unchanged] the second press changed nothing';
end
$check$;

-- -----------------------------------------------------------------------------
-- [definition] It must run as its owner (it writes columns no API role may,
-- and every profile), so it's SECURITY DEFINER with an empty search_path
-- (every name schema-qualified, nothing a caller can shadow). Its argument
-- names are the keys the panel sends; the description may be left out.
-- -----------------------------------------------------------------------------
do $check$
declare
  fn constant regprocedure := 'public.start_new_year(integer, date, text, text)'::regprocedure;
begin
  assert (select prosecdef from pg_proc where oid = fn), '[definition-definer] SECURITY DEFINER';
  assert (select proconfig from pg_proc where oid = fn) @> array['search_path=""'],
    format('[definition-search-path] expected an empty search_path, got %s', (select proconfig from pg_proc where oid = fn));
  assert pg_get_function_arguments(fn) = 'new_year integer, event_date date, theme_title text, theme_desc text DEFAULT ''''::text',
    format('[definition-arguments] got %s', pg_get_function_arguments(fn));
  assert pg_get_function_result(fn) = 'event_settings',
    format('[definition-result] returns the new event_settings row, got %s', pg_get_function_result(fn));
end
$check$;

-- -----------------------------------------------------------------------------
-- [grants] Signed-in callers only (it checks for the admin itself); anon and
-- PUBLIC can't execute it at all.
-- -----------------------------------------------------------------------------
do $check$
declare
  fn constant text := 'public.start_new_year(integer, date, text, text)';
begin
  assert not has_function_privilege('anon', fn, 'execute'), '[grants] anon can execute it';
  assert has_function_privilege('authenticated', fn, 'execute'), '[grants] authenticated can''t execute it';
  assert not exists (
    select 1 from information_schema.routine_privileges
    where grantee = 'PUBLIC' and specific_schema = 'public' and routine_name = 'start_new_year'
  ), '[grants] PUBLIC can execute it';
end
$check$;

rollback;
