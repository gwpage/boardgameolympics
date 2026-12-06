-- =============================================================================
-- tests/db/test_025_event_settings.sql: ISSUE-025 tests for what the admin's
-- Theme panel (public/js/admin-theme.js, ADR-038) does to event_settings.
--
-- HOW TO RUN (dev project only, never prod):
--   Needs db/migrations/001_schema.sql and 002_rls.sql (no new migration).
--   Supabase dashboard → SQL Editor → New query → paste this whole file → Run.
--     PASS: "Success. No rows returned".
--     FAIL: an error whose message starts with the [label] of the failed check.
--   Or locally, against a throwaway Postgres: tests/db/run_local.sh
--
-- SAFE TO RE-RUN: everything happens in one transaction that is rolled back at
-- the end. Test rows use t025-…@example.test addresses. The setup adds an
-- event year past the newest one, so "this year" is this file's own row and
-- the seeded 2025 row is never touched.
--
-- Callers are simulated as in test_003_rls.sql: each check runs one statement
-- as `anon` or as a signed-in `authenticated` user, the way PostgREST would.
--
-- WHAT THE PANEL SENDS (ADR-038)
--   Load:    select current_event_year(), then that year's row.
--   Save:    update event_settings set <changed columns> where year = <year>
--            returning <columns>. No row back means it failed.
--   Create:  only when that year has no row yet: insert (year, event_date,
--            theme_title, theme_desc) returning <columns>.
--   It never uses PostgREST's upsert: that would also set `year`, which the
--   admin may not update ([upsert-refused] shows the refusal).
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- Test helpers. They live in pg_temp, so they vanish with the rollback.
-- -----------------------------------------------------------------------------

-- Named fixture ids, so each do-block can find the rows the setup created.
-- They're kept in transaction-local custom settings (t025.<name>), not in a
-- table. The Supabase SQL Editor flags any CREATE TABLE without RLS, even a
-- temporary one, and the fix it suggests breaks the script. The settings
-- vanish with the final rollback.
create function pg_temp.remember(p_name text, p_id uuid)
returns uuid
language sql
as $$
  select set_config('t025.' || p_name, p_id::text, true)::uuid
$$;

create function pg_temp.fx(p_name text)
returns uuid
language plpgsql
stable
as $$
declare
  stored constant text := current_setting('t025.' || p_name, true);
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
  values (gen_random_uuid(), 't025-auth-' || p_tag || '@example.test')
  returning id
$$;

-- Runs one statement as PostgREST would for this caller: as `anon` when
-- p_auth_user_id is null (signed out), otherwise as `authenticated` with JWT
-- claims whose `sub` is that auth user. Returns the number of rows the
-- statement returned (SELECT, or RETURNING) or affected. The role is switched
-- back before returning. If the statement raises, the caller's exception block
-- rolls back its subtransaction, and that undoes the role switch too, because
-- SET LOCAL is transactional.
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

-- The panel's save, as PostgREST runs it: an UPDATE of the given columns of
-- one year's row, asking for the row back (Prefer: return=representation).
-- p_set is the SET list, e.g. format('theme_title = %L', 'X').
create function pg_temp.panel_update(p_year integer, p_set text)
returns text
language sql
immutable
as $$
  select format('update public.event_settings set %s where year = %s '
                'returning id, year, event_date, theme_title, theme_desc, updated_at', p_set, p_year)
$$;

-- The panel's create, for a year with no row yet, also asking for the row back.
create function pg_temp.panel_insert(p_year integer, p_date date, p_title text, p_desc text)
returns text
language sql
immutable
as $$
  select format('insert into public.event_settings (year, event_date, theme_title, theme_desc) '
                'values (%s, %L, %L, %L) '
                'returning id, year, event_date, theme_title, theme_desc, updated_at',
                p_year, p_date, p_title, p_desc)
$$;

