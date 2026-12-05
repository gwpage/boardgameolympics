-- =============================================================================
-- db/migrations/005_membership.sql: who gets in. users.registered_at and two
-- RPCs, claim_membership() and complete_registration()
-- (ISSUE-012, ADR-031; SPEC.md § Invitation-Only Access, § RSVP Flow).
--
-- HOW TO APPLY
--   After 004_activity_feed.sql: Supabase dashboard → SQL Editor → New query →
--   paste this whole file → Run. It runs in one transaction and is safe to
--   re-run. Check it on dev with tests/db/test_012_claim_membership.sql.
--
-- WHY THIS FILE MATTERS
--   Anyone can make a Supabase Auth account: OAuth always creates one, and
--   anyone can call the Auth API directly. An account alone gets nothing,
--   because every policy asks for a linked, active profile (is_member(),
--   002_rls.sql). claim_membership() is the only thing that links an account
--   to a profile or creates one, so this is where invitation-only access is
--   actually enforced.
--
-- THE FLOW
--   1. After every sign-in the app calls claim_membership(invite_token), with
--      the token from the invite link if it has one. The answer says whether
--      the person is a member, still has the registration form to fill in,
--      isn't invited, or has been removed.
--   2. A new member fills in the form (name, RSVP, optional country), which
--      calls complete_registration(). That stamps registered_at, and the next
--      claim says they're registered, so the app shows the dashboard.
--
-- registered_at
--   When the person sent the registration form. Empty only for profiles that
--   claim_membership() created and whose owner hasn't sent the form yet, so
--   the form keeps appearing until it's done, even after a reload. Any other
--   profile (seeded, created by the admin, or here before this migration)
--   counts as registered: someone already filled in its details.
--   Members can't read or write it (no column grant). The admin sees it
--   through admin_list_users(), which returns every column.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- users.registered_at
-- -----------------------------------------------------------------------------

-- Profiles that exist before this column does are all registered, so their
-- registered_at is backfilled from created_at. Only when the column is first
-- added: on a re-run, an empty registered_at means "hasn't sent the form" and
-- must stay empty.
do $$
begin
  if not exists (
    select 1
    from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = 'users' and c.column_name = 'registered_at'
  ) then
    alter table public.users add column registered_at timestamptz;
    update public.users set registered_at = created_at;
  end if;
end
$$;

-- New profiles count as registered unless whoever creates them says otherwise.
-- Only claim_membership() does, because only its profiles skip the form so far.
alter table public.users alter column registered_at set default now();

comment on column public.users.registered_at is
  'Addition (ISSUE-012, ADR-031): when the owner sent the registration form. Null only for a profile that '
  'claim_membership() created and whose owner hasn''t sent the form yet; the app shows the form until it is set. '
  'Defaults to now(), so seeded and admin-created profiles count as registered. Not readable by members.';

-- -----------------------------------------------------------------------------
-- claim_membership(invite_token)
-- -----------------------------------------------------------------------------

