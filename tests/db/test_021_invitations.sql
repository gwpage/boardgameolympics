-- =============================================================================
-- tests/db/test_021_invitations.sql: ISSUE-021 tests for what the admin's
-- Invitations panel does to the database: making invite links, listing them,
-- revoking them, and reading the non-responders
-- (db/migrations/006_invitation_revocation.sql, ADR-037; ADR-009, ADR-015).
--
-- HOW TO RUN (dev project only, never prod):
--   Apply db/migrations/006_invitation_revocation.sql first.
--   Supabase dashboard → SQL Editor → New query → paste this whole file → Run.
--     PASS: "Success. No rows returned".
--     FAIL: an error whose message starts with the [label] of the failed check.
--   Or locally, against a throwaway Postgres: tests/db/run_local.sh
--
-- SAFE TO RE-RUN: everything happens in one transaction that is rolled back at
-- the end. Test rows use t021-…@example.test addresses. The setup adds an
-- event year past the newest one, so "this year" holds only this file's
-- invitations.
--
-- Callers are simulated as in test_003_rls.sql: each check runs one statement
-- as `anon` or as a signed-in `authenticated` user, the way PostgREST would.
-- The statements are the ones public/js/admin-invitations.js sends.
--
-- WHAT THE PANEL RELIES ON
--   * Making a link is a plain INSERT of (type, max_uses). The column default
--     makes the token, so it never comes from the browser (ADR-009), and the
--     column grant refuses one that does (ADR-015). There's no
--     create_link_invitation RPC: the INSERT already is one (ADR-037).
--   * Revoking is a plain UPDATE of status. 006's trigger lets an API caller
--     make exactly one change, pending → revoked, and stamps revoked_at with
--     the server's clock. Revoking a used-up invitation is refused (55000),
--     revoking twice changes nothing, and anything else is refused (42501).
--   * Only the admin can do either. Row Level Security (002_rls.sql) refuses
--     everyone else, and a deactivated admin counts as no one.
--   * claim_membership (005) enforces max_uses: once use_count reaches it, the
--     link stops working.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- Test helpers. They live in pg_temp, so they vanish with the rollback.
-- -----------------------------------------------------------------------------

-- Named fixture ids, so each do-block can find the rows the setup created.
-- They're kept in transaction-local custom settings (t021.<name>), not in a
-- table. The Supabase SQL Editor flags any CREATE TABLE without RLS, even a
-- temporary one, and the fix it suggests breaks the script. The settings
-- vanish with the final rollback.
create function pg_temp.remember(p_name text, p_id uuid)
returns uuid
language sql
as $$
  select set_config('t021.' || p_name, p_id::text, true)::uuid
$$;

create function pg_temp.fx(p_name text)
returns uuid
language plpgsql
stable
as $$
declare
  stored constant text := current_setting('t021.' || p_name, true);
begin
  -- Never set → null. Set and then rolled back → ''.
  if stored is null or stored = '' then
    raise exception 'test bug: no fixture named %', p_name;
  end if;
  return stored::uuid;
end;
$$;

-- Creates a confirmed Supabase Auth user and returns its id. p_metadata is
-- what the provider sent, e.g. {"full_name": "…"}.
create function pg_temp.new_auth_user(p_email text, p_metadata jsonb default null)
returns uuid
language sql
as $$
  insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  values (gen_random_uuid(), p_email, now(), p_metadata)
  returning id
$$;

-- An invitation, by fixture name, read as the table owner.
create function pg_temp.invitation(p_name text)
returns public.invitations
language sql
stable
as $$
  select i.* from public.invitations i where i.id = pg_temp.fx(p_name)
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

-- Calls claim_membership as this signed-in user, the way the app does after
-- every sign-in, and returns the outcome.
create function pg_temp.claim_as(p_auth_user_id uuid, p_token text)
returns text
language plpgsql
as $$
declare
  original_role constant text := current_user;
  result text;
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_auth_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select c.outcome into result from public.claim_membership(invite_token => p_token) c;
  execute format('set local role %I', original_role);
  perform set_config('request.jwt.claims', '', true);
  return result;