-- The current row for this file's year, read as the table owner.
create function pg_temp.settings(p_year integer)
returns public.event_settings
language sql
stable
as $$
  select s.* from public.event_settings s where s.year = p_year
$$;

-- -----------------------------------------------------------------------------
-- Fixtures, created as the table owner (RLS doesn't apply):
--   * an event_settings row one year past the newest, which makes it the
--     current event year. Its updated_at is set far in the past, because
--     now() is the same all through one transaction: a bump to now() is only
--     visible against an older value.
--   * profiles: an admin, a member, and a deactivated admin.
-- -----------------------------------------------------------------------------
do $$
declare
  this_year integer;
  new_id uuid;
begin
  select coalesce(max(year), extract(year from current_date)::integer) + 1 into this_year
  from public.event_settings;
  insert into public.event_settings (year, event_date, theme_title, theme_desc, updated_at)
  values (this_year, make_date(this_year, 2, 15), 'T025 Theme', 'T025 description', '2000-01-01T00:00:00Z');

  insert into public.users (name, email, role, auth_user_id)
  values ('T025 Admin', 't025-admin@example.test', 'admin', pg_temp.remember('admin_auth', pg_temp.new_auth_user('admin')))
  returning id into new_id;
  perform pg_temp.remember('admin', new_id);

  insert into public.users (name, email, auth_user_id)
  values ('T025 Member', 't025-member@example.test', pg_temp.remember('member_auth', pg_temp.new_auth_user('member')))
  returning id into new_id;
  perform pg_temp.remember('member', new_id);

  insert into public.users (name, email, role, auth_user_id, is_active, deactivated_at)
  values ('T025 Former Admin', 't025-former-admin@example.test', 'admin',
          pg_temp.remember('former_admin_auth', pg_temp.new_auth_user('former-admin')), false, now())
  returning id into new_id;
  perform pg_temp.remember('former_admin', new_id);
end
$$;

-- -----------------------------------------------------------------------------
-- [load] The admin reads the year from current_event_year() and then that
-- year's row, with the columns the panel lists.
-- -----------------------------------------------------------------------------
do $$
declare
  admin_auth constant uuid := pg_temp.fx('admin_auth');
  this_year constant integer := public.current_event_year();
begin
  assert has_function_privilege('authenticated', 'public.current_event_year()', 'execute'),
    '[load] signed-in callers may call current_event_year()';
  assert pg_temp.value_as(admin_auth, 'select public.current_event_year()') = this_year::text,
    '[load] current_event_year() is this file''s year';
  perform pg_temp.expect_rows('load: the admin reads this year''s row', admin_auth,
    format('select id, year, event_date, theme_title, theme_desc, updated_at from public.event_settings where year = %s',
           this_year), 1);
  assert pg_temp.value_as(admin_auth,
    format('select theme_title from public.event_settings where year = %s', this_year)) = 'T025 Theme',
    '[load] with its title';
end
$$;

-- -----------------------------------------------------------------------------
-- [save] The admin's save changes the date, title and description, gives the
-- row back, and bumps updated_at.
-- -----------------------------------------------------------------------------
do $$
declare
  admin_auth constant uuid := pg_temp.fx('admin_auth');
  this_year constant integer := public.current_event_year();
  saved public.event_settings;
begin
  perform pg_temp.expect_rows('save: the admin''s save gives one row back', admin_auth,
    pg_temp.panel_update(this_year, format('event_date = %L, theme_title = %L, theme_desc = %L',
                                           make_date(this_year, 3, 7), 'T025 Space Race', E'Rockets.\nAstronauts.')), 1);
  saved := pg_temp.settings(this_year);
  assert saved.event_date = make_date(this_year, 3, 7), '[save] the date is saved';
  assert saved.theme_title = 'T025 Space Race', '[save] the title is saved';
  assert saved.theme_desc = E'Rockets.\nAstronauts.', '[save] the description is saved, line breaks and all';
  assert saved.updated_at = now(),
    format('[save] updated_at is bumped to the time of the save, got %s', saved.updated_at);

  -- Only what changed is sent; the rest stays as it was.
  perform pg_temp.expect_rows('save: a save of the title alone gives one row back', admin_auth,
    pg_temp.panel_update(this_year, format('theme_title = %L', 'T025 Medieval Mayhem')), 1);
  saved := pg_temp.settings(this_year);
  assert saved.theme_title = 'T025 Medieval Mayhem' and saved.event_date = make_date(this_year, 3, 7)
     and saved.theme_desc = E'Rockets.\nAstronauts.',
    '[save] saving the title leaves the date and description alone';

  perform pg_temp.expect_rows('save: the description can be cleared', admin_auth,
    pg_temp.panel_update(this_year, format('theme_desc = %L', '')), 1);
  assert (pg_temp.settings(this_year)).theme_desc = '', '[save] an empty description is saved';
  perform pg_temp.expect_rows('save: and set again', admin_auth,
    pg_temp.panel_update(this_year, format('theme_desc = %L', E'Rockets.\nAstronauts.')), 1);
end
$$;

-- -----------------------------------------------------------------------------
-- [sidebar] What the admin saved is what members' sidebars read (the newest
-- row) and what signed-out visitors get from get_public_event_info().
-- -----------------------------------------------------------------------------
do $$
declare
  member_auth constant uuid := pg_temp.fx('member_auth');
  this_year constant integer := public.current_event_year();
