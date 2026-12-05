-- =============================================================================
-- tests/db/test_012_claim_membership.sql: ISSUE-012 tests for claim_membership,
-- complete_registration and users.registered_at
-- (db/migrations/005_membership.sql, ADR-031).
--
-- HOW TO RUN (dev project only, never prod):
--   Apply db/migrations/005_membership.sql first.
--   Supabase dashboard → SQL Editor → New query → paste this whole file → Run.
--     PASS: "Success. No rows returned".
--     FAIL: an error whose message starts with the [label] of the failed check.
--   Or locally, against a throwaway Postgres: tests/db/run_local.sh
--
-- SAFE TO RE-RUN: everything happens in one transaction that is rolled back at
-- the end. Test rows use t012-…@example.test addresses. The setup adds an
-- event year past the newest one, so "this year" holds only this file's
-- invitations, and "last year" is the year that was current before.
--
-- Callers are simulated as in test_003_rls.sql: each check runs one statement
-- as `anon` or as a signed-in `authenticated` user, the way PostgREST would.
--
-- WHAT claim_membership PROMISES (ADR-031)
--   Called after every sign-in. It returns one row:
--   (outcome, id, name, role, registered). It tries, in order:
--     1. the profile already linked to this sign-in             → existing
--     2. an unlinked, active profile with the same address      → linked
--     3. a pending email invitation to that address, this year  → created
--     4. a pending link invitation with the given token, this year → created
--     otherwise                                                 → not_invited
--   A deactivated profile, linked or matched by address, gives deactivated.
--   Steps 2–4 trust the address, so they need it to be confirmed.
--   id, name and role are null unless the caller is now a member.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- Test helpers. They live in pg_temp, so they vanish with the rollback.
-- -----------------------------------------------------------------------------

-- Named fixture ids, so each do-block can find the rows the setup created.
-- They're kept in transaction-local custom settings (t012.<name>), not in a
-- table. The Supabase SQL Editor flags any CREATE TABLE without RLS, even a
-- temporary one, and the fix it suggests breaks the script. The settings
-- vanish with the final rollback.
create function pg_temp.remember(p_name text, p_id uuid)
returns uuid
language sql
as $$
  select set_config('t012.' || p_name, p_id::text, true)::uuid
$$;

create function pg_temp.fx(p_name text)
returns uuid
language plpgsql
stable
as $$
declare
  stored constant text := current_setting('t012.' || p_name, true);
begin
  -- Never set → null. Set and then rolled back → ''.
  if stored is null or stored = '' then
    raise exception 'test bug: no fixture named %', p_name;
  end if;
  return stored::uuid;
end;
$$;

-- Creates a Supabase Auth user and returns its id. The address is confirmed
-- unless p_confirmed is false, as it is for every real magic-link or OAuth
-- sign-in while "Confirm email" is on (SETUP_SUPABASE.md Step 4).
-- p_metadata is what the provider sent, e.g. {"full_name": "…"}.
create function pg_temp.new_auth_user(p_email text, p_metadata jsonb default null, p_confirmed boolean default true)
returns uuid
language sql
as $$
  insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  values (gen_random_uuid(), p_email, case when p_confirmed then now() end, p_metadata)
  returning id
$$;

-- An invitation's token, by fixture name.
create function pg_temp.token(p_name text)
returns text
language sql
stable
as $$
  select i.token from public.invitations i where i.id = pg_temp.fx(p_name)
$$;

-- Runs one statement as PostgREST would for this caller: as `anon` when
-- p_auth_user_id is null (signed out), otherwise as `authenticated` with JWT
-- claims whose `sub` is that auth user. Returns the number of rows the
-- statement returned or affected. If it raises, the caller's exception block
-- undoes the role switch along with everything else (SET LOCAL is
-- transactional).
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

-- Calls claim_membership as this signed-in user, the way the app does after
-- every sign-in, and returns its one row. The argument is passed by name, as
-- PostgREST does with the app's { invite_token } body.
create function pg_temp.claim_as(p_auth_user_id uuid, p_token text default null)
returns table (outcome text, id uuid, name text, role text, registered boolean)
language plpgsql
as $$
declare
  original_role constant text := current_user;
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_auth_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
  return query select c.outcome, c.id, c.name, c.role, c.registered
               from public.claim_membership(invite_token => p_token) c;
  execute format('set local role %I', original_role);
  perform set_config('request.jwt.claims', '', true);
end;
$$;