end;
$$;

-- The panel's revoke: an UPDATE of status alone. The server stamps revoked_at.
create function pg_temp.revoke_sql(p_id uuid)
returns text
language sql
immutable
as $$
  select format('update public.invitations set status = %L where id = %L', 'revoked', p_id)
$$;

-- -----------------------------------------------------------------------------
-- Fixtures, created as the table owner (RLS and 006's trigger don't apply):
--   * a new event_settings row one year past the newest, which makes it the
--     current event year
--   * profiles: the admin; a member; a deactivated admin (who must count as
--     no one); one member who hasn't answered and one who has, for the
--     non-responders; and an auth user with no profile at all
--   * invitations, each named for the check that uses it
-- -----------------------------------------------------------------------------
do $$
declare
  this_year integer;
  new_id uuid;
begin
  select coalesce(max(year), extract(year from current_date)::integer) + 1 into this_year
  from public.event_settings;
  insert into public.event_settings (year, event_date, theme_title)
  values (this_year, make_date(this_year, 2, 15), 'T021 Theme');

  insert into public.users (name, email, role, auth_user_id)
  values ('T021 Admin', 't021-admin@example.test', 'admin',
          pg_temp.remember('admin_auth', pg_temp.new_auth_user('t021-admin@example.test')));
  insert into public.users (name, email, auth_user_id)
  values ('T021 Member', 't021-member@example.test',
          pg_temp.remember('member_auth', pg_temp.new_auth_user('t021-member@example.test')));
  insert into public.users (name, email, role, auth_user_id, is_active, deactivated_at)
  values ('T021 Former Admin', 't021-former-admin@example.test', 'admin',
          pg_temp.remember('former_admin_auth', pg_temp.new_auth_user('t021-former-admin@example.test')),
          false, now());
  perform pg_temp.remember('stranger_auth', pg_temp.new_auth_user('t021-stranger@example.test'));

  insert into public.users (name, email) values ('T021 Silent', 't021-silent@example.test')
  returning id into new_id;
  perform pg_temp.remember('silent', new_id);
  insert into public.users (name, email, rsvp) values ('T021 Answered', 't021-answered@example.test', 'attending')
  returning id into new_id;
  perform pg_temp.remember('answered', new_id);

  insert into public.invitations (type) values ('link') returning id into new_id;
  perform pg_temp.remember('link_pending', new_id);
  insert into public.invitations (type, email) values ('email', 't021-invitee@example.test') returning id into new_id;
  perform pg_temp.remember('email_pending', new_id);
  insert into public.invitations (type, max_uses, use_count, accepted_at) values ('link', 3, 1, now())
  returning id into new_id;
  perform pg_temp.remember('link_part_used', new_id);
  insert into public.invitations (type, status, use_count, accepted_at) values ('link', 'accepted', 1, now())
  returning id into new_id;
  perform pg_temp.remember('link_used_up', new_id);
  insert into public.invitations (type, email, status, use_count, accepted_at)
  values ('email', 't021-joined@example.test', 'accepted', 1, now())
  returning id into new_id;
  perform pg_temp.remember('email_accepted', new_id);
  insert into public.invitations (type, status, revoked_at) values ('link', 'revoked', now() - interval '1 day')
  returning id into new_id;
  perform pg_temp.remember('link_revoked', new_id);
  -- Spares for the refusal checks, so a refusal that wrongly succeeds can't
  -- spoil a fixture another check needs.
  insert into public.invitations (type) values ('link') returning id into new_id;
  perform pg_temp.remember('link_spare', new_id);
end
$$;

-- -----------------------------------------------------------------------------
-- [guard] 006's trigger exists, runs before every UPDATE of invitations, and
-- its function is safe: an empty search_path, and NOT security definer,
-- because it must see who's making the change. Nobody can call it directly.
-- -----------------------------------------------------------------------------
do $$
declare
  fn record;
