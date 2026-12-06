-- =============================================================================
-- tests/db/test_024_admin_users.sql: ISSUE-024 tests for the admin's user
-- management: listing everyone, editing anyone's profile, registering
-- someone on their behalf (admin_create_user), and removing and bringing
-- back a user (admin_deactivate_user, admin_reactivate_user) (ADR-040).
--
-- HOW TO RUN (dev project only, never prod):
--   First apply db/migrations/007_admin_users.sql.
--   Supabase dashboard → SQL Editor → New query → paste this whole file → Run.
--     PASS: "Success. No rows returned".
--     FAIL: an error whose message starts with the [label] of the failed check.
--   Or locally, against a throwaway Postgres: tests/db/run_local.sh
--
-- SAFE TO RE-RUN: everything happens in one transaction that is rolled back at
-- the end. Test rows use t024-…@example.test addresses. The setup adds an
-- event year past the newest one, so "this year" holds only this file's rows.
--
-- Callers are simulated as in test_003_rls.sql and test_026_moderation.sql:
-- each check runs one statement as `anon` or as a signed-in `authenticated`
-- user, the way PostgREST would.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- Test helpers. They live in pg_temp, so they vanish with the rollback.
-- (The same helpers as test_026_moderation.sql, with t024 names, plus
-- scalar_as for reading one value back as a caller.)
-- -----------------------------------------------------------------------------

-- Named fixture ids, kept in transaction-local settings (t024.<name>), not in a
-- table: the Supabase SQL Editor flags any CREATE TABLE without RLS, even a
-- temporary one. The settings vanish with the final rollback.
create function pg_temp.remember(p_name text, p_id uuid)
returns uuid
language sql
as $$
  select set_config('t024.' || p_name, p_id::text, true)::uuid
$$;

create function pg_temp.fx(p_name text)
returns uuid
language plpgsql
stable
as $$
declare
  stored constant text := current_setting('t024.' || p_name, true);
begin
  -- Never set → null. Set and then rolled back → ''.
  if stored is null or stored = '' then
    raise exception 'test bug: no fixture named %', p_name;
  end if;
  return stored::uuid;
end;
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