begin
  assert pg_temp.value_as(member_auth,
    'select theme_title from public.event_settings order by year desc limit 1') = 'T025 Medieval Mayhem',
    '[sidebar] a member''s sidebar reads the saved title';
  assert pg_temp.value_as(member_auth,
    'select event_date from public.event_settings order by year desc limit 1') = make_date(this_year, 3, 7)::text,
    '[sidebar] and the saved date';
  assert pg_temp.value_as(member_auth,
    'select theme_desc from public.event_settings order by year desc limit 1') = E'Rockets.\nAstronauts.',
    '[sidebar] and the saved description';
  assert pg_temp.value_as(null, 'select event_date from public.get_public_event_info()') = make_date(this_year, 3, 7)::text,
    '[sidebar] the landing page gets the saved date';
end
$$;

-- -----------------------------------------------------------------------------
-- [member-denied] A member's save, create or upsert changes nothing, and so
-- does anyone else's who isn't an active admin.
-- -----------------------------------------------------------------------------
do $$
declare
  member_auth constant uuid := pg_temp.fx('member_auth');
  former_admin_auth constant uuid := pg_temp.fx('former_admin_auth');
  this_year constant integer := public.current_event_year();
  before public.event_settings := pg_temp.settings(this_year);
  caller record;
begin
  for caller in
    select * from (values ('member', member_auth), ('deactivated admin', former_admin_auth)) v(label, auth_id)
  loop
    -- Row Level Security hides the row from the UPDATE: no error, no row back.
    -- That's why the panel treats "no row back" as a failure.
    perform pg_temp.expect_rows(format('member-denied: %s''s save gives no row back', caller.label), caller.auth_id,
      pg_temp.panel_update(this_year, format('theme_title = %L', 'T025 Hacked')), 0);
    -- The UPDATE policy on its own, with no WHERE to lean on the SELECT policy (README § Database tests).
    perform pg_temp.expect_rows(format('member-denied: %s''s update of every row', caller.label), caller.auth_id,
      $q$update public.event_settings set theme_title = 'T025 Hacked'$q$, 0);
    perform pg_temp.expect_error_as(format('member-denied: %s cannot create a year''s row', caller.label), caller.auth_id,
      pg_temp.panel_insert(this_year + 1, make_date(this_year + 1, 2, 15), 'T025 Hacked', ''));
    perform pg_temp.expect_error_as(format('member-denied: %s cannot upsert', caller.label), caller.auth_id,
      format('insert into public.event_settings (year, event_date, theme_title, theme_desc) values (%s, %L, %L, %L) '
             'on conflict (year) do update set event_date = excluded.event_date, theme_title = excluded.theme_title, '
             'theme_desc = excluded.theme_desc', this_year, make_date(this_year, 1, 1), 'T025 Hacked', ''));
  end loop;

  perform pg_temp.expect_error_as('member-denied: anon cannot save', null,
    pg_temp.panel_update(this_year, format('theme_title = %L', 'T025 Hacked')));
  perform pg_temp.expect_error_as('member-denied: anon cannot create', null,
    pg_temp.panel_insert(this_year + 1, make_date(this_year + 1, 2, 15), 'T025 Hacked', ''));

  assert pg_temp.settings(this_year) = before, '[member-denied] this year''s row is unchanged';
  assert not exists (select 1 from public.event_settings s where s.year = this_year + 1),
    '[member-denied] no row was created for next year';