begin
  assert exists (
    select 1
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'invitations' and t.tgname = 'invitations_guard_api_update'
      and not t.tgisinternal and t.tgenabled = 'O'
      -- tgtype bits: 1 = row level, 2 = before, 16 = update.
      and t.tgtype::integer & 1 = 1 and t.tgtype::integer & 2 = 2 and t.tgtype::integer & 16 = 16
  ), '[guard] invitations needs the BEFORE UPDATE FOR EACH ROW trigger invitations_guard_api_update (006)';

  select p.prosecdef, p.proconfig into fn
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'guard_invitation_update';
  assert found, '[guard] public.guard_invitation_update() must exist (006)';
  assert not fn.prosecdef,
    '[guard] guard_invitation_update() must not be SECURITY DEFINER: it decides by the role making the change';
  assert fn.proconfig is not null and fn.proconfig && array['search_path=""', 'search_path='],
    format('[guard] guard_invitation_update() must set an empty search_path, has %s', fn.proconfig);
  assert not has_function_privilege('authenticated', 'public.guard_invitation_update()', 'execute')
     and not has_function_privilege('anon', 'public.guard_invitation_update()', 'execute'),
    '[guard] only its trigger may run guard_invitation_update()';
end
$$;

-- -----------------------------------------------------------------------------
-- [list] The admin reads this year's invitations with every column the panel
-- shows, token included (it rebuilds each link from it). Nobody else sees any.
-- -----------------------------------------------------------------------------
do $$
declare
  panel_select constant text :=
    'select id, type, email, token, status, max_uses, use_count, event_year, created_at, accepted_at, revoked_at '
    'from public.invitations where event_year = public.current_event_year()';
  fixtures constant integer := 7;
  caller record;
begin
  perform pg_temp.expect_rows('list: the admin sees this year''s invitations', pg_temp.fx('admin_auth'),
    panel_select, fixtures);
  assert pg_temp.value_as(pg_temp.fx('admin_auth'),
           format('select token from public.invitations where id = %L', pg_temp.fx('link_pending')))
         = (pg_temp.invitation('link_pending')).token,
    '[list] the admin reads the token, to rebuild the link';

  for caller in
    select * from (values
      ('member', pg_temp.fx('member_auth')),
      ('deactivated admin', pg_temp.fx('former_admin_auth')),
      ('no profile', pg_temp.fx('stranger_auth'))
    ) v(label, auth_id)
  loop
    perform pg_temp.expect_rows(format('list: a %s sees none', caller.label), caller.auth_id, panel_select, 0);
  end loop;
  perform pg_temp.expect_error_as('list: signed out is refused', null, panel_select);
end
$$;

-- -----------------------------------------------------------------------------
-- [create] The admin makes a link with the panel's INSERT. The database fills
-- in the token, status, use count and year, and returns them.
-- -----------------------------------------------------------------------------
do $$
declare
  created_id uuid;
  created public.invitations;
begin
  created_id := pg_temp.value_as(pg_temp.fx('admin_auth'),
    $q$insert into public.invitations (type, max_uses) values ('link', 3) returning id$q$)::uuid;
  assert created_id is not null, '[create] the INSERT returns the new row';
  perform pg_temp.remember('created', created_id);
  select * into created from public.invitations i where i.id = created_id;
  assert created.type = 'link' and created.email is null and created.max_uses = 3,
    format('[create] a link for 3 people, got %s', row_to_json(created));
  assert created.status = 'pending' and created.use_count = 0 and created.accepted_at is null and created.revoked_at is null,
    format('[create] a new link is pending and unused, got %s', row_to_json(created));
  assert created.event_year = public.current_event_year(), '[create] it is for this year';
  assert created.token ~ '^[0-9a-f]{64}$', format('[create] the token is 64 hex characters, got %L', created.token);

  -- A one-use link is the default when the panel leaves max_uses out.
  assert pg_temp.value_as(pg_temp.fx('admin_auth'),
           $q$insert into public.invitations (type) values ('link') returning max_uses$q$) = '1',
    '[create] max_uses defaults to 1';

  perform pg_temp.expect_error_as('create: the browser cannot choose the token', pg_temp.fx('admin_auth'),
    format('insert into public.invitations (type, token) values (%L, %L)', 'link', repeat('a', 64)));