-- Returns one row. outcome is one of:
--   existing     the profile already linked to this sign-in (active)
--   linked       an unlinked, active profile with the sign-in address, linked now
--   created      a new profile, from a pending email invitation to the sign-in
--                address or a pending link invitation with this token
--   not_invited  none of those. Nothing was created or changed
--   deactivated  the profile linked to this sign-in, or with its address, was
--                removed by the admin. Nothing was linked
-- id, name and role are the profile's, and registered says whether its owner
-- has sent the registration form. All four are null for not_invited and
-- deactivated, so a refusal reveals nothing about anyone's profile.
--
-- Rules that keep it safe (ADR-031):
--   * Steps that use the address need it confirmed (email_confirmed_at). With
--     "Confirm email" on, as SETUP_SUPABASE.md Step 4 requires, Supabase never
--     gives an unconfirmed address a session anyway, so this is a backstop.
--     The real protection is that setting: with it off, Supabase confirms
--     every new address without checking it, and anyone could sign up under a
--     seeded guest's address and be linked to their profile.
--   * A deactivated profile wins over any invitation: re-admitting someone is
--     the admin's call (reactivation, ISSUE-024), not a new invitation's.
--   * An email invitation is for its address only. Its token, used by someone
--     signed in with another address, does nothing.
--   * A profile linked to another account is never handed over.
--   * Invitations are locked (FOR UPDATE) while they're used, so two people
--     using a one-use link at the same moment can't both get in. Claims by
--     the same account are serialized by an advisory lock, so two tabs signing
--     in at once can't both create a profile.
create or replace function public.claim_membership(invite_token text default null)
returns table (outcome text, id uuid, name text, role text, registered boolean)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  caller_id constant uuid := auth.uid();
  this_year constant integer := public.current_event_year();
  -- The longest name users.name allows (users_name_check, 001_schema.sql).
  max_name_length constant integer := 100;
  caller_email text;
  email_confirmed boolean;
  provider_metadata jsonb;
  profile public.users;
  invitation public.invitations;
  new_name text;
begin
  if caller_id is null then
    raise exception 'claim_membership: only a signed-in user can claim a membership'
      using errcode = '42501';  -- insufficient_privilege, like a refused GRANT
  end if;

  -- One claim at a time per account (see the rules above). Held until commit.
  perform pg_advisory_xact_lock(hashtextextended('claim_membership:' || caller_id::text, 0));

  -- 1. The profile already linked to this sign-in.
  select u.* into profile from public.users u where u.auth_user_id = caller_id;
  if found then
    if not profile.is_active then
      return query select 'deactivated'::text, null::uuid, null::text, null::text, null::boolean;
      return;
    end if;
    return query select 'existing'::text, profile.id, profile.name, profile.role, profile.registered_at is not null;
    return;
  end if;

  select a.email, a.email_confirmed_at is not null, coalesce(a.raw_user_meta_data, '{}'::jsonb)
  into caller_email, email_confirmed, provider_metadata
  from auth.users a
  where a.id = caller_id;

  -- Every step from here trusts the address (see the rules above).
  if caller_email is null or not coalesce(email_confirmed, false) then
    return query select 'not_invited'::text, null::uuid, null::text, null::text, null::boolean;
    return;
  end if;

  -- 2. A profile with this address (seeded, or created by the admin).
  select u.* into profile
  from public.users u
  where lower(u.email) = lower(caller_email)
  for update;
  if found then
    if not profile.is_active then
      return query select 'deactivated'::text, null::uuid, null::text, null::text, null::boolean;
      return;
    end if;
    if profile.auth_user_id is not null then
      -- Linked to another account: an address changed in Auth after linking.
      -- Never hand a profile over; the admin can sort it out.
      return query select 'not_invited'::text, null::uuid, null::text, null::text, null::boolean;
      return;
    end if;
    update public.users u set auth_user_id = caller_id where u.id = profile.id
    returning u.* into profile;
    return query select 'linked'::text, profile.id, profile.name, profile.role, profile.registered_at is not null;
    return;
  end if;

  -- 3. A pending email invitation to this address, this year. If the admin
  -- invited the address twice, the newest invitation is the one used.
  select i.* into invitation
  from public.invitations i
  where i.type = 'email'
    and lower(i.email) = lower(caller_email)
    and i.status = 'pending'
    and i.use_count < i.max_uses
    and i.event_year = this_year
  order by i.created_at desc, i.id
  limit 1
  for update;

  -- 4. A pending link invitation with this token, this year.
  if not found and invite_token is not null then
    select i.* into invitation
    from public.invitations i
    where i.token = invite_token
      and i.type = 'link'
      and i.status = 'pending'
      and i.use_count < i.max_uses
      and i.event_year = this_year
    for update;
  end if;

  if invitation.id is null then
    return query select 'not_invited'::text, null::uuid, null::text, null::text, null::boolean;
    return;
  end if;

  -- The name the provider gave (Google and Facebook send full_name and name),
  -- or the address's local part (a magic link sends none). The registration
  -- form shows it for the person to correct. Trimmed and cut to fit, because
  -- the metadata is whatever the provider, or the person, put there.
  new_name := left(coalesce(
    nullif(btrim(provider_metadata ->> 'full_name'), ''),
    nullif(btrim(provider_metadata ->> 'name'), ''),
    split_part(caller_email, '@', 1)
  ), max_name_length);

  insert into public.users (auth_user_id, name, email, invitation_id, registered_at)
  values (caller_id, new_name, caller_email, invitation.id, null)
  returning * into profile;

  update public.invitations i
  set use_count = i.use_count + 1,
      status = case when i.use_count + 1 >= i.max_uses then 'accepted' else i.status end,
      accepted_at = coalesce(i.accepted_at, now())
  where i.id = invitation.id;

  return query select 'created'::text, profile.id, profile.name, profile.role, false;