-- The profile linked to an auth user, or null.
create function pg_temp.profile_of(p_auth_user_id uuid)
returns public.users
language sql
stable
as $$
  select u.* from public.users u where u.auth_user_id = p_auth_user_id
$$;

-- -----------------------------------------------------------------------------
-- Fixtures, created as the table owner (RLS doesn't apply):
--   * a new event_settings row one year past the newest, which makes it the
--     current event year; "last year" is the year before it
--   * invitations, each named for the check that uses it
--   * profiles made without a sign-in (seeded or admin-created), one of them
--     deactivated, and one profile already linked to someone else
--   * an admin, to check what admin_list_users() shows
-- Auth users are created inside each check, so each check reads on its own.
-- -----------------------------------------------------------------------------
do $$
declare
  this_year integer;
  last_year integer;
  new_id uuid;
begin
  select coalesce(max(year), extract(year from current_date)::integer) + 1 into this_year
  from public.event_settings;
  last_year := this_year - 1;
  insert into public.event_settings (year, event_date, theme_title)
  values (this_year, make_date(this_year, 2, 15), 'T012 Theme');

  insert into public.invitations (type) values ('link') returning id into new_id;
  perform pg_temp.remember('link_once', new_id);
  insert into public.invitations (type, max_uses) values ('link', 2) returning id into new_id;
  perform pg_temp.remember('link_twice', new_id);
  insert into public.invitations (type, max_uses) values ('link', 5) returning id into new_id;
  perform pg_temp.remember('link_spare', new_id);
  insert into public.invitations (type, status, revoked_at) values ('link', 'revoked', now()) returning id into new_id;
  perform pg_temp.remember('link_revoked', new_id);
  insert into public.invitations (type, event_year) values ('link', last_year) returning id into new_id;
  perform pg_temp.remember('link_last_year', new_id);
  insert into public.invitations (type) values ('link') returning id into new_id;
  perform pg_temp.remember('link_unconfirmed', new_id);

  insert into public.invitations (type, email) values ('email', 'T012-Mixed@Example.TEST') returning id into new_id;
  perform pg_temp.remember('email_mixed', new_id);
  insert into public.invitations (type, email) values ('email', 't012-invitee@example.test') returning id into new_id;
  perform pg_temp.remember('email_invitee', new_id);
  insert into public.invitations (type, email, event_year)
  values ('email', 't012-last-year@example.test', last_year) returning id into new_id;
  perform pg_temp.remember('email_last_year', new_id);
  insert into public.invitations (type, email) values ('email', 't012-former@example.test') returning id into new_id;
  perform pg_temp.remember('email_former', new_id);

  -- Profiles nobody has signed in to yet: seeded, or created by the admin.
  insert into public.users (name, email, rsvp) values ('T012 Seeded', 't012-seeded@example.test', 'attending')
  returning id into new_id;
  perform pg_temp.remember('seeded', new_id);
  insert into public.users (name, email) values ('T012 Seeded Two', 't012-seeded-two@example.test')
  returning id into new_id;
  perform pg_temp.remember('seeded_two', new_id);
  insert into public.users (name, email, is_active, deactivated_at)
  values ('T012 Former', 't012-former@example.test', false, now())
  returning id into new_id;
  perform pg_temp.remember('former', new_id);

  -- A profile already linked to its owner's account.
  insert into public.users (name, email, auth_user_id)
  values ('T012 Owner', 't012-taken@example.test',
          pg_temp.remember('owner_auth', pg_temp.new_auth_user('t012-owner@example.test')))
  returning id into new_id;
  perform pg_temp.remember('owner', new_id);

  insert into public.users (name, email, role, auth_user_id)
  values ('T012 Admin', 't012-admin@example.test', 'admin',
          pg_temp.remember('admin_auth', pg_temp.new_auth_user('t012-admin@example.test')));
end
$$;

-- -----------------------------------------------------------------------------
-- [schema] users.registered_at exists, and profiles made without the form
-- (seeded, admin-created) count as registered.
-- -----------------------------------------------------------------------------
do $$
begin
  assert exists (
    select 1 from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = 'users' and c.column_name = 'registered_at'
      and c.data_type = 'timestamp with time zone' and c.is_nullable = 'YES'
  ), '[schema] public.users.registered_at must exist as a nullable timestamptz';
  assert (select u.registered_at from public.users u where u.id = pg_temp.fx('seeded')) is not null,
    '[schema] a profile inserted without registered_at (seeded or admin-created) counts as registered';
end
$$;

-- -----------------------------------------------------------------------------
-- [security] Both RPCs are SECURITY DEFINER with an empty search_path, and
-- only signed-in users may call them. claim_membership returns exactly the
-- five columns the app reads, so it can't leak an email or an auth id.
-- -----------------------------------------------------------------------------
do $$
declare
  fn record;
  found_count integer := 0;
begin
  for fn in
    select p.proname, p.prosecdef, p.proconfig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('claim_membership', 'complete_registration')
  loop
    found_count := found_count + 1;
    assert fn.prosecdef, format('[security] public.%s must be SECURITY DEFINER', fn.proname);
    assert fn.proconfig is not null and fn.proconfig && array['search_path=""', 'search_path='],
      format('[security] public.%s must set an empty search_path, has %s', fn.proname, fn.proconfig);
  end loop;
  assert found_count = 2, format('[security] expected 2 RPCs, found %s', found_count);

  assert has_function_privilege('authenticated', 'public.claim_membership(text)', 'execute'),
    '[security] authenticated must be able to call claim_membership';
  assert not has_function_privilege('anon', 'public.claim_membership(text)', 'execute'),
    '[security] anon must not be able to call claim_membership';
  assert has_function_privilege('authenticated', 'public.complete_registration(text, text, text)', 'execute'),
    '[security] authenticated must be able to call complete_registration';
  assert not has_function_privilege('anon', 'public.complete_registration(text, text, text)', 'execute'),
    '[security] anon must not be able to call complete_registration';
  assert pg_get_function_result('public.claim_membership(text)'::regprocedure)
         = 'TABLE(outcome text, id uuid, name text, role text, registered boolean)',
    format('[security] claim_membership must return only (outcome, id, name, role, registered), returns %s',
           pg_get_function_result('public.claim_membership(text)'::regprocedure));

  perform pg_temp.expect_error_as('security: anon cannot claim', null,
    'select * from public.claim_membership(invite_token => null)');
  perform pg_temp.expect_error_as('security: anon cannot register', null,
    $q$select public.complete_registration(name => 'X', rsvp => 'attending', country => null)$q$);
end
$$;

-- A signed-in role with no `sub` claim (a malformed token) is refused, not
-- treated as "not invited".
do $$
begin
  begin
    perform set_config('request.jwt.claims', json_build_object('role', 'authenticated')::text, true);
    set local role authenticated;
    perform * from public.claim_membership(invite_token => null);
    raise exception '[security] expected 42501 for a caller with no auth id, but the call succeeded';
  exception when insufficient_privilege then
    null;  -- Expected. The exception block also undid the role switch.
  end;
end
$$;

-- -----------------------------------------------------------------------------
-- [link] A valid link token creates a profile and accepts the invitation.
-- -----------------------------------------------------------------------------
do $$
declare
  guest_auth constant uuid := pg_temp.remember('link_guest_auth',
    pg_temp.new_auth_user('t012-link@example.test', '{"full_name": "T012 Link Guest"}'));
  result record;
  profile public.users;
  invitation public.invitations;
begin
  select * into result from pg_temp.claim_as(guest_auth, pg_temp.token('link_once'));
  profile := pg_temp.profile_of(guest_auth);
  select * into invitation from public.invitations i where i.id = pg_temp.fx('link_once');

  assert result.outcome = 'created', format('[link] expected created, got %s', result.outcome);
  assert profile.id is not null, '[link] a profile is linked to the new sign-in';
  assert result.id = profile.id and result.name = 'T012 Link Guest' and result.role = 'user',
    format('[link] returns the new profile''s id, name and role, got %s', row_to_json(result));
  assert result.registered = false, '[link] a new profile still needs the registration form';
  assert profile.email = 't012-link@example.test', '[link] the profile takes the sign-in address';
  assert profile.name = 'T012 Link Guest', '[link] the name comes from the provider (full_name)';
  assert profile.rsvp = 'no_response' and profile.country is null and profile.is_active,
    '[link] a new profile starts with no RSVP and no country';
  assert profile.registered_at is null, '[link] registered_at stays empty until the form is sent';
  assert profile.invitation_id = pg_temp.fx('link_once'), '[link] the profile records its invitation';
  assert invitation.use_count = 1 and invitation.status = 'accepted' and invitation.accepted_at is not null,
    format('[link] a one-use link is used up: use_count %s, status %s', invitation.use_count, invitation.status);
  assert pg_temp.value_as(guest_auth, 'select public.is_member()') = 'true',
    '[link] the new profile makes the caller a member, so RLS lets them in';
end
$$;

-- -----------------------------------------------------------------------------
-- [one-time] A one-use token that's been used is refused, and nothing is created.
-- -----------------------------------------------------------------------------
do $$
declare
  second_auth constant uuid := pg_temp.new_auth_user('t012-second@example.test', '{"full_name": "T012 Second"}');
  users_before bigint := (select count(*) from public.users);
  result record;
begin
  select * into result from pg_temp.claim_as(second_auth, pg_temp.token('link_once'));
  assert result.outcome = 'not_invited', format('[one-time] expected not_invited, got %s', result.outcome);
  assert result.id is null and result.name is null and result.role is null,
    '[one-time] a refusal returns no profile details';
  assert (select count(*) from public.users) = users_before, '[one-time] no profile is created';
  assert (select i.use_count from public.invitations i where i.id = pg_temp.fx('link_once')) = 1,
    '[one-time] the use count is unchanged';
end
$$;

-- -----------------------------------------------------------------------------
-- [multi-use] A link with max_uses 2 takes two people, then stops. The name
-- falls back to the provider's `name` when there's no full_name.
-- -----------------------------------------------------------------------------
do $$
declare
  first_auth constant uuid := pg_temp.new_auth_user('t012-multi1@example.test', '{"name": "T012 Multi One"}');
  second_auth constant uuid := pg_temp.new_auth_user('t012-multi2@example.test', '{"name": "T012 Multi Two"}');
  third_auth constant uuid := pg_temp.new_auth_user('t012-multi3@example.test');
  result record;
  invitation public.invitations;
begin
  select * into result from pg_temp.claim_as(first_auth, pg_temp.token('link_twice'));
  assert result.outcome = 'created' and result.name = 'T012 Multi One',
    format('[multi-use] first person: expected created as T012 Multi One, got %s', row_to_json(result));
  select * into invitation from public.invitations i where i.id = pg_temp.fx('link_twice');
  assert invitation.use_count = 1 and invitation.status = 'pending' and invitation.accepted_at is not null,
    format('[multi-use] after one use: use_count %s, status %s (expected 1, pending, accepted_at set)',
           invitation.use_count, invitation.status);

  select * into result from pg_temp.claim_as(second_auth, pg_temp.token('link_twice'));
  assert result.outcome = 'created', format('[multi-use] second person: expected created, got %s', result.outcome);
  select * into invitation from public.invitations i where i.id = pg_temp.fx('link_twice');
  assert invitation.use_count = 2 and invitation.status = 'accepted',
    format('[multi-use] after two uses: use_count %s, status %s', invitation.use_count, invitation.status);

  select * into result from pg_temp.claim_as(third_auth, pg_temp.token('link_twice'));
  assert result.outcome = 'not_invited', format('[multi-use] third person: expected not_invited, got %s', result.outcome);
  assert pg_temp.profile_of(third_auth) is null, '[multi-use] no profile for the third person';
end
$$;

-- -----------------------------------------------------------------------------
-- [revoked] [last-year] A revoked token, a token from last year, and an email
-- invitation from last year are all refused.
-- -----------------------------------------------------------------------------
do $$
declare
  revoked_auth constant uuid := pg_temp.new_auth_user('t012-revoked@example.test');
  old_link_auth constant uuid := pg_temp.new_auth_user('t012-old-link@example.test');
  old_email_auth constant uuid := pg_temp.new_auth_user('t012-last-year@example.test');
  users_before bigint := (select count(*) from public.users);
  outcome text;
begin
  select c.outcome into outcome from pg_temp.claim_as(revoked_auth, pg_temp.token('link_revoked')) c;
  assert outcome = 'not_invited', format('[revoked] expected not_invited, got %s', outcome);

  select c.outcome into outcome from pg_temp.claim_as(old_link_auth, pg_temp.token('link_last_year')) c;
  assert outcome = 'not_invited', format('[last-year] link token: expected not_invited, got %s', outcome);

  select c.outcome into outcome from pg_temp.claim_as(old_email_auth) c;
  assert outcome = 'not_invited', format('[last-year] email invitation: expected not_invited, got %s', outcome);

  assert (select count(*) from public.users) = users_before, '[revoked] [last-year] no profile is created';
  assert (select count(*) from public.invitations i
          where i.id in (pg_temp.fx('link_revoked'), pg_temp.fx('link_last_year'), pg_temp.fx('email_last_year'))
            and i.use_count = 0) = 3,
    '[revoked] [last-year] none of the three invitations is used';
end
$$;

-- -----------------------------------------------------------------------------
-- [email] An email invitation is matched ignoring case, with no token. With no
-- name from the provider (a magic link), the name is the address's local part.
-- -----------------------------------------------------------------------------
do $$
declare
  guest_auth constant uuid := pg_temp.remember('email_guest_auth', pg_temp.new_auth_user('t012-mixed@example.test'));
  result record;
  profile public.users;
  invitation public.invitations;
begin
  select * into result from pg_temp.claim_as(guest_auth) ;
  profile := pg_temp.profile_of(guest_auth);
  select * into invitation from public.invitations i where i.id = pg_temp.fx('email_mixed');

  assert result.outcome = 'created', format('[email] expected created, got %s', result.outcome);
  assert result.registered = false, '[email] a new profile still needs the registration form';
  assert profile.email = 't012-mixed@example.test', '[email] the profile takes the sign-in address';
  assert profile.name = 't012-mixed', format('[email] with no provider name, the local part: got %s', profile.name);
  assert profile.invitation_id = pg_temp.fx('email_mixed'), '[email] the profile records its invitation';
  assert invitation.use_count = 1 and invitation.status = 'accepted' and invitation.accepted_at is not null,
    format('[email] the invitation is accepted: use_count %s, status %s', invitation.use_count, invitation.status);
end
$$;

-- -----------------------------------------------------------------------------
-- [email-token] An email invitation is for its address only: its token, used
-- by someone signed in with another address, is refused.
-- -----------------------------------------------------------------------------
do $$
declare
  other_auth constant uuid := pg_temp.new_auth_user('t012-not-the-invitee@example.test');
  outcome text;
begin
  select c.outcome into outcome from pg_temp.claim_as(other_auth, pg_temp.token('email_invitee')) c;
  assert outcome = 'not_invited', format('[email-token] expected not_invited, got %s', outcome);
  assert pg_temp.profile_of(other_auth) is null, '[email-token] no profile is created';
  assert (select i.use_count from public.invitations i where i.id = pg_temp.fx('email_invitee')) = 0,
    '[email-token] the invitation is still unused, for its real invitee';
end
$$;

-- -----------------------------------------------------------------------------
-- [seeded] A profile made before its owner signed in is linked by address
-- (ignoring case), not duplicated. Seeded profiles count as registered. A
-- token the person happens to carry is left for someone else.
-- -----------------------------------------------------------------------------
do $$
declare
  seeded_auth constant uuid := pg_temp.remember('seeded_auth',
    pg_temp.new_auth_user('T012-Seeded@Example.test', '{"full_name": "Someone Else Entirely"}'));
  carrier_auth constant uuid := pg_temp.new_auth_user('t012-seeded-two@example.test');
  users_before bigint := (select count(*) from public.users);
  result record;
  profile public.users;
begin
  select * into result from pg_temp.claim_as(seeded_auth);
  profile := pg_temp.profile_of(seeded_auth);
  assert result.outcome = 'linked', format('[seeded] expected linked, got %s', result.outcome);
  assert result.id = pg_temp.fx('seeded') and profile.id = pg_temp.fx('seeded'),
    '[seeded] the existing profile is the one linked';
  assert result.registered = true, '[seeded] a seeded profile goes straight to the dashboard';
  assert profile.name = 'T012 Seeded' and profile.rsvp = 'attending' and profile.email = 't012-seeded@example.test',
    '[seeded] linking changes nothing else: name, RSVP and email stay as they were';
  assert profile.invitation_id is null, '[seeded] no invitation is recorded for a linked profile';

  select * into result from pg_temp.claim_as(carrier_auth, pg_temp.token('link_spare'));
  assert result.outcome = 'linked' and result.id = pg_temp.fx('seeded_two'),
    format('[seeded] with a token too: expected linked to the seeded profile, got %s', row_to_json(result));
  assert (select i.use_count from public.invitations i where i.id = pg_temp.fx('link_spare')) = 0,
    '[seeded] linking by address doesn''t use up the token';

  assert (select count(*) from public.users) = users_before, '[seeded] no profile is created';
end
$$;

-- -----------------------------------------------------------------------------
-- [idempotent] Claiming again returns the same profile and changes nothing.
-- -----------------------------------------------------------------------------
do $$
declare
  link_guest constant uuid := pg_temp.fx('link_guest_auth');
  seeded constant uuid := pg_temp.fx('seeded_auth');
  users_before bigint := (select count(*) from public.users);
  invitations_before text := (select string_agg(row_to_json(i)::text, ',' order by i.id) from public.invitations i);
  result record;
begin
  select * into result from pg_temp.claim_as(link_guest, pg_temp.token('link_spare'));
  assert result.outcome = 'existing' and result.id = (pg_temp.profile_of(link_guest)).id,
    format('[idempotent] a created profile, claimed again: expected existing, got %s', row_to_json(result));
  assert result.registered = false, '[idempotent] still unregistered until the form is sent';

  select * into result from pg_temp.claim_as(seeded);
  assert result.outcome = 'existing' and result.id = pg_temp.fx('seeded'),
    format('[idempotent] a linked profile, claimed again: expected existing, got %s', row_to_json(result));

  select * into result from pg_temp.claim_as(seeded);
  assert result.outcome = 'existing', '[idempotent] and again';

  assert (select count(*) from public.users) = users_before, '[idempotent] no profile is created';
  assert (select string_agg(row_to_json(i)::text, ',' order by i.id) from public.invitations i) = invitations_before,
    '[idempotent] no invitation changes, even with a valid token';
end
$$;

-- -----------------------------------------------------------------------------
-- [not-invited] No invitation and no profile: not_invited, and nothing is
-- created. Nor without a confirmed address, or with no address at all.
-- -----------------------------------------------------------------------------
do $$
declare
  stranger_auth constant uuid := pg_temp.new_auth_user('t012-stranger@example.test', '{"full_name": "T012 Stranger"}');
  unconfirmed_auth constant uuid := pg_temp.new_auth_user('t012-unconfirmed@example.test', null, false);
  unconfirmed_seeded_auth constant uuid := pg_temp.new_auth_user('t012-seeded-three@example.test', null, false);
  no_email_auth constant uuid := pg_temp.new_auth_user(null);
  users_before bigint := (select count(*) from public.users);
  invitations_before text := (select string_agg(row_to_json(i)::text, ',' order by i.id) from public.invitations i);
  result record;
begin
  insert into public.users (name, email) values ('T012 Seeded Three', 't012-seeded-three@example.test');
  users_before := users_before + 1;

  select * into result from pg_temp.claim_as(stranger_auth);
  assert result.outcome = 'not_invited' and result.id is null and result.registered is null,
    format('[not-invited] a stranger: expected not_invited with no details, got %s', row_to_json(result));

  select * into result from pg_temp.claim_as(unconfirmed_auth, pg_temp.token('link_unconfirmed'));
  assert result.outcome = 'not_invited',
    format('[not-invited] an unconfirmed address with a valid token: expected not_invited, got %s', result.outcome);

  select * into result from pg_temp.claim_as(unconfirmed_seeded_auth);
  assert result.outcome = 'not_invited',
    format('[not-invited] an unconfirmed address matching a profile: expected not_invited, got %s', result.outcome);
  assert (select u.auth_user_id from public.users u where u.email = 't012-seeded-three@example.test') is null,
    '[not-invited] an unconfirmed address never links a profile';

  select * into result from pg_temp.claim_as(no_email_auth);
  assert result.outcome = 'not_invited', format('[not-invited] no address: expected not_invited, got %s', result.outcome);

  assert (select count(*) from public.users) = users_before, '[not-invited] no profile is created';
  assert (select string_agg(row_to_json(i)::text, ',' order by i.id) from public.invitations i) = invitations_before,
    '[not-invited] no invitation changes';
end
$$;

-- -----------------------------------------------------------------------------
-- [deactivated] A deactivated profile is never linked, even when there's a
-- pending invitation to the same address, and a linked one stays out.
-- [taken] A profile linked to another account is never handed over.
-- -----------------------------------------------------------------------------
do $$
declare
  former_auth constant uuid := pg_temp.new_auth_user('t012-former@example.test');
  linked_former_auth constant uuid := pg_temp.new_auth_user('t012-linked-former@example.test');
  squatter_auth constant uuid := pg_temp.new_auth_user('T012-Taken@example.test');
  users_before bigint;
  result record;
begin
  insert into public.users (name, email, auth_user_id, is_active, deactivated_at)
  values ('T012 Linked Former', 't012-linked-former@example.test', linked_former_auth, false, now());
  users_before := (select count(*) from public.users);

  select * into result from pg_temp.claim_as(former_auth, pg_temp.token('link_spare'));
  assert result.outcome = 'deactivated' and result.id is null,
    format('[deactivated] unlinked: expected deactivated with no details, got %s', row_to_json(result));
  assert (select u.auth_user_id from public.users u where u.id = pg_temp.fx('former')) is null,
    '[deactivated] the deactivated profile stays unlinked';
  assert (select i.use_count from public.invitations i where i.id = pg_temp.fx('email_former')) = 0,
    '[deactivated] the pending email invitation to the same address is not used';
  assert (select i.use_count from public.invitations i where i.id = pg_temp.fx('link_spare')) = 0,
    '[deactivated] nor is the token';

  select * into result from pg_temp.claim_as(linked_former_auth);
  assert result.outcome = 'deactivated' and result.id is null,
    format('[deactivated] linked: expected deactivated with no details, got %s', row_to_json(result));

  select * into result from pg_temp.claim_as(squatter_auth, pg_temp.token('link_spare'));
  assert result.outcome = 'not_invited' and result.id is null,
    format('[taken] expected not_invited, got %s', row_to_json(result));
  assert (select u.auth_user_id from public.users u where u.id = pg_temp.fx('owner')) = pg_temp.fx('owner_auth'),
    '[taken] the profile stays linked to its owner';

  assert (select count(*) from public.users) = users_before, '[deactivated] [taken] no profile is created';
end
$$;

-- -----------------------------------------------------------------------------
-- [name] The name from the provider is trimmed and cut to 100 characters. A
-- blank full_name falls back to `name`, then to the address's local part.
-- -----------------------------------------------------------------------------
do $$
declare
  long_auth constant uuid := pg_temp.new_auth_user('t012-long@example.test',
    jsonb_build_object('full_name', '  ' || repeat('é', 150) || '  '));
  blank_auth constant uuid := pg_temp.new_auth_user('t012-blank@example.test',
    '{"full_name": "   ", "name": "  T012 Fallback  "}');
  all_blank_auth constant uuid := pg_temp.new_auth_user('t012-all-blank@example.test',
    '{"full_name": " ", "name": ""}');
  result record;
begin
  select * into result from pg_temp.claim_as(long_auth, pg_temp.token('link_spare'));
  assert result.outcome = 'created' and result.name = repeat('é', 100),
    format('[name] a long name is cut to 100 characters, got %s (%s characters)', result.outcome, char_length(result.name));

  select * into result from pg_temp.claim_as(blank_auth, pg_temp.token('link_spare'));
  assert result.name = 'T012 Fallback', format('[name] a blank full_name falls back to name, got %L', result.name);

  select * into result from pg_temp.claim_as(all_blank_auth, pg_temp.token('link_spare'));
  assert result.name = 't012-all-blank', format('[name] both blank: the local part, got %L', result.name);
end
$$;

-- -----------------------------------------------------------------------------
-- [register] complete_registration saves the form for the caller's own
-- profile: name and country trimmed, an empty country stored as none, and
-- registered_at stamped. Then claim_membership says registered.
-- -----------------------------------------------------------------------------
do $$
declare
  link_guest constant uuid := pg_temp.fx('link_guest_auth');
  email_guest constant uuid := pg_temp.fx('email_guest_auth');
  profile public.users;
  result record;
begin
  perform pg_temp.exec_as(link_guest,
    $q$select public.complete_registration(name => '  T012 Registered  ', rsvp => 'attending', country => '  T012 Narnia  ')$q$);
  profile := pg_temp.profile_of(link_guest);
  assert profile.name = 'T012 Registered' and profile.rsvp = 'attending' and profile.country = 'T012 Narnia',
    format('[register] saved name %L, rsvp %L, country %L', profile.name, profile.rsvp, profile.country);
  assert profile.registered_at is not null, '[register] registered_at is stamped';
  assert (select count(*) from public.country_claims c where c.user_id = profile.id and c.country = 'T012 Narnia') = 1,
    '[register] choosing a country logs a claim for the activity feed';

  select * into result from pg_temp.claim_as(link_guest);
  assert result.outcome = 'existing' and result.registered = true and result.name = 'T012 Registered',
    format('[register] claiming afterwards: expected existing and registered, got %s', row_to_json(result));

  perform pg_temp.exec_as(email_guest,
    $q$select public.complete_registration(name => 'T012 Emailed', rsvp => 'not_attending', country => '   ')$q$);
  profile := pg_temp.profile_of(email_guest);
  assert profile.rsvp = 'not_attending' and profile.country is null and profile.registered_at is not null,
    format('[register] a blank country is stored as none: rsvp %L, country %L', profile.rsvp, profile.country);
  assert not exists (select 1 from public.country_claims c where c.user_id = profile.id),
    '[register] no country, no claim';
end
$$;

-- -----------------------------------------------------------------------------
-- [register-invalid] Bad input is refused and changes nothing: an RSVP that
-- isn't a yes or a no (22023), and a blank name or an over-long country
-- (the table's checks, 23514).
-- -----------------------------------------------------------------------------
do $$
declare
  guest_auth constant uuid := pg_temp.new_auth_user('t012-invalid@example.test', '{"full_name": "T012 Invalid"}');
  rsvp text;
  profile public.users;
begin
  perform pg_temp.claim_as(guest_auth, pg_temp.token('link_spare'));

  foreach rsvp in array array['no_response', 'maybe', ''] loop
    perform pg_temp.expect_error_as(format('register-invalid: rsvp %L', rsvp), guest_auth,
      format('select public.complete_registration(name => %L, rsvp => %L, country => null)', 'T012 Invalid', rsvp),
      '22023');
  end loop;
  perform pg_temp.expect_error_as('register-invalid: no rsvp', guest_auth,
    $q$select public.complete_registration(name => 'T012 Invalid', rsvp => null, country => null)$q$, '22023');
  perform pg_temp.expect_error_as('register-invalid: blank name', guest_auth,
    $q$select public.complete_registration(name => '   ', rsvp => 'attending', country => null)$q$, '23514');
  perform pg_temp.expect_error_as('register-invalid: no name', guest_auth,
    $q$select public.complete_registration(name => null, rsvp => 'attending', country => null)$q$, '23514');
  perform pg_temp.expect_error_as('register-invalid: country over 100 characters', guest_auth,
    format('select public.complete_registration(name => %L, rsvp => %L, country => %L)',
           'T012 Invalid', 'attending', repeat('x', 101)), '23514');

  profile := pg_temp.profile_of(guest_auth);
  assert profile.registered_at is null and profile.rsvp = 'no_response' and profile.country is null
     and profile.name = 'T012 Invalid',
    '[register-invalid] the profile is unchanged after every refusal';
end
$$;

-- -----------------------------------------------------------------------------
-- [register-refused] Only someone with an active, linked profile can
-- register: a stranger and a deactivated person get 42501.
-- -----------------------------------------------------------------------------
do $$
declare
  stranger_auth constant uuid := pg_temp.new_auth_user('t012-stranger-two@example.test');
  former_auth constant uuid := pg_temp.new_auth_user('t012-former-two@example.test');
begin
  insert into public.users (name, email, auth_user_id, is_active, deactivated_at)
  values ('T012 Former Two', 't012-former-two@example.test', former_auth, false, now());

  perform pg_temp.expect_error_as('register-refused: stranger', stranger_auth,
    $q$select public.complete_registration(name => 'T012 Stranger', rsvp => 'attending', country => null)$q$);
  perform pg_temp.expect_error_as('register-refused: deactivated', former_auth,
    $q$select public.complete_registration(name => 'T012 Former', rsvp => 'attending', country => null)$q$);
  assert (select u.rsvp from public.users u where u.auth_user_id = former_auth) = 'no_response',
    '[register-refused] the deactivated profile is unchanged';
end
$$;

-- -----------------------------------------------------------------------------
-- [columns] Members can't read or change registered_at directly; the admin
-- sees it through admin_list_users() (the users panel, ISSUE-024).
-- -----------------------------------------------------------------------------
do $$
declare
  link_guest constant uuid := pg_temp.fx('link_guest_auth');
begin
  perform pg_temp.expect_error_as('columns: member cannot read registered_at', link_guest,
    'select registered_at from public.users');
  perform pg_temp.expect_error_as('columns: member cannot change registered_at', link_guest,
    format('update public.users set registered_at = null where id = %L', (pg_temp.profile_of(link_guest)).id));
  assert pg_temp.value_as(pg_temp.fx('admin_auth'),
    format('select registered_at is not null from public.admin_list_users() where id = %L',
           (pg_temp.profile_of(link_guest)).id)) = 'true',
    '[columns] admin_list_users() shows registered_at to the admin';
end
$$;

rollback;