end
$$;

-- -----------------------------------------------------------------------------
-- [create-refused] Only an active admin can make an invitation.
-- -----------------------------------------------------------------------------
do $$
declare
  caller record;
  before_count bigint := (select count(*) from public.invitations);
begin
  for caller in
    select * from (values
      ('member', pg_temp.fx('member_auth')),
      ('deactivated admin', pg_temp.fx('former_admin_auth')),
      ('no profile', pg_temp.fx('stranger_auth')),
      ('signed out', null::uuid)
    ) v(label, auth_id)
  loop
    perform pg_temp.expect_error_as(format('create-refused: a %s cannot make a link', caller.label), caller.auth_id,
      $q$insert into public.invitations (type, max_uses) values ('link', 1)$q$);
    perform pg_temp.expect_error_as(format('create-refused: a %s cannot make an email invitation', caller.label),
      caller.auth_id,
      $q$insert into public.invitations (type, email) values ('email', 't021-sneaky@example.test')$q$);
  end loop;
  assert (select count(*) from public.invitations) = before_count, '[create-refused] nothing was created';
end
$$;

-- -----------------------------------------------------------------------------
-- [tokens] Tokens are unique and carry at least 128 random bits.
--   * The column default is two gen_random_uuid() calls: Postgres's
--     cryptographic random source, 122 random bits each, so 244 in all.
--   * The 64 characters are two v4 UUIDs without hyphens: version nibble 4
--     and variant 8, 9, a or b in each half, as gen_random_uuid() writes them.
--   * 200 tokens made by the admin's INSERT are all different, every random
--     position takes most of the 16 hex digits, and no two share either half.
--     (A broken generator, such as a counter or a timestamp, fails these. A
--     good one fails with odds below 1 in 10^25.)
--   * A UNIQUE constraint makes a repeat impossible, not just unlikely.
-- -----------------------------------------------------------------------------
savepoint token_checks;
do $$
declare
  sample_size constant integer := 200;
  -- Of the 16 hex digits, how many each random position must show across the sample.
  min_digits_per_position constant integer := 12;
  -- 1-based positions of the fixed nibbles in each 32-character half.
  version_position constant integer := 13;
  variant_position constant integer := 17;
  half_length constant integer := 32;
  default_expression text;
  existing_ids uuid[];
  tokens text[];
  position_number integer;
  half_start integer;
  weakest integer;
begin
  select pg_get_expr(d.adbin, d.adrelid) into default_expression
  from pg_attrdef d
  join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
  where d.adrelid = 'public.invitations'::regclass and a.attname = 'token';
  assert (length(default_expression) - length(replace(default_expression, 'gen_random_uuid()', '')))
         / length('gen_random_uuid()') = 2,
    format('[tokens] the token default must draw two gen_random_uuid() (244 random bits), is %s', default_expression);

  assert exists (
    select 1 from pg_constraint c
    where c.conrelid = 'public.invitations'::regclass and c.contype = 'u'
      and c.conkey = array[(select a.attnum from pg_attribute a
                            where a.attrelid = 'public.invitations'::regclass and a.attname = 'token')]
  ), '[tokens] invitations.token must have a UNIQUE constraint';

  existing_ids := array(select i.id from public.invitations i);
  perform pg_temp.expect_rows('tokens: the admin makes 200 links at once', pg_temp.fx('admin_auth'),
    format($q$insert into public.invitations (type) select 'link' from generate_series(1, %s)$q$, sample_size),
    sample_size);
  -- Only the new ones: the tokens in the table before are the fixtures', not a sample.
  tokens := array(select i.token from public.invitations i where i.id <> all (existing_ids));
  assert cardinality(tokens) = sample_size, format('[tokens] expected %s new tokens, got %s', sample_size, cardinality(tokens));

  assert (select count(distinct t) from unnest(tokens) t) = cardinality(tokens), '[tokens] every token is different';
  assert (select bool_and(t ~ '^[0-9a-f]{64}$') from unnest(tokens) t), '[tokens] every token is 64 lowercase hex characters';
  assert (select count(distinct left(t, half_length)) from unnest(tokens) t) = cardinality(tokens)
     and (select count(distinct right(t, half_length)) from unnest(tokens) t) = cardinality(tokens),
    '[tokens] no two tokens share a half';
  assert (select bool_and(left(t, half_length) <> right(t, half_length)) from unnest(tokens) t),
    '[tokens] the two halves of a token differ';

  foreach half_start in array array[0, half_length] loop
    assert (select bool_and(substr(t, half_start + version_position, 1) = '4'
                        and substr(t, half_start + variant_position, 1) in ('8', '9', 'a', 'b'))
            from unnest(tokens) t),
      '[tokens] each half is a v4 UUID (version 4, variant 10xx), as gen_random_uuid() makes';
    for position_number in 1..half_length loop
      continue when position_number in (version_position, variant_position);
      select count(distinct substr(t, half_start + position_number, 1)) into weakest from unnest(tokens) t;
      assert weakest >= min_digits_per_position,
        format('[tokens] position %s shows only %s of 16 hex digits across %s tokens: not random enough',
               half_start + position_number, weakest, cardinality(tokens));
    end loop;
  end loop;

  begin
    insert into public.invitations (type, token) values ('link', tokens[1]);
    raise exception '[tokens] a repeated token was accepted';
  exception when unique_violation then
    null;  -- Expected.
  end;