-- -----------------------------------------------------------------------------
-- Fixtures, created as the table owner (RLS doesn't apply):
--   * a new, current event year
--   * the admin; member m; a deactivated admin; a stranger signed in with no
--     profile
--   * removal targets, each with the invitation they joined with:
--       target_email   an accepted email invitation (inv_email); has a
--                      message, and a meeple on member m's message
--       target_link    a link for 3 with 2 uses taken (inv_link)
--       target_full    a link for 1, used up and so accepted (inv_full)
--       target_revoked a link the admin has since revoked (inv_revoked)
--       target_seeded  no invitation (seeded, or here before invitations)
-- -----------------------------------------------------------------------------
do $$
declare
  current_year integer;
  new_id uuid;
begin
  select coalesce(max(year), extract(year from current_date)::integer) + 1 into current_year
  from public.event_settings;
  insert into public.event_settings (year, event_date, theme_title)
  values (current_year, make_date(current_year, 2, 15), 'T024 Theme');

  insert into public.users (name, email, role, auth_user_id)
  values ('T024 Admin', 't024-admin@example.test', 'admin',
          pg_temp.remember('admin_auth', pg_temp.new_auth_user('t024-admin@example.test')))
  returning id into new_id;
  perform pg_temp.remember('admin', new_id);

  insert into public.users (name, email, auth_user_id)
  values ('T024 M', 't024-m@example.test', pg_temp.remember('m_auth', pg_temp.new_auth_user('t024-m@example.test')))
  returning id into new_id;
  perform pg_temp.remember('m', new_id);

  insert into public.users (name, email, role, auth_user_id, is_active, deactivated_at)
  values ('T024 Former Admin', 't024-former-admin@example.test', 'admin',
          pg_temp.remember('former_admin_auth', pg_temp.new_auth_user('t024-former-admin@example.test')), false, now())
  returning id into new_id;
  perform pg_temp.remember('former_admin', new_id);

  perform pg_temp.remember('stranger_auth', pg_temp.new_auth_user('t024-stranger@example.test'));

  -- target_email: joined with an email invitation, which is now accepted.
  insert into public.invitations (type, email, max_uses, use_count, status, accepted_at)
  values ('email', 't024-target-email@example.test', 1, 1, 'accepted', now())
  returning id into new_id;
  perform pg_temp.remember('inv_email', new_id);
  insert into public.users (name, email, auth_user_id, invitation_id)
  values ('T024 Target Email', 't024-target-email@example.test',
          pg_temp.remember('target_email_auth', pg_temp.new_auth_user('t024-target-email@example.test')),
          pg_temp.fx('inv_email'))
  returning id into new_id;
  perform pg_temp.remember('target_email', new_id);

  insert into public.messages (user_id, text) values (pg_temp.fx('target_email'), 'T024 by the target')
  returning id into new_id;
  perform pg_temp.remember('msg_target', new_id);
  insert into public.messages (user_id, text) values (pg_temp.fx('m'), 'T024 by m')
  returning id into new_id;
  perform pg_temp.remember('msg_m', new_id);
  insert into public.message_likes (message_id, user_id) values (pg_temp.fx('msg_m'), pg_temp.fx('target_email'));

  -- target_link: one of two people who used a link for three.
  insert into public.invitations (type, max_uses, use_count, status, accepted_at)
  values ('link', 3, 2, 'pending', now())
  returning id into new_id;
  perform pg_temp.remember('inv_link', new_id);
  insert into public.users (name, email, invitation_id)
  values ('T024 Target Link', 't024-target-link@example.test', pg_temp.fx('inv_link'))
  returning id into new_id;
  perform pg_temp.remember('target_link', new_id);

  -- target_full: used up a link for one.
  insert into public.invitations (type, max_uses, use_count, status, accepted_at)
  values ('link', 1, 1, 'accepted', now())
  returning id into new_id;
  perform pg_temp.remember('inv_full', new_id);
  insert into public.users (name, email, invitation_id)
  values ('T024 Target Full', 't024-target-full@example.test', pg_temp.fx('inv_full'))
  returning id into new_id;
  perform pg_temp.remember('target_full', new_id);

  -- target_revoked: joined with a link the admin has since revoked.
  insert into public.invitations (type, max_uses, use_count, status, revoked_at)
  values ('link', 5, 1, 'revoked', now() - interval '1 day')
  returning id into new_id;
  perform pg_temp.remember('inv_revoked', new_id);
  insert into public.users (name, email, invitation_id)
  values ('T024 Target Revoked', 't024-target-revoked@example.test', pg_temp.fx('inv_revoked'))
  returning id into new_id;
  perform pg_temp.remember('target_revoked', new_id);

  insert into public.users (name, email)
  values ('T024 Target Seeded', 't024-target-seeded@example.test')
  returning id into new_id;
  perform pg_temp.remember('target_seeded', new_id);
end
$$;

-- -----------------------------------------------------------------------------
-- [list] admin_list_users() gives the admin everyone, emails and removed
-- people included. Nobody else may call it (test_003 checks the same; this
-- pins down what the Users panel reads).
-- -----------------------------------------------------------------------------
do $check$
begin
  perform pg_temp.expect_rows('list-admin-email', pg_temp.fx('admin_auth'),
    format($$select email, is_active, registered_at, auth_user_id from public.admin_list_users()
             where id = %L and email = 't024-m@example.test'$$, pg_temp.fx('m')), 1);
  perform pg_temp.expect_rows('list-admin-removed', pg_temp.fx('admin_auth'),
    $$select id from public.admin_list_users() where email = 't024-former-admin@example.test' and not is_active$$, 1);
  -- The panel filters and picks columns through PostgREST, which becomes this.
  perform pg_temp.expect_rows('list-admin-filter', pg_temp.fx('admin_auth'),
    format($$select id, name, email from public.admin_list_users() where id = %L$$, pg_temp.fx('target_email')), 1);

  perform pg_temp.expect_error_as('list-member', pg_temp.fx('m_auth'), $$select id from public.admin_list_users()$$);
  perform pg_temp.expect_error_as('list-former-admin', pg_temp.fx('former_admin_auth'), $$select id from public.admin_list_users()$$);
  perform pg_temp.expect_error_as('list-stranger', pg_temp.fx('stranger_auth'), $$select id from public.admin_list_users()$$);
  perform pg_temp.expect_error_as('list-anon', null, $$select id from public.admin_list_users()$$);
end
$check$;

-- -----------------------------------------------------------------------------
-- [edit] The admin edits anyone's name, country, flag and RSVP with a plain
-- UPDATE (the Users panel's Save, and flags.js for the flag). A new country
-- still logs a claim. Role, email, activation and the account columns can't
-- be changed that way, not even by the admin, and not on their own row:
-- "an admin cannot demote themselves".
-- -----------------------------------------------------------------------------
do $check$
declare
  edited public.users;
begin
  perform pg_temp.expect_rows('edit-other', pg_temp.fx('admin_auth'),
    format($$update public.users
             set name = 'T024 M Renamed', rsvp = 'attending', country = 'T024 Grand Fenwick',
                 flag_url = 'https://example.test/flags/t024.png'
             where id = %L returning id$$, pg_temp.fx('m')), 1);
  edited := pg_temp.profile(pg_temp.fx('m'));
  assert edited.name = 'T024 M Renamed' and edited.rsvp = 'attending'
     and edited.country = 'T024 Grand Fenwick' and edited.flag_url = 'https://example.test/flags/t024.png',
    format('[edit-other-saved] got %s', row_to_json(edited));
  assert (select count(*) from public.country_claims
          where user_id = pg_temp.fx('m') and country = 'T024 Grand Fenwick') = 1,
    '[edit-claim] an admin country change logs one claim';

  -- RSVP back to "no response" is the database's to allow; the panel never offers it (ADR-032, ADR-040).
  perform pg_temp.expect_rows('edit-rsvp-only', pg_temp.fx('admin_auth'),
    format($$update public.users set rsvp = 'not_attending' where id = %L returning id$$, pg_temp.fx('m')), 1);
  assert (pg_temp.profile(pg_temp.fx('m'))).country = 'T024 Grand Fenwick',
    '[edit-rsvp-only] changing the RSVP leaves the country';

  -- Removed people can still be edited (the panel lets the admin tidy them up).
  perform pg_temp.expect_rows('edit-removed', pg_temp.fx('admin_auth'),
    format($$update public.users set country = 'T024 Elsewhere' where id = %L returning id$$, pg_temp.fx('former_admin')), 1);

  perform pg_temp.expect_error_as('edit-own-role', pg_temp.fx('admin_auth'),
    format($$update public.users set role = 'user' where id = %L$$, pg_temp.fx('admin')));
  perform pg_temp.expect_error_as('edit-other-role', pg_temp.fx('admin_auth'),
    format($$update public.users set role = 'admin' where id = %L$$, pg_temp.fx('m')));
  perform pg_temp.expect_error_as('edit-email', pg_temp.fx('admin_auth'),
    format($$update public.users set email = 't024-new@example.test' where id = %L$$, pg_temp.fx('m')));
  perform pg_temp.expect_error_as('edit-own-active', pg_temp.fx('admin_auth'),
    format($$update public.users set is_active = false, deactivated_at = now() where id = %L$$, pg_temp.fx('admin')));
  perform pg_temp.expect_error_as('edit-registered', pg_temp.fx('admin_auth'),
    format($$update public.users set registered_at = null where id = %L$$, pg_temp.fx('m')));
  perform pg_temp.expect_error_as('edit-link', pg_temp.fx('admin_auth'),
    format($$update public.users set auth_user_id = null where id = %L$$, pg_temp.fx('m')));
  assert (pg_temp.profile(pg_temp.fx('admin'))).role = 'admin' and (pg_temp.profile(pg_temp.fx('admin'))).is_active,
    '[edit-admin-unchanged] the admin is still an active admin';

  -- A member edits only themselves (002_rls.sql): nobody else's row matches.
  perform pg_temp.expect_rows('edit-member-other', pg_temp.fx('m_auth'),
    format($$update public.users set rsvp = 'attending' where id = %L returning id$$, pg_temp.fx('target_seeded')), 0);
end
$check$;

-- -----------------------------------------------------------------------------
-- [create] admin_create_user(name, email, country, rsvp): a profile with no
-- login, counted as registered. It links when that person signs in with the
-- address (claim_membership's step 2).
-- -----------------------------------------------------------------------------
do $check$
declare
  created public.users;
  outcome text;
  returned_id uuid;
begin
  perform pg_temp.expect_rows('create', pg_temp.fx('admin_auth'),
    $$select public.admin_create_user('  T024 Offline  ', ' T024-Offline@Example.test ', ' T024 Ruritania ', 'attending')$$, 1);
  select * into created from public.users where lower(email) = 't024-offline@example.test';
  assert found, '[create] the profile exists';
  assert created.name = 'T024 Offline' and created.email = 'T024-Offline@Example.test'
     and created.country = 'T024 Ruritania' and created.rsvp = 'attending',
    format('[create-values] trimmed values, got %s', row_to_json(created));
  assert created.auth_user_id is null and created.invitation_id is null,
    '[create-no-login] no login and no invitation';
  assert created.role = 'user' and created.is_active and created.deactivated_at is null,
    '[create-active-guest] an active guest';
  assert created.registered_at is not null,
    '[create-registered] counted as registered: the admin filled in the details (ADR-031)';
  assert (select count(*) from public.country_claims where user_id = created.id and country = 'T024 Ruritania') = 1,
    '[create-claim] a country given at creation logs a claim, as any new country does';
  perform pg_temp.remember('offline', created.id);

  -- The function returns the new id, which the panel opens. (Read into a
  -- variable first: one statement can't see a row its own function call inserts.)
  returned_id := pg_temp.scalar_as(pg_temp.fx('admin_auth'),
    $$select public.admin_create_user('T024 Returned', 't024-returned@example.test')$$)::uuid;
  assert returned_id = (select id from public.users where email = 't024-returned@example.test'),
    '[create-returns-id] returns the new profile''s id';

  -- Only name and email are required. A blank country is none, and the RSVP is "no response".
  perform pg_temp.expect_rows('create-minimal', pg_temp.fx('admin_auth'),
    $$select public.admin_create_user('T024 Minimal', 't024-minimal@example.test', '   ', null)$$, 1);
  select * into created from public.users where email = 't024-minimal@example.test';
  assert created.country is null and created.rsvp = 'no_response',
    format('[create-minimal-values] got %s', row_to_json(created));
  assert not exists (select 1 from public.country_claims where user_id = created.id),
    '[create-minimal-claim] no country, no claim';
  perform pg_temp.expect_rows('create-default-args', pg_temp.fx('admin_auth'),
    $$select public.admin_create_user('T024 Two Args', 't024-two-args@example.test')$$, 1);
  assert (select rsvp from public.users where email = 't024-two-args@example.test') = 'no_response',
    '[create-default-args] the RSVP defaults to no response';

  -- Refused: an address someone already has, ignoring case, removed people included.
  perform pg_temp.expect_error_as('create-duplicate', pg_temp.fx('admin_auth'),
    $$select public.admin_create_user('T024 Copy', 'T024-M@EXAMPLE.TEST')$$, '23505');
  perform pg_temp.expect_error_as('create-duplicate-removed', pg_temp.fx('admin_auth'),
    $$select public.admin_create_user('T024 Copy', 't024-former-admin@example.test')$$, '23505');
  perform pg_temp.expect_error_as('create-bad-rsvp', pg_temp.fx('admin_auth'),
    $$select public.admin_create_user('T024 Maybe', 't024-maybe@example.test', null, 'maybe')$$, '22023');
  perform pg_temp.expect_error_as('create-blank-name', pg_temp.fx('admin_auth'),
    $$select public.admin_create_user('   ', 't024-blank@example.test')$$, '23514');
  perform pg_temp.expect_error_as('create-bad-email', pg_temp.fx('admin_auth'),
    $$select public.admin_create_user('T024 Bad Email', 'not an email')$$, '23514');
  perform pg_temp.expect_error_as('create-long-country', pg_temp.fx('admin_auth'),
    format($$select public.admin_create_user('T024 Long', 't024-long@example.test', %L)$$, repeat('x', 101)), '23514');

  -- Only an active admin may call it.
  perform pg_temp.expect_error_as('create-member', pg_temp.fx('m_auth'),
    $$select public.admin_create_user('T024 Sneaky', 't024-sneaky@example.test')$$);
  perform pg_temp.expect_error_as('create-former-admin', pg_temp.fx('former_admin_auth'),
    $$select public.admin_create_user('T024 Sneaky', 't024-sneaky@example.test')$$);
  perform pg_temp.expect_error_as('create-stranger', pg_temp.fx('stranger_auth'),
    $$select public.admin_create_user('T024 Sneaky', 't024-sneaky@example.test')$$);
  perform pg_temp.expect_error_as('create-anon', null,
    $$select public.admin_create_user('T024 Sneaky', 't024-sneaky@example.test')$$);
  assert not exists (select 1 from public.users where email = 't024-sneaky@example.test'),
    '[create-refused] no refused call left a profile';

  -- The person later signs in with that address (any case): the profile links,
  -- and they go straight to the dashboard, with no registration form.
  perform pg_temp.remember('offline_auth', pg_temp.new_auth_user('t024-offline@example.test'));
  outcome := pg_temp.scalar_as(pg_temp.fx('offline_auth'),
    $$select outcome || ':' || registered from public.claim_membership()$$);
  assert outcome = 'linked:true', format('[create-links] expected linked:true, got %s', outcome);
  assert (pg_temp.profile(pg_temp.fx('offline'))).auth_user_id = pg_temp.fx('offline_auth'),
    '[create-links-saved] the profile is linked to that sign-in';
end
$check$;

-- -----------------------------------------------------------------------------
-- [remove] admin_deactivate_user(id): the user loses access at once, their
-- messages and meeples stay, and their invitation is freed (ADR-010, ADR-040):
-- an email invitation is revoked; a link gets the use back.
-- -----------------------------------------------------------------------------
do $check$
declare
  removed public.users;
  invitation public.invitations;
  first_removed_at timestamptz;
  outcome text;
begin
  -- Who may not: everyone but an active admin, and the admin on themselves.
  perform pg_temp.expect_error_as('remove-member', pg_temp.fx('m_auth'),
    format($$select public.admin_deactivate_user(%L)$$, pg_temp.fx('target_email')));
  perform pg_temp.expect_error_as('remove-former-admin', pg_temp.fx('former_admin_auth'),
    format($$select public.admin_deactivate_user(%L)$$, pg_temp.fx('target_email')));
  perform pg_temp.expect_error_as('remove-stranger', pg_temp.fx('stranger_auth'),
    format($$select public.admin_deactivate_user(%L)$$, pg_temp.fx('target_email')));
  perform pg_temp.expect_error_as('remove-anon', null,
    format($$select public.admin_deactivate_user(%L)$$, pg_temp.fx('target_email')));
  perform pg_temp.expect_error_as('remove-self', pg_temp.fx('admin_auth'),
    format($$select public.admin_deactivate_user(%L)$$, pg_temp.fx('admin')));
  assert (pg_temp.profile(pg_temp.fx('admin'))).is_active, '[remove-self] the admin is still active';
  assert (pg_temp.profile(pg_temp.fx('target_email'))).is_active, '[remove-refused] the target is still active';
  perform pg_temp.expect_error_as('remove-unknown', pg_temp.fx('admin_auth'),
    $$select public.admin_deactivate_user(gen_random_uuid())$$, 'P0002');

  -- Before: the target is a member.
  assert pg_temp.scalar_as(pg_temp.fx('target_email_auth'), $$select public.is_member()$$)::boolean,
    '[remove-before] the target starts as a member';

  -- The admin removes them. The function returns the profile as it is now.
  perform pg_temp.expect_rows('remove', pg_temp.fx('admin_auth'),
    format($$select id from public.admin_deactivate_user(%L) where not is_active and deactivated_at is not null$$,
           pg_temp.fx('target_email')), 1);
  removed := pg_temp.profile(pg_temp.fx('target_email'));
  assert not removed.is_active and removed.deactivated_at is not null,
    format('[remove-saved] got %s', row_to_json(removed));
  assert removed.auth_user_id = pg_temp.fx('target_email_auth'),
    '[remove-keeps-link] still linked, so signing in says "deactivated" rather than "not invited"';

  -- Their email invitation is revoked.
  invitation := pg_temp.invitation(pg_temp.fx('inv_email'));
  assert invitation.status = 'revoked' and invitation.revoked_at is not null,
    format('[remove-email-invitation] expected revoked, got %s', row_to_json(invitation));

  -- They lose access at once.
  assert not pg_temp.scalar_as(pg_temp.fx('target_email_auth'), $$select public.is_member()$$)::boolean,
    '[remove-not-member] no longer a member';
  perform pg_temp.expect_rows('remove-reads-nothing', pg_temp.fx('target_email_auth'),
    $$select id from public.messages$$, 0);
  perform pg_temp.expect_rows('remove-reads-no-profiles', pg_temp.fx('target_email_auth'),
    $$select id from public.users$$, 0);
  perform pg_temp.expect_error_as('remove-cannot-post', pg_temp.fx('target_email_auth'),
    format($$insert into public.messages (user_id, text) values (%L, 'T024 after removal')$$, pg_temp.fx('target_email')));
  outcome := pg_temp.scalar_as(pg_temp.fx('target_email_auth'), $$select outcome from public.claim_membership()$$);
  assert outcome = 'deactivated', format('[remove-claim] expected deactivated, got %s', outcome);

  -- Their messages and meeples stay; members see the message, by a "Former member".
  assert exists (select 1 from public.messages where id = pg_temp.fx('msg_target')),
    '[remove-message-stays] their message is still there';
  assert exists (select 1 from public.message_likes where message_id = pg_temp.fx('msg_m') and user_id = pg_temp.fx('target_email')),
    '[remove-meeple-stays] their meeple is still there';
  perform pg_temp.expect_rows('remove-message-visible', pg_temp.fx('m_auth'),
    format($$select id from public.messages where id = %L$$, pg_temp.fx('msg_target')), 1);
  perform pg_temp.expect_rows('remove-profile-hidden', pg_temp.fx('m_auth'),
    format($$select id from public.users where id = %L$$, pg_temp.fx('target_email')), 0);

  -- Removing again changes nothing: the first time stands.
  first_removed_at := removed.deactivated_at;
  perform pg_temp.expect_rows('remove-again', pg_temp.fx('admin_auth'),
    format($$select id from public.admin_deactivate_user(%L)$$, pg_temp.fx('target_email')), 1);
  assert (pg_temp.profile(pg_temp.fx('target_email'))).deactivated_at = first_removed_at,
    '[remove-again] the original removal time is kept';

  -- A link for three with two uses taken: the use comes back, and it stays open.
  perform pg_temp.expect_rows('remove-link', pg_temp.fx('admin_auth'),
    format($$select id from public.admin_deactivate_user(%L)$$, pg_temp.fx('target_link')), 1);
  invitation := pg_temp.invitation(pg_temp.fx('inv_link'));
  assert invitation.use_count = 1 and invitation.status = 'pending',
    format('[remove-link-invitation] expected 1 use and pending, got %s', row_to_json(invitation));
  -- Removing again doesn't give back a second use.
  perform pg_temp.expect_rows('remove-link-again', pg_temp.fx('admin_auth'),
    format($$select id from public.admin_deactivate_user(%L)$$, pg_temp.fx('target_link')), 1);
  assert (pg_temp.invitation(pg_temp.fx('inv_link'))).use_count = 1,
    '[remove-link-again] a second removal gives nothing more back';

  -- A used-up link for one: it opens again, for one more person.
  perform pg_temp.expect_rows('remove-full', pg_temp.fx('admin_auth'),
    format($$select id from public.admin_deactivate_user(%L)$$, pg_temp.fx('target_full')), 1);
  invitation := pg_temp.invitation(pg_temp.fx('inv_full'));
  assert invitation.use_count = 0 and invitation.status = 'pending',
    format('[remove-full-invitation] expected 0 uses and pending, got %s', row_to_json(invitation));

  -- A link the admin revoked stays revoked, uses and all.
  perform pg_temp.expect_rows('remove-revoked', pg_temp.fx('admin_auth'),
    format($$select id from public.admin_deactivate_user(%L)$$, pg_temp.fx('target_revoked')), 1);
  invitation := pg_temp.invitation(pg_temp.fx('inv_revoked'));
  assert invitation.status = 'revoked' and invitation.use_count = 1 and invitation.revoked_at < now() - interval '1 hour',
    format('[remove-revoked-invitation] expected it untouched, got %s', row_to_json(invitation));

  -- No invitation at all: removal still works.
  perform pg_temp.expect_rows('remove-seeded', pg_temp.fx('admin_auth'),
    format($$select id from public.admin_deactivate_user(%L)$$, pg_temp.fx('target_seeded')), 1);
  assert not (pg_temp.profile(pg_temp.fx('target_seeded'))).is_active, '[remove-seeded] removed';

  -- Removed people can't be invited back by address: a new profile is refused (23505),
  -- and signing in finds the removed profile (012's decision). Bringing them back is the way.
  perform pg_temp.expect_error_as('remove-no-recreate', pg_temp.fx('admin_auth'),
    $$select public.admin_create_user('T024 Again', 't024-target-email@example.test')$$, '23505');
end
$check$;

-- -----------------------------------------------------------------------------
-- [reactivate] admin_reactivate_user(id): undoes a removal. The invitation
-- isn't touched: its freed place may already be someone else's.
-- -----------------------------------------------------------------------------
do $check$
declare
  outcome text;
begin
  perform pg_temp.expect_error_as('reactivate-member', pg_temp.fx('m_auth'),
    format($$select public.admin_reactivate_user(%L)$$, pg_temp.fx('target_email')));
  perform pg_temp.expect_error_as('reactivate-former-admin', pg_temp.fx('former_admin_auth'),
    format($$select public.admin_reactivate_user(%L)$$, pg_temp.fx('target_email')));
  perform pg_temp.expect_error_as('reactivate-stranger', pg_temp.fx('stranger_auth'),
    format($$select public.admin_reactivate_user(%L)$$, pg_temp.fx('target_email')));
  perform pg_temp.expect_error_as('reactivate-anon', null,
    format($$select public.admin_reactivate_user(%L)$$, pg_temp.fx('target_email')));
  perform pg_temp.expect_error_as('reactivate-unknown', pg_temp.fx('admin_auth'),
    $$select public.admin_reactivate_user(gen_random_uuid())$$, 'P0002');
  -- A removed admin can't bring themselves back: they're not an admin while removed.
  perform pg_temp.expect_error_as('reactivate-self-removed', pg_temp.fx('former_admin_auth'),
    format($$select public.admin_reactivate_user(%L)$$, pg_temp.fx('former_admin')));
  assert not (pg_temp.profile(pg_temp.fx('target_email'))).is_active, '[reactivate-refused] still removed';

  perform pg_temp.expect_rows('reactivate', pg_temp.fx('admin_auth'),
    format($$select id from public.admin_reactivate_user(%L) where is_active and deactivated_at is null$$,
           pg_temp.fx('target_email')), 1);
  assert (pg_temp.profile(pg_temp.fx('target_email'))).is_active
     and (pg_temp.profile(pg_temp.fx('target_email'))).deactivated_at is null,
    '[reactivate-saved] active again';
  assert (pg_temp.invitation(pg_temp.fx('inv_email'))).status = 'revoked',
    '[reactivate-invitation] the revoked invitation stays revoked';

  -- Back in: a member again, reads the board, and signing in finds their profile.
  assert pg_temp.scalar_as(pg_temp.fx('target_email_auth'), $$select public.is_member()$$)::boolean,
    '[reactivate-member-again] a member again';
  perform pg_temp.expect_rows('reactivate-reads', pg_temp.fx('target_email_auth'),
    format($$select id from public.messages where id = %L$$, pg_temp.fx('msg_target')), 1);
  outcome := pg_temp.scalar_as(pg_temp.fx('target_email_auth'), $$select outcome from public.claim_membership()$$);
  assert outcome = 'existing', format('[reactivate-claim] expected existing, got %s', outcome);

  -- The link's use isn't taken back.
  perform pg_temp.expect_rows('reactivate-link', pg_temp.fx('admin_auth'),
    format($$select id from public.admin_reactivate_user(%L)$$, pg_temp.fx('target_link')), 1);
  assert (pg_temp.invitation(pg_temp.fx('inv_link'))).use_count = 1,
    '[reactivate-link] the use given back stays given back';

  -- Bringing back someone who's active changes nothing.
  perform pg_temp.expect_rows('reactivate-active', pg_temp.fx('admin_auth'),
    format($$select id from public.admin_reactivate_user(%L) where is_active$$, pg_temp.fx('m')), 1);
end
$check$;

-- -----------------------------------------------------------------------------
-- [grants] The three functions are for signed-in callers only (each checks
-- for the admin itself); anon and PUBLIC can't execute them at all.
-- -----------------------------------------------------------------------------
do $check$
declare
  fn text;
begin
  foreach fn in array array[
    'public.admin_create_user(text, text, text, text)',
    'public.admin_deactivate_user(uuid)',
    'public.admin_reactivate_user(uuid)'
  ] loop
    assert not has_function_privilege('anon', fn, 'execute'), format('[grants] anon can execute %s', fn);
    assert has_function_privilege('authenticated', fn, 'execute'), format('[grants] authenticated can''t execute %s', fn);
    assert not exists (
      select 1 from information_schema.routine_privileges
      where grantee = 'PUBLIC' and specific_schema = 'public'
        and routine_name = split_part(split_part(fn, '.', 2), '(', 1)
    ), format('[grants] PUBLIC can execute %s', fn);
  end loop;
end
$check$;

rollback;
