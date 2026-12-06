-- =============================================================================
-- db/migrations/007_admin_users.sql: the admin's user management. Three RPCs:
-- admin_create_user(), admin_deactivate_user() and admin_reactivate_user()
-- (ISSUE-024, ADR-040; SPEC.md § User Management; ADR-010).
--
-- HOW TO APPLY
--   After 005_membership.sql (006_invitation_revocation.sql, from ISSUE-021,
--   may or may not be applied yet: this file works either way).
--   Supabase dashboard → SQL Editor → New query → paste this whole file →
--   Run. It runs in one transaction and is safe to re-run. Check it on dev
--   with tests/db/test_024_admin_users.sql.
--
-- WHY THESE ARE FUNCTIONS
--   The admin edits anyone's name, country, flag and RSVP with plain UPDATEs
--   (002_rls.sql allows it). Everything else about a profile is closed to the
--   API by column grants, the admin included, because the publishable key is
--   public: there's no INSERT on users, and no UPDATE of role, email,
--   is_active, deactivated_at, auth_user_id, invitation_id or registered_at.
--   These functions are the only ways through, and each checks for an active
--   admin itself. They run as the table owner (SECURITY DEFINER), with an
--   empty search_path so every name is schema-qualified.
--
-- WHAT EACH DOES
--   admin_create_user(name, email, country, rsvp) → the new users.id
--     "Register a user on their behalf" (SPEC). A profile with no login: it
--     links when that person first signs in with the address
--     (claim_membership's step 2, 005_membership.sql), and they go straight
--     to the dashboard, because registered_at is set: the admin filled in
--     the details. Name and email are required; country and RSVP are
--     optional. Inputs are trimmed; the table's checks then apply (23514),
--     and an address someone already has, ignoring case, is refused by
--     users_email_lower_key (23505), removed people included.
--
--   admin_deactivate_user(target_user_id) → the profile as it is now
--     "Remove a user" (SPEC; ADR-010, A4). Sets is_active and
--     deactivated_at, so the user fails is_member() at once and RLS gives
--     them nothing. Their messages, meeples and claims stay. Their profile
--     stays linked to their sign-in, so signing in says "deactivated" rather
--     than "not invited". The admin can't remove themselves (42501).
--     Removing someone already removed changes nothing.
--     "Frees up their invitation" (SPEC), the one recorded in invitation_id:
--       * an email invitation is revoked (ADR-010);
--       * a link gets the person's use back: one more person can join with
--         it, and a used-up link opens again. Revoking it instead would shut
--         out everyone else it was shared with (ADR-040).
--       * a revoked invitation is left as it is.
--
--   admin_reactivate_user(target_user_id) → the profile as it is now
--     Undoes a removal ("The admin can undo a removal by reactivating the
--     profile", ADR-010). It doesn't touch the invitation: a freed place may
--     already be someone else's, and the person needs no invitation to get
--     back in, because their profile is still theirs.
--
-- NOT HERE (ADR-040)
--   * Role changes. SPEC has one host, and nothing asks for a second admin,
--     so no function changes users.role: "an admin cannot demote themselves"
--     holds because no one can change a role through the API at all.
--   * Changing someone's email address.
--
-- ERROR CODES, as PostgREST passes them to the browser:
--   42501  insufficient_privilege: not an active admin, or removing yourself
--   P0002  no_data_found: no profile with that id
--   22023  invalid_parameter_value: an RSVP other than attending,
--          not_attending or no_response
--   23505  unique_violation: the address is taken
--   23514  check_violation: a blank or over-long name, a bad address, an
--          over-long country (the table's own checks)
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- admin_create_user(name, email, country, rsvp)
--
-- The parameter names are the keys the app sends (supabase-js rpc() passes
-- named arguments), and they match column names, so inside the function
-- they're always written admin_create_user.<name>.
-- -----------------------------------------------------------------------------
create or replace function public.admin_create_user(
  name text,
  email text,
  country text default null,
  rsvp text default 'no_response'
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  -- The RSVP when none is given: the same as the column default.
  no_answer constant text := 'no_response';
  chosen_rsvp constant text := coalesce(admin_create_user.rsvp, no_answer);
  new_id uuid;
begin
  if not public.is_admin() then
    raise exception 'admin_create_user: only an active admin may register someone'
      using errcode = '42501';
  end if;
  if chosen_rsvp not in ('attending', 'not_attending', no_answer) then
    raise exception 'admin_create_user: rsvp must be attending, not_attending or no_response, not %', chosen_rsvp
      using errcode = '22023';
  end if;

  -- auth_user_id and invitation_id stay null: no login yet, and no invitation
  -- used. registered_at is now: see WHAT EACH DOES in the header. The
  -- users_record_country_claim trigger logs a claim if a country is given.
  insert into public.users (name, email, country, rsvp, registered_at)
  values (
    coalesce(btrim(admin_create_user.name), ''),
    btrim(admin_create_user.email),
    nullif(btrim(admin_create_user.country), ''),
    chosen_rsvp,
    now()
  )
  returning id into new_id;

  return new_id;
end;
$$;

comment on function public.admin_create_user(text, text, text, text) is
  'Register a user on their behalf (ISSUE-024, ADR-040): creates an active guest profile with no login and no '
  'invitation, counted as registered, and returns its id. It links when that person signs in with the address '
  '(claim_membership). Admin only (42501). Raises 22023 for a bad RSVP, 23505 for an address someone already has '
  '(ignoring case), 23514 for a blank or over-long name, a bad address or an over-long country.';

-- -----------------------------------------------------------------------------
-- admin_deactivate_user(target_user_id)
-- -----------------------------------------------------------------------------
create or replace function public.admin_deactivate_user(target_user_id uuid)
returns public.users
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  target public.users;
  invitation public.invitations;
begin
  if not public.is_admin() then
    raise exception 'admin_deactivate_user: only an active admin may remove someone'
      using errcode = '42501';
  end if;
  if target_user_id = public.current_member_id() then
    raise exception 'admin_deactivate_user: an admin cannot remove themselves'
      using errcode = '42501',
            hint = 'Another admin would have to do it; there is no way to do it through the site.';
  end if;

  select u.* into target from public.users u where u.id = target_user_id for update;
  if not found then
    raise exception 'admin_deactivate_user: no user with id %', target_user_id
      using errcode = 'P0002';
  end if;
  if not target.is_active then
    -- Already removed: nothing more to do, and the first removal time stands.
    -- Its invitation was freed then; freeing it again would give a link a
    -- second use back.
    return target;
  end if;

  update public.users u
  set is_active = false,
      deactivated_at = now()
  where u.id = target.id
  returning u.* into target;

  -- Free their invitation (see WHAT EACH DOES in the header).
  if target.invitation_id is not null then
    select i.* into invitation from public.invitations i where i.id = target.invitation_id for update;
    if found and invitation.status <> 'revoked' then
      if invitation.type = 'email' then
        update public.invitations i
        set status = 'revoked',
            revoked_at = now()
        where i.id = invitation.id;
      elsif invitation.use_count > 0 then
        -- A link: give the use back. accepted only ever means "used up"
        -- (claim_membership), so with a use free it's pending again.
        update public.invitations i
        set use_count = i.use_count - 1,
            status = 'pending'
        where i.id = invitation.id;
      end if;
    end if;
  end if;

  return target;
end;
$$;

comment on function public.admin_deactivate_user(uuid) is
  'Remove a user (ISSUE-024, ADR-010, ADR-040): deactivates the profile, so RLS gives them nothing, and frees the '
  'invitation they joined with (an email invitation is revoked; a link gets the use back). Messages, meeples and '
  'claims stay. Returns the profile. Admin only, never on themselves (42501); P0002 for an unknown id. Removing '
  'someone already removed changes nothing.';

-- -----------------------------------------------------------------------------
-- admin_reactivate_user(target_user_id)
-- -----------------------------------------------------------------------------
create or replace function public.admin_reactivate_user(target_user_id uuid)
returns public.users
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  target public.users;
begin
  if not public.is_admin() then
    raise exception 'admin_reactivate_user: only an active admin may bring someone back'
      using errcode = '42501';
  end if;

  update public.users u
  set is_active = true,
      deactivated_at = null
  where u.id = target_user_id
  returning u.* into target;
  if not found then
    raise exception 'admin_reactivate_user: no user with id %', target_user_id
      using errcode = 'P0002';
  end if;

  return target;
end;
$$;

comment on function public.admin_reactivate_user(uuid) is
  'Undo a removal (ISSUE-024, ADR-010, ADR-040): reactivates the profile and returns it. The invitation is left as '
  'it is. Admin only (42501); P0002 for an unknown id. Bringing back someone active changes nothing.';

-- -----------------------------------------------------------------------------
-- Function privileges: Supabase (and Postgres, via PUBLIC) grant EXECUTE on
-- new functions to everyone. Take it back, then grant only signed-in callers;
-- each function checks for the admin itself.
-- -----------------------------------------------------------------------------

revoke execute on function
  public.admin_create_user(text, text, text, text),
  public.admin_deactivate_user(uuid),
  public.admin_reactivate_user(uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  public.admin_create_user(text, text, text, text),
  public.admin_deactivate_user(uuid),
  public.admin_reactivate_user(uuid)
  to authenticated;

-- Ask PostgREST to reload its schema cache, so the new RPCs are served now.
notify pgrst, 'reload schema';

commit;