end
$$;
rollback to savepoint token_checks;

-- -----------------------------------------------------------------------------
-- [revoke] The admin revokes a pending invitation with the panel's UPDATE of
-- status alone: a link, an email invitation, and a link some people have
-- already used. The server stamps revoked_at, even over a time the browser
-- sends, and the uses so far are kept.
-- -----------------------------------------------------------------------------
do $$
declare
  admin_auth constant uuid := pg_temp.fx('admin_auth');
  revoked public.invitations;
  fixture text;
begin
  foreach fixture in array array['link_pending', 'email_pending', 'link_part_used'] loop
    perform pg_temp.expect_rows(format('revoke: the admin revokes %s', fixture), admin_auth,
      pg_temp.revoke_sql(pg_temp.fx(fixture)), 1);
    revoked := pg_temp.invitation(fixture);
    assert revoked.status = 'revoked', format('[revoke] %s: status is %s', fixture, revoked.status);
    assert revoked.revoked_at = now(), format('[revoke] %s: revoked_at is the server''s time, got %s', fixture, revoked.revoked_at);
  end loop;
  assert (pg_temp.invitation('link_part_used')).use_count = 1, '[revoke] the uses so far are kept';

  perform pg_temp.expect_rows('revoke: a time sent by the browser is ignored', admin_auth,
    format('update public.invitations set status = %L, revoked_at = %L where id = %L',
           'revoked', '2000-01-01T00:00:00Z', pg_temp.fx('link_spare')), 1);
  assert (pg_temp.invitation('link_spare')).revoked_at = now(),
    '[revoke] revoked_at is the server''s time, not the one the browser sent';
end
$$;

-- -----------------------------------------------------------------------------
-- [revoked-link] A revoked link stops working at once, for everyone, even
-- with uses left.
-- -----------------------------------------------------------------------------
do $$
declare
  guest_auth constant uuid := pg_temp.new_auth_user('t021-too-late@example.test');
begin
  assert pg_temp.claim_as(guest_auth, (pg_temp.invitation('link_part_used')).token) = 'not_invited',
    '[revoked-link] a revoked link with uses left lets nobody in';
  assert (pg_temp.invitation('link_part_used')).use_count = 1, '[revoked-link] its use count is unchanged';
end
$$;

-- -----------------------------------------------------------------------------
-- [revoke-accepted] Revoking an invitation that's used up is refused with
-- 55000 (object_not_in_prerequisite_state): there's nothing left to stop.
-- The row is unchanged.
-- -----------------------------------------------------------------------------
do $$
declare
  fixture text;
  before_row text;