end
$$;

-- -----------------------------------------------------------------------------
-- [limits] The database refuses what the panel's form refuses: a title that's
-- blank or over 100 characters, a description over 1,000. Characters are code
-- points (char_length), so 100 emoji fit. The panel's constants are
-- MAX_THEME_TITLE_LENGTH and MAX_THEME_DESC_LENGTH; test_025_admin_theme.js
-- reads these same checks from 001_schema.sql.
-- -----------------------------------------------------------------------------
do $$
declare
  admin_auth constant uuid := pg_temp.fx('admin_auth');
  this_year constant integer := public.current_event_year();
  before public.event_settings := pg_temp.settings(this_year);
begin
  perform pg_temp.expect_error_as('limits: a 101-character title is refused', admin_auth,
    pg_temp.panel_update(this_year, format('theme_title = %L', repeat('t', 101))), '23514');
  perform pg_temp.expect_error_as('limits: a 101-emoji title is refused', admin_auth,
    pg_temp.panel_update(this_year, format('theme_title = %L', repeat('🎲', 101))), '23514');
  perform pg_temp.expect_error_as('limits: a blank title is refused', admin_auth,
    pg_temp.panel_update(this_year, format('theme_title = %L', '   ')), '23514');
  perform pg_temp.expect_error_as('limits: a title of only line breaks and tabs is refused', admin_auth,
    pg_temp.panel_update(this_year, format('theme_title = %L', E'\n\t')), '23514');
  perform pg_temp.expect_error_as('limits: a 1001-character description is refused', admin_auth,
    pg_temp.panel_update(this_year, format('theme_desc = %L', repeat('d', 1001))), '23514');
  perform pg_temp.expect_error_as('limits: a missing date is refused', admin_auth,
    pg_temp.panel_update(this_year, 'event_date = null'), '23502');
  perform pg_temp.expect_error_as('limits: an over-long title is refused when creating a year too', admin_auth,
    pg_temp.panel_insert(this_year + 1, make_date(this_year + 1, 2, 15), repeat('t', 101), ''), '23514');
  assert pg_temp.settings(this_year) = before, '[limits] nothing refused was saved';

  perform pg_temp.expect_rows('limits: a 100-character title fits', admin_auth,
    pg_temp.panel_update(this_year, format('theme_title = %L', repeat('t', 100))), 1);
  perform pg_temp.expect_rows('limits: a 100-emoji title fits', admin_auth,
    pg_temp.panel_update(this_year, format('theme_title = %L', repeat('🎲', 100))), 1);
  perform pg_temp.expect_rows('limits: a 1000-emoji description fits', admin_auth,
    pg_temp.panel_update(this_year, format('theme_desc = %L', repeat('🎲', 1000))), 1);
  assert char_length((pg_temp.settings(this_year)).theme_desc) = 1000, '[limits] all 1,000 were kept';
end
$$;

-- -----------------------------------------------------------------------------
-- [year-fixed] The admin can't move a row to another year, forge updated_at,
-- or delete a year's settings.
-- -----------------------------------------------------------------------------
do $$
declare
  admin_auth constant uuid := pg_temp.fx('admin_auth');
  this_year constant integer := public.current_event_year();
