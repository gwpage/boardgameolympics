-- =============================================================================
-- db/migrations/006_invitation_revocation.sql: revoking an invitation through
-- the API means pending → revoked and nothing else
-- (ISSUE-021, ADR-037; SPEC.md § Invitation Management; ADR-009, ADR-015).
--
-- HOW TO APPLY
--   After 005_membership.sql: Supabase dashboard → SQL Editor → New query →
--   paste this whole file → Run. It runs in one transaction and is safe to
--   re-run. Check it on dev with tests/db/test_021_invitations.sql.
--
-- WHY THIS FILE EXISTS
--   The admin's Invitations panel revokes with a plain UPDATE of
--   invitations.status, which 002_rls.sql allows the admin (the column grant
--   is status and revoked_at). A column grant says which columns may change,
--   not from what to what, so on its own it would also let the API:
--     * revoke an invitation that's already used up (SPEC: only "an
--       unaccepted invitation or an unused invite link" can be revoked);
--     * bring a revoked invitation back to pending;
--     * mark one accepted, or reopen a used-up one, behind claim_membership's
--       back (it counts the uses: 005_membership.sql);
--     * set revoked_at to any time it likes.
--   The trigger below closes those. For a request through the API, the one
--   change allowed is pending → revoked, and the server's clock sets
--   revoked_at. Revoking twice changes nothing.
--
-- WHO IT APPLIES TO
--   Only the API roles, anon and authenticated: the same roles the GRANTs in
--   002_rls.sql restrict, and for the same reason (the publishable key is
--   public). It decides by current_user, the role making the change, which
--   is why its function is NOT security definer. Database functions that run
--   as the table owner are trusted with their own rules, exactly as they are
--   trusted past the column grants: claim_membership() marks links accepted,
--   and removing a user (ISSUE-024) may revoke an accepted invitation
--   (ADR-010). So may the SQL Editor and service_role.
--
-- WHAT IT DOESN'T DO
--   Creating invitations is unchanged: the admin INSERTs (type, email,
--   max_uses) and the column default makes the token (ADR-009). That is why
--   there's no create_link_invitation() function: the INSERT already is one
--   (ADR-037).
-- =============================================================================

begin;

-- Error codes, as PostgREST passes them to the browser:
--   55000  object_not_in_prerequisite_state: revoking an invitation that's
--          used up. The panel says so and reloads its list.
--   42501  insufficient_privilege: any other change of status, which the API
--          may never make (the same code a refused GRANT gives).
create or replace function public.guard_invitation_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- See WHO IT APPLIES TO in the header.
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if new.status = old.status then
    -- Nothing to do, and revoked_at isn't the API's to rewrite: revoking a
    -- revoked invitation again (a double click, a stale list) keeps the
    -- original time and changes nothing.
    return old;
  end if;

  if old.status = 'pending' and new.status = 'revoked' then
    new.revoked_at := now();
    return new;
  end if;

  if old.status = 'accepted' and new.status = 'revoked' then
    raise exception 'guard_invitation_update: invitation % is used up, so there is nothing to revoke', old.id
      using errcode = '55000',
            hint = 'Only a pending invitation can be revoked.';
  end if;

  raise exception 'guard_invitation_update: an invitation can only go from pending to revoked through the API, not from % to %',
    old.status, new.status
    using errcode = '42501';
end;
$$;

comment on function public.guard_invitation_update() is
  'BEFORE UPDATE trigger on invitations (ISSUE-021, ADR-037). For API callers (anon, authenticated) the only status '
  'change allowed is pending → revoked, with revoked_at set to now(); an unchanged status leaves the row as it was. '
  'Revoking a used-up invitation raises 55000; any other change raises 42501. Not SECURITY DEFINER: it decides by '
  'current_user, so functions running as the owner (claim_membership, user removal) keep their own rules.';

drop trigger if exists invitations_guard_api_update on public.invitations;
create trigger invitations_guard_api_update
  before update on public.invitations
  for each row execute function public.guard_invitation_update();

-- Function privileges: Supabase (and Postgres, via PUBLIC) grant EXECUTE on
-- new functions to everyone. A trigger function is run only by its trigger,
-- which needs no EXECUTE grant, so take it back from everyone (as 001 does
-- for its trigger functions).
revoke execute on function public.guard_invitation_update() from public, anon, authenticated;

commit;