begin
  foreach fixture in array array['link_used_up', 'email_accepted'] loop
    before_row := row_to_json(pg_temp.invitation(fixture))::text;
    perform pg_temp.expect_error_as(format('revoke-accepted: %s', fixture), pg_temp.fx('admin_auth'),
      pg_temp.revoke_sql(pg_temp.fx(fixture)), '55000');
    assert row_to_json(pg_temp.invitation(fixture))::text = before_row, format('[revoke-accepted] %s is unchanged', fixture);
  end loop;
end
$$;

-- -----------------------------------------------------------------------------
-- [revoke-again] Revoking a revoked invitation changes nothing and isn't an
-- error, so a double click or a stale list is harmless. revoked_at keeps the
-- original time.
-- -----------------------------------------------------------------------------
do $$
declare
  before_row constant text := row_to_json(pg_temp.invitation('link_revoked'))::text;
begin
  perform pg_temp.expect_rows('revoke-again: revoking twice', pg_temp.fx('admin_auth'),
    pg_temp.revoke_sql(pg_temp.fx('link_revoked')), 1);
  assert row_to_json(pg_temp.invitation('link_revoked'))::text = before_row,
    '[revoke-again] the row is unchanged, revoked_at included';
  perform pg_temp.expect_rows('revoke-again: changing only revoked_at', pg_temp.fx('admin_auth'),
    format('update public.invitations set revoked_at = now() where id = %L', pg_temp.fx('link_revoked')), 1);
  assert row_to_json(pg_temp.invitation('link_revoked'))::text = before_row,
    '[revoke-again] revoked_at can''t be rewritten';
end
$$;

-- -----------------------------------------------------------------------------
-- [only-revoke] Through the API, revoking is the only change: the admin
-- can't bring a revoked invitation back, mark one accepted, or reopen a
-- used-up one (42501). Those would bypass claim_membership's use count.
-- -----------------------------------------------------------------------------
do $$
declare
  admin_auth constant uuid := pg_temp.fx('admin_auth');
  attempt record;
begin
  for attempt in
    select * from (values
      ('un-revoke', 'link_revoked', $q$status = 'pending', revoked_at = null$q$),
      ('mark accepted', 'created', $q$status = 'accepted'$q$),
      ('reopen a used-up link', 'link_used_up', $q$status = 'pending'$q$)
    ) v(label, fixture, assignment)
  loop
    perform pg_temp.expect_error_as(format('only-revoke: %s', attempt.label), admin_auth,
      format('update public.invitations set %s where id = %L', attempt.assignment, pg_temp.fx(attempt.fixture)));
  end loop;
  assert (pg_temp.invitation('link_revoked')).status = 'revoked'
     and (pg_temp.invitation('created')).status = 'pending'
     and (pg_temp.invitation('link_used_up')).status = 'accepted',
    '[only-revoke] none of them changed';

  perform pg_temp.expect_error_as('only-revoke: the admin cannot delete one (they are revoked, never deleted)',
    admin_auth, format('delete from public.invitations where id = %L', pg_temp.fx('created')));
end
$$;

-- -----------------------------------------------------------------------------
-- [revoke-refused] Only an active admin can revoke. Row Level Security hides
-- the row from everyone else, so their UPDATE matches nothing; signed out,
-- it's refused outright. The invitation stays pending.
-- -----------------------------------------------------------------------------
do $$
declare
  caller record;
  target constant uuid := pg_temp.fx('created');
begin
  for caller in
    select * from (values
      ('member', pg_temp.fx('member_auth')),
      ('deactivated admin', pg_temp.fx('former_admin_auth')),
      ('no profile', pg_temp.fx('stranger_auth'))
    ) v(label, auth_id)
  loop
    perform pg_temp.expect_rows(format('revoke-refused: a %s', caller.label), caller.auth_id,
      pg_temp.revoke_sql(target), 0);
  end loop;
  perform pg_temp.expect_error_as('revoke-refused: signed out', null, pg_temp.revoke_sql(target));
  assert (pg_temp.invitation('created')).status = 'pending', '[revoke-refused] the link is still pending';
end
$$;