begin
  perform pg_temp.expect_error_as('year-fixed: the admin cannot change a row''s year', admin_auth,
    pg_temp.panel_update(this_year, format('year = %s', this_year + 10)));
  perform pg_temp.expect_error_as('year-fixed: the admin cannot set updated_at', admin_auth,
    pg_temp.panel_update(this_year, format('updated_at = %L', '2001-01-01T00:00:00Z')));
  perform pg_temp.expect_error_as('year-fixed: the admin cannot delete a year''s settings', admin_auth,
    format('delete from public.event_settings where year = %s', this_year));
  assert exists (select 1 from public.event_settings s where s.year = this_year),
    '[year-fixed] this year''s row is still there';
end
$$;

-- -----------------------------------------------------------------------------
-- [upsert-refused] Why the panel doesn't use PostgREST's upsert (ADR-038):
-- PostgREST turns it into INSERT … ON CONFLICT (year) DO UPDATE SET every
-- column sent, year included, and the admin may not update year. A plain
-- insert for a year that already has a row hits the unique key, which the
-- panel reports as "saved from somewhere else, reload".
-- -----------------------------------------------------------------------------
do $$
declare
  admin_auth constant uuid := pg_temp.fx('admin_auth');
  this_year constant integer := public.current_event_year();
begin
  perform pg_temp.expect_error_as('upsert-refused: PostgREST''s upsert form is refused, even for the admin', admin_auth,
    format('insert into public.event_settings (year, event_date, theme_title, theme_desc) values (%s, %L, %L, %L) '
           'on conflict (year) do update set year = excluded.year, event_date = excluded.event_date, '
           'theme_title = excluded.theme_title, theme_desc = excluded.theme_desc',
           this_year, make_date(this_year, 4, 1), 'T025 Upsert', ''));
  perform pg_temp.expect_error_as('upsert-refused: creating a year that already has a row hits the unique key', admin_auth,
    pg_temp.panel_insert(this_year, make_date(this_year, 4, 1), 'T025 Twice', ''), '23505');
end
$$;

-- -----------------------------------------------------------------------------
-- [create] On a fresh install, with no settings at all, current_event_year()
-- falls back to the calendar year, and the admin's create makes that year's
-- row, which members then read. Every row is removed inside a savepoint that
-- is rolled back straight away.
-- -----------------------------------------------------------------------------
savepoint no_settings_yet;
do $$
declare
  admin_auth constant uuid := pg_temp.fx('admin_auth');
  member_auth constant uuid := pg_temp.fx('member_auth');
  calendar_year constant integer := extract(year from current_date)::integer;
  created public.event_settings;
begin
  delete from public.event_settings;

  assert pg_temp.value_as(admin_auth, 'select public.current_event_year()') = calendar_year::text,
    '[create] with no settings, the year is the calendar year';
  perform pg_temp.expect_rows('create: the admin creates this year''s row and gets it back', admin_auth,
    pg_temp.panel_insert(calendar_year, make_date(calendar_year, 2, 14), 'T025 First Theme', ''), 1);
  created := pg_temp.settings(calendar_year);
  assert created.event_date = make_date(calendar_year, 2, 14) and created.theme_title = 'T025 First Theme'
     and created.theme_desc = '',
    '[create] the row has what the admin sent';
  assert public.current_event_year() = calendar_year, '[create] the year stays the same';
  assert pg_temp.value_as(member_auth,
    'select theme_title from public.event_settings order by year desc limit 1') = 'T025 First Theme',
    '[create] members'' sidebars read it';
  perform pg_temp.expect_rows('create: the next save updates it', admin_auth,
    pg_temp.panel_update(calendar_year, format('theme_desc = %L', 'T025 now with a description')), 1);
end
$$;
rollback to savepoint no_settings_yet;

rollback;
