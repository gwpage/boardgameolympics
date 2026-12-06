-- =============================================================================
-- tests/db/test_023_email_invitations.sql: ISSUE-023 tests for
-- create_email_invitations(emails), the function behind the Invitations
-- panel's "Email invitations" form (ADR-042).
--
-- HOW TO RUN (dev project only, never prod):
--   First apply db/migrations/008_email_invitations.sql.
--   Supabase dashboard → SQL Editor → New query → paste this whole file → Run.
--     PASS: "Success. No rows returned".
--     FAIL: an error whose message starts with the [label] of the failed check.
--   Or locally, against a throwaway Postgres: tests/db/run_local.sh
--
-- SAFE TO RE-RUN: everything happens in one transaction that is rolled back at
-- the end. Test rows use t023-…@example.test addresses. The setup adds an
-- event year past the newest one, so "this year" holds only this file's rows.
--
-- Callers are simulated as in test_024_admin_users.sql: each check runs one
-- statement as `anon` or as a signed-in `authenticated` user, the way
-- PostgREST would.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- Test helpers. They live in pg_temp, so they vanish with the rollback.
-- (The same helpers as test_024_admin_users.sql, with t023 names, plus
-- rows_as for reading a function's whole answer back as JSON.)
-- -----------------------------------------------------------------------------

-- Named fixture ids, kept in transaction-local settings (t023.<name>), not in a
-- table: the Supabase SQL Editor flags any CREATE TABLE without RLS, even a
-- temporary one. The settings vanish with the final rollback.
create function pg_temp.remember(p_name text, p_id uuid)
returns uuid
language sql
as $$
  select set_config('t023.' || p_name, p_id::text, true)::uuid
$$;

create function pg_temp.fx(p_name text)
returns uuid
language plpgsql
stable
as $$
declare
  stored constant text := current_setting('t023.' || p_name, true);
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

-- Runs a query as the caller and returns all its rows as a JSON array of
-- objects, in the order the query gave them: what PostgREST would send the
-- panel. The rows' own order is kept with ordinality, because jsonb_agg
-- over a subquery doesn't promise one.
create function pg_temp.rows_as(p_auth_user_id uuid, p_sql text)
returns jsonb
language plpgsql
as $$
begin
  return pg_temp.scalar_as(p_auth_user_id,
    format('select coalesce(jsonb_agg(to_jsonb(q) - ''n'' order by q.n), ''[]''::jsonb)
            from (select r.*, row_number() over () as n from (%s) r) q', p_sql))::jsonb;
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

-- How many email invitations an address has, ignoring case, as the table
-- owner sees them (RLS doesn't apply).
create function pg_temp.invitations_for(p_email text)
returns bigint
language sql
stable
as $$
  select count(*) from public.invitations where type = 'email' and lower(email) = lower(p_email)
$$;

-- An invitation as the table owner sees it.
create function pg_temp.invitation(p_id uuid)
returns public.invitations
language sql
stable
as $$
  select * from public.invitations where id = p_id
$$;

-- The admin's call, as the panel makes it, with its answer as JSON.
create function pg_temp.invite(p_emails text[])
returns jsonb
language sql
as $$
  select pg_temp.rows_as(pg_temp.fx('admin_auth'),
    format('select * from public.create_email_invitations(%L::text[])', p_emails))
$$;

-- -----------------------------------------------------------------------------
-- Fixtures, created as the table owner (RLS doesn't apply):
--   * a new, current event year
--   * the admin; member m; a deactivated admin; a stranger signed in with no
--     profile
--   * guest:     an active profile with no login yet (seeded or registered
--                by the admin), its address stored in mixed case
--   * removed:   a deactivated profile
--   * both:      an active profile that also has a pending email invitation
--   * inv_pending   a pending email invitation this year, in mixed case
--   * inv_revoked   a revoked email invitation this year
--   * inv_last_year a pending email invitation from last year
-- -----------------------------------------------------------------------------
do $$
declare
  current_year integer;
  new_id uuid;
begin
  select coalesce(max(year), extract(year from current_date)::integer) + 1 into current_year
  from public.event_settings;
  insert into public.event_settings (year, event_date, theme_title)
  values (current_year, make_date(current_year, 2, 15), 'T023 Theme');
  perform set_config('t023.year', current_year::text, true);

  insert into public.users (name, email, role, auth_user_id)
  values ('T023 Admin', 't023-admin@example.test', 'admin',
          pg_temp.remember('admin_auth', pg_temp.new_auth_user('t023-admin@example.test')))
  returning id into new_id;
  perform pg_temp.remember('admin', new_id);

  insert into public.users (name, email, auth_user_id)
  values ('T023 M', 't023-m@example.test', pg_temp.remember('m_auth', pg_temp.new_auth_user('t023-m@example.test')))
  returning id into new_id;
  perform pg_temp.remember('m', new_id);

  insert into public.users (name, email, role, auth_user_id, is_active, deactivated_at)
  values ('T023 Former Admin', 't023-former-admin@example.test', 'admin',
          pg_temp.remember('former_admin_auth', pg_temp.new_auth_user('t023-former-admin@example.test')), false, now())
  returning id into new_id;
  perform pg_temp.remember('former_admin', new_id);

  perform pg_temp.remember('stranger_auth', pg_temp.new_auth_user('t023-stranger@example.test'));

  insert into public.users (name, email) values ('T023 Guest', 'T023-Guest@Example.test');
  insert into public.users (name, email, is_active, deactivated_at)
  values ('T023 Removed', 't023-removed@example.test', false, now());

  insert into public.users (name, email) values ('T023 Both', 't023-both@example.test');
  insert into public.invitations (type, email) values ('email', 't023-both@example.test');

  insert into public.invitations (type, email) values ('email', 'T023-Pending@Example.test')
  returning id into new_id;
  perform pg_temp.remember('inv_pending', new_id);

  insert into public.invitations (type, email, status, revoked_at)
  values ('email', 't023-revoked@example.test', 'revoked', now() - interval '1 day')
  returning id into new_id;
  perform pg_temp.remember('inv_revoked', new_id);

  insert into public.invitations (type, email, event_year)
  values ('email', 't023-last-year@example.test', current_year - 1)
  returning id into new_id;
  perform pg_temp.remember('inv_last_year', new_id);
end
$$;

-- -----------------------------------------------------------------------------
-- [who] Only an active admin may call it. Everyone else gets 42501, and
-- nothing is created.
-- -----------------------------------------------------------------------------
do $check$
declare
  call constant text := $$select * from public.create_email_invitations(array['t023-sneaky@example.test'])$$;
begin
  perform pg_temp.expect_error_as('who-member', pg_temp.fx('m_auth'), call);
  perform pg_temp.expect_error_as('who-former-admin', pg_temp.fx('former_admin_auth'), call);
  perform pg_temp.expect_error_as('who-stranger', pg_temp.fx('stranger_auth'), call);
  perform pg_temp.expect_error_as('who-anon', null, call);
  assert pg_temp.invitations_for('t023-sneaky@example.test') = 0,
    '[who-nothing-created] no refused call left an invitation';
end
$check$;

-- -----------------------------------------------------------------------------
-- [create] New addresses get a pending email invitation each, with a token
-- made by the database. The answer has one row per address, in the order
-- given, with the invitation's columns (the panel's INVITATION_COLUMNS), so
-- the panel can send each one and put it in its list.
-- -----------------------------------------------------------------------------
do $check$
declare
  answer jsonb;
  first_row jsonb;
  saved public.invitations;
begin
  answer := pg_temp.invite(array['  T023-New1@Example.TEST ', 't023-new2@example.test']);
  assert jsonb_array_length(answer) = 2, format('[create-count] expected 2 rows, got %s', answer);
  assert answer -> 0 ->> 'outcome' = 'created' and answer -> 1 ->> 'outcome' = 'created',
    format('[create-outcome] expected created twice, got %s', answer);
  assert answer -> 0 ->> 'email' = 't023-new1@example.test' and answer -> 1 ->> 'email' = 't023-new2@example.test',
    format('[create-order-and-case] in the order given, trimmed and lowercased, got %s', answer);

  first_row := answer -> 0;
  assert (first_row ->> 'token') ~ '^[0-9a-f]{64}$', format('[create-token] a database token, got %s', first_row);
  assert (answer -> 1 ->> 'token') <> (first_row ->> 'token'), '[create-token-unique] each invitation has its own token';
  assert first_row ->> 'type' = 'email' and first_row ->> 'status' = 'pending'
     and (first_row ->> 'max_uses')::integer = 1 and (first_row ->> 'use_count')::integer = 0
     and (first_row ->> 'event_year')::integer = current_setting('t023.year')::integer
     and first_row ->> 'accepted_at' is null and first_row ->> 'revoked_at' is null
     and first_row ->> 'created_at' is not null,
    format('[create-columns] a pending, single-use email invitation for this year, got %s', first_row);
  assert first_row ?& array['id', 'type', 'email', 'token', 'status', 'max_uses', 'use_count', 'event_year',
                            'created_at', 'accepted_at', 'revoked_at', 'outcome'],
    format('[create-shape] every column the panel reads, got %s', first_row);

  -- The row that was returned is the row that was saved.
  saved := pg_temp.invitation((first_row ->> 'id')::uuid);
  assert saved.id is not null, '[create-saved] the invitation exists';
  assert saved.email = 't023-new1@example.test' and saved.token = first_row ->> 'token' and saved.type = 'email'
     and saved.status = 'pending',
    format('[create-saved-values] got %s', row_to_json(saved));
  assert pg_temp.invitations_for('t023-new2@example.test') = 1, '[create-saved-second] the second exists too';
  perform pg_temp.remember('inv_new1', saved.id);
end
$check$;

-- -----------------------------------------------------------------------------
-- [skip] Addresses that are already in, or already invited, get no new
-- invitation, and the answer says why:
--   registered       an active profile has the address (any case)
--   removed          a deactivated profile has it: an invitation couldn't let
--                    them in (claim_membership answers "deactivated")
--   already_invited  a pending email invitation to it this year, with that
--                    invitation's columns, so the panel can send it again
-- A revoked invitation and last year's don't count: those addresses are
-- invited afresh.
-- -----------------------------------------------------------------------------
do $check$
declare
  answer jsonb;
begin
  answer := pg_temp.invite(array['t023-guest@example.test']);
  assert answer -> 0 ->> 'outcome' = 'registered' and answer -> 0 ->> 'email' = 't023-guest@example.test',
    format('[skip-registered] got %s', answer);
  assert answer -> 0 ->> 'id' is null and answer -> 0 ->> 'token' is null,
    format('[skip-registered-no-invitation] no invitation in the answer, got %s', answer);
  assert pg_temp.invitations_for('t023-guest@example.test') = 0, '[skip-registered-none] none created';

  answer := pg_temp.invite(array['T023-REMOVED@example.test']);
  assert answer -> 0 ->> 'outcome' = 'removed' and answer -> 0 ->> 'id' is null,
    format('[skip-removed] got %s', answer);
  assert pg_temp.invitations_for('t023-removed@example.test') = 0, '[skip-removed-none] none created';

  -- A profile wins over a pending invitation: they're in already.
  answer := pg_temp.invite(array['t023-both@example.test']);
  assert answer -> 0 ->> 'outcome' = 'registered', format('[skip-profile-first] got %s', answer);
  assert pg_temp.invitations_for('t023-both@example.test') = 1, '[skip-profile-first-none] none created';

  answer := pg_temp.invite(array['t023-pending@example.test']);
  assert answer -> 0 ->> 'outcome' = 'already_invited', format('[skip-pending] got %s', answer);
  assert (answer -> 0 ->> 'id')::uuid = pg_temp.fx('inv_pending')
     and answer -> 0 ->> 'token' = (pg_temp.invitation(pg_temp.fx('inv_pending'))).token,
    format('[skip-pending-row] the existing invitation comes back, got %s', answer);
  assert pg_temp.invitations_for('t023-pending@example.test') = 1, '[skip-pending-none] none created';

  answer := pg_temp.invite(array['t023-revoked@example.test']);
  assert answer -> 0 ->> 'outcome' = 'created' and (answer -> 0 ->> 'id')::uuid <> pg_temp.fx('inv_revoked'),
    format('[revoked-invites-again] a revoked invitation doesn''t count, got %s', answer);
  assert pg_temp.invitations_for('t023-revoked@example.test') = 2, '[revoked-invites-again-saved] a second row';
  assert (pg_temp.invitation(pg_temp.fx('inv_revoked'))).status = 'revoked', '[revoked-untouched] the old one stays revoked';

  answer := pg_temp.invite(array['t023-last-year@example.test']);
  assert answer -> 0 ->> 'outcome' = 'created'
     and (answer -> 0 ->> 'event_year')::integer = current_setting('t023.year')::integer,
    format('[last-year-invites-again] last year''s invitation doesn''t count, got %s', answer);
end
$check$;

-- -----------------------------------------------------------------------------
-- [batch] One call mixes everything, and the answer keeps the order given.
-- The same address twice in one call gets one invitation: the second sees
-- the first. Entries the database can't accept as an address are answered
-- "invalid", as given, without stopping the rest.
-- -----------------------------------------------------------------------------
do $check$
declare
  answer jsonb;
  long_address constant text := repeat('x', 250) || '@example.test';
begin
  answer := pg_temp.invite(array[
    't023-twice@example.test', 'T023-TWICE@example.test', 'not an email', '', null, '   ',
    long_address, 'two@@example.test', 't023-guest@example.test', 't023-ok@example.test'
  ]);
  assert jsonb_array_length(answer) = 10, format('[batch-count] one row per entry, got %s', answer);
  assert (select array_agg(item ->> 'outcome' order by position) from jsonb_array_elements(answer) with ordinality as e(item, position))
         = array['created', 'already_invited', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid',
                 'registered', 'created'],
    format('[batch-outcomes] in the order given, got %s', answer);
  assert answer -> 0 ->> 'id' = answer -> 1 ->> 'id', '[batch-twice-same] the repeat is the same invitation';
  assert pg_temp.invitations_for('t023-twice@example.test') = 1, '[batch-twice-one] one invitation for a repeat';
  assert answer -> 2 ->> 'email' = 'not an email' and answer -> 4 -> 'email' = 'null'::jsonb
     and answer -> 6 ->> 'email' = long_address,
    format('[batch-invalid-echo] invalid entries come back as given, got %s', answer);
  assert answer -> 2 ->> 'id' is null and answer -> 2 ->> 'token' is null,
    '[batch-invalid-no-invitation] no invitation for an invalid entry';
  assert pg_temp.invitations_for('not an email') = 0 and pg_temp.invitations_for(long_address) = 0,
    '[batch-invalid-none] none created';
  assert pg_temp.invitations_for('t023-ok@example.test') = 1, '[batch-rest] the rest still went through';

  -- Nothing to do: no rows, and no error.
  answer := pg_temp.invite(array[]::text[]);
  assert answer = '[]'::jsonb, format('[batch-empty] got %s', answer);
  answer := pg_temp.invite(null);
  assert answer = '[]'::jsonb, format('[batch-null] got %s', answer);
end
$check$;

-- -----------------------------------------------------------------------------
-- [journey] The invitation works: the invited person signs in with that
-- address and claim_membership lets them in with it. Afterwards the address
-- is "registered". The panel can still revoke a pending one through the API
-- (006's trigger), and a revoked address can be invited again.
-- -----------------------------------------------------------------------------
do $check$
declare
  outcome text;
  answer jsonb;
begin
  perform pg_temp.remember('new1_auth', pg_temp.new_auth_user('t023-new1@example.test'));
  outcome := pg_temp.scalar_as(pg_temp.fx('new1_auth'), $$select outcome from public.claim_membership()$$);
  assert outcome = 'created', format('[journey-claim] expected created, got %s', outcome);
  assert (pg_temp.invitation(pg_temp.fx('inv_new1'))).status = 'accepted',
    '[journey-accepted] the invitation is used up';
  answer := pg_temp.invite(array['t023-new1@example.test']);
  assert answer -> 0 ->> 'outcome' = 'registered', format('[journey-registered] got %s', answer);

  answer := pg_temp.invite(array['t023-revoke-me@example.test']);
  assert pg_temp.exec_as(pg_temp.fx('admin_auth'),
    format($$update public.invitations set status = 'revoked' where id = %L returning id$$, answer -> 0 ->> 'id')) = 1,
    '[journey-revoke] the panel''s revoke works on it';
  answer := pg_temp.invite(array['t023-revoke-me@example.test']);
  assert answer -> 0 ->> 'outcome' = 'created', format('[journey-invite-again] got %s', answer);
end
$check$;

-- -----------------------------------------------------------------------------
-- [definition] It must run as its owner to read users.email, which no API
-- role can (002_rls.sql), so it's SECURITY DEFINER with an empty search_path
-- (every name schema-qualified, nothing a caller can shadow). Its argument is
-- named `emails`: supabase-js sends { emails }.
-- -----------------------------------------------------------------------------
do $check$
declare
  fn constant regprocedure := 'public.create_email_invitations(text[])'::regprocedure;
begin
  assert (select prosecdef from pg_proc where oid = fn), '[definition-definer] SECURITY DEFINER';
  assert (select proconfig from pg_proc where oid = fn) @> array['search_path=""'],
    format('[definition-search-path] expected an empty search_path, got %s', (select proconfig from pg_proc where oid = fn));
  assert pg_get_function_arguments(fn) = 'emails text[]',
    format('[definition-argument] got %s', pg_get_function_arguments(fn));
end
$check$;

-- -----------------------------------------------------------------------------
-- [grants] Signed-in callers only (it checks for the admin itself); anon and
-- PUBLIC can't execute it at all.
-- -----------------------------------------------------------------------------
do $check$
declare
  fn constant text := 'public.create_email_invitations(text[])';
begin
  assert not has_function_privilege('anon', fn, 'execute'), '[grants] anon can execute it';
  assert has_function_privilege('authenticated', fn, 'execute'), '[grants] authenticated can''t execute it';
  assert not exists (
    select 1 from information_schema.routine_privileges
    where grantee = 'PUBLIC' and specific_schema = 'public' and routine_name = 'create_email_invitations'
  ), '[grants] PUBLIC can execute it';
end
$check$;

rollback;