-- -----------------------------------------------------------------------------
-- [max-uses] A link the admin made for 3 people lets in exactly 3: the
-- fourth person is refused and nothing changes. Nobody can raise the use
-- count or the limit through the API.
-- -----------------------------------------------------------------------------
do $$
declare
  token constant text := (pg_temp.invitation('created')).token;
  guest integer;
  outcome text;
  used public.invitations;
  users_before bigint;
begin
  for guest in 1..3 loop
    outcome := pg_temp.claim_as(pg_temp.new_auth_user(format('t021-guest%s@example.test', guest)), token);
    assert outcome = 'created', format('[max-uses] guest %s of 3: expected created, got %s', guest, outcome);
  end loop;
  used := pg_temp.invitation('created');
  assert used.use_count = 3 and used.status = 'accepted' and used.accepted_at is not null,
    format('[max-uses] after 3 uses: use_count %s, status %s', used.use_count, used.status);

  users_before := (select count(*) from public.users);
  outcome := pg_temp.claim_as(pg_temp.new_auth_user('t021-guest4@example.test'), token);
  assert outcome = 'not_invited', format('[max-uses] the fourth person: expected not_invited, got %s', outcome);
  assert (select count(*) from public.users) = users_before, '[max-uses] no profile for the fourth person';
  assert (pg_temp.invitation('created')).use_count = 3, '[max-uses] the use count stays at 3';

  perform pg_temp.expect_error_as('max-uses: the admin cannot reset the use count', pg_temp.fx('admin_auth'),
    format('update public.invitations set use_count = 0 where id = %L', pg_temp.fx('created')));
  perform pg_temp.expect_error_as('max-uses: the admin cannot raise the limit', pg_temp.fx('admin_auth'),
    format('update public.invitations set max_uses = 10 where id = %L', pg_temp.fx('created')));
  perform pg_temp.expect_error_as('max-uses: a link for nobody is refused', pg_temp.fx('admin_auth'),
    $q$insert into public.invitations (type, max_uses) values ('link', 0)$q$, '23514');
  perform pg_temp.expect_error_as('max-uses: an email invitation is for one person', pg_temp.fx('admin_auth'),
    $q$insert into public.invitations (type, email, max_uses) values ('email', 't021-two@example.test', 2)$q$, '23514');
end
$$;

-- -----------------------------------------------------------------------------
-- [owner] The trigger limits API callers only. Database functions that run
-- as the table owner keep their own rules: claim_membership (above) marks
-- links accepted, and removing a user (ISSUE-024) may revoke an accepted
-- invitation (ADR-010). Checked here as the owner directly.
-- -----------------------------------------------------------------------------
savepoint owner_checks;
do $$
begin
  update public.invitations set status = 'revoked', revoked_at = now() where id = pg_temp.fx('link_used_up');
  assert (pg_temp.invitation('link_used_up')).status = 'revoked',
    '[owner] the table owner can still revoke an accepted invitation';
end
$$;
rollback to savepoint owner_checks;

-- -----------------------------------------------------------------------------
-- [non-responders] The panel reads guests through admin_list_users(), with
-- the columns its non-responder filter needs. Members can't.
-- -----------------------------------------------------------------------------
do $$
declare
  panel_select constant text := 'select id, name, email, rsvp, is_active, registered_at from public.admin_list_users()';
begin
  assert pg_temp.value_as(pg_temp.fx('admin_auth'),
           format('select rsvp || %L || email || %L || is_active from (%s) u where u.id = %L',
                  '|', '|', panel_select, pg_temp.fx('silent')))
         = 'no_response|t021-silent@example.test|true',
    '[non-responders] the admin sees a guest''s RSVP, email and whether they''re active';
  assert pg_temp.value_as(pg_temp.fx('admin_auth'),
           format('select rsvp from (%s) u where u.id = %L', panel_select, pg_temp.fx('answered'))) = 'attending',
    '[non-responders] and a guest who has answered';
  perform pg_temp.expect_error_as('non-responders: a member is refused', pg_temp.fx('member_auth'), panel_select);
  perform pg_temp.expect_error_as('non-responders: signed out is refused', null, panel_select);
end
$$;

rollback;