end;
$$;

comment on function public.claim_membership(text) is
  'Called by the app after every sign-in (ISSUE-012, ADR-031). Returns (outcome, id, name, role, registered): the '
  'linked profile (existing), an unlinked profile with the sign-in address now linked (linked), a new profile from a '
  'pending email invitation to that address or a pending link invitation with invite_token (created), or '
  'not_invited / deactivated with no details. The only way an account becomes a member. SECURITY DEFINER because '
  'members can''t insert users, link auth_user_id or count invitation uses. Raises 42501 when signed out.';

-- -----------------------------------------------------------------------------
-- complete_registration(name, rsvp, country)
-- -----------------------------------------------------------------------------

-- Saves the registration form to the caller's own profile and stamps
-- registered_at (only the first time). The parameter names are the keys the
-- app sends ({ name, rsvp, country }), so the body refers to them as
-- complete_registration.<name>.
--   name     required. Trimmed; the table's check refuses blank or > 100 (23514).
--   rsvp     'attending' or 'not_attending'. The form's whole point is that
--            choice, so 'no_response' is refused here (22023).
--   country  optional. Trimmed, and blank means none; > 100 is refused (23514).
--            A new country is logged as a claim by the users trigger.
-- Raises 42501 unless the caller has an active, linked profile.
create or replace function public.complete_registration(name text, rsvp text, country text default null)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  member_id constant uuid := public.current_member_id();
begin
  if member_id is null then
    raise exception 'complete_registration: only an active member can register'
      using errcode = '42501';
  end if;
  if complete_registration.rsvp is null or complete_registration.rsvp not in ('attending', 'not_attending') then
    raise exception 'complete_registration: rsvp must be attending or not_attending, not %',
      coalesce(complete_registration.rsvp, 'null')
      using errcode = '22023';  -- invalid_parameter_value
  end if;

  update public.users u
  set name = coalesce(btrim(complete_registration.name), ''),
      rsvp = complete_registration.rsvp,
      country = nullif(btrim(complete_registration.country), ''),
      registered_at = coalesce(u.registered_at, now())
  where u.id = member_id;
end;
$$;

comment on function public.complete_registration(text, text, text) is
  'The registration form (ISSUE-012, ADR-031): saves name, RSVP (attending or not_attending) and an optional country '
  'to the caller''s own profile and stamps registered_at the first time. Raises 42501 for non-members, 22023 for any '
  'other RSVP, and 23514 (the table''s checks) for a blank name or an over-long name or country.';

-- -----------------------------------------------------------------------------
-- Function privileges: Supabase (and Postgres, via PUBLIC) grant EXECUTE on
-- new functions to everyone. Take it back, then grant only what's needed.
-- -----------------------------------------------------------------------------

revoke execute on function public.claim_membership(text), public.complete_registration(text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_membership(text), public.complete_registration(text, text, text)
  to authenticated;

-- Ask PostgREST to reload its schema cache, so the new RPCs are served now.
notify pgrst, 'reload schema';

commit;
