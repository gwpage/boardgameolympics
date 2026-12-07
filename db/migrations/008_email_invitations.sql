-- =============================================================================
-- db/migrations/008_email_invitations.sql: create_email_invitations(), the
-- function behind the Invitations panel's "Email invitations" form
-- (ISSUE-023, ADR-042; SPEC.md § Invitation Management; ADR-002, ADR-031).
--
-- HOW TO APPLY
--   After 006_invitation_revocation.sql and 007_admin_users.sql (it needs
--   neither, but that's the order they were written in).
--   Supabase dashboard → SQL Editor → New query → paste this whole file →
--   Run. It runs in one transaction and is safe to re-run. Check it on dev
--   with tests/db/test_023_email_invitations.sql.
--
-- WHY THIS IS A FUNCTION
--   The admin could already INSERT an email invitation (002_rls.sql grants
--   type, email and max_uses, ADR-037). But the form must skip people who
--   are already on the guest list, and only a SECURITY DEFINER function can
--   read users.email: the column grants hide it from every API role, the
--   admin included (ADR-015). So this function checks each address and
--   creates the invitations that are needed, in one call. It runs as the
--   table owner, with an empty search_path so every name is schema-qualified,
--   and checks for an active admin itself.
--
-- WHAT IT DOES: create_email_invitations(emails text[])
--   One answer row per entry, in the order given. Each address is trimmed and
--   lowercased, then:
--     invalid          not an address the table accepts (its
--                      invitations_email_format check: one @, no spaces, at
--                      most 254 characters), or null. Nothing is created; the
--                      entry comes back as given. The panel checks addresses
--                      before calling, so this is a backstop that keeps one
--                      bad entry from failing the whole batch.
--     registered       an active profile has the address, ignoring case.
--                      They're already in.
--     removed          a deactivated profile has it. An invitation couldn't
--                      let them in: claim_membership answers "deactivated"
--                      for that address (ADR-031). Bringing them back
--                      (ISSUE-024) is the way.
--     already_invited  a pending email invitation to the address, this year,
--                      with a use left: exactly the invitation
--                      claim_membership would accept (its step 3). The row
--                      carries that invitation, so the panel can email it
--                      again. Revoked invitations, used-up ones and last
--                      year's don't count, so those addresses are invited
--                      afresh.
--     created          a new pending email invitation. The database makes
--                      its token (ADR-009), as for any invitation. The row
--                      carries it.
--   The same address twice in one call gets one invitation: the second
--   entry finds the first's and comes back already_invited.
--
--   The row's other columns are the invitation's (the panel's
--   INVITATION_COLUMNS), so the panel can put it straight into its list;
--   they're null for invalid, registered and removed.
--
-- WHAT IT DOESN'T DO
--   * Send email. Sending needs the secret key, which lives only in the
--     invite-user Edge Function (ISSUE-022, ADR-029). The panel calls the
--     function for each created invitation, one at a time, and shows a
--     result for each (ADR-042). If a send fails, the invitation stays
--     pending, and the panel can send it again.
--   * Record whether an email went out. A pending invitation looks the same
--     either way; the panel's "Send again" covers that (ADR-042).
--   * Change any grant. The admin's plain INSERT stays, so test_003_rls.sql
--     is unchanged.
--
-- TWO ADMIN TABS AT ONCE
--   Calls are serialized by a transaction-level advisory lock, so two calls
--   with the same address can't both decide it isn't invited yet and create
--   two invitations. The lock is released at commit.
--
-- ERROR CODES, as PostgREST passes them to the browser:
--   42501  insufficient_privilege: not an active admin (signed out, a
--          member, a removed admin, a signed-in stranger)
-- =============================================================================

begin;

-- The parameter name is the key the app sends (supabase-js rpc() passes named
-- arguments: { emails }). RETURNS TABLE's column names are variables inside
-- the body too, and some match the tables' columns (email, id, status, …),
-- so every column below is written with its table's alias.
create or replace function public.create_email_invitations(emails text[])
returns table (
  outcome     text,
  email       text,
  id          uuid,
  type        text,
  token       text,
  status      text,
  max_uses    integer,
  use_count   integer,
  event_year  integer,
  created_at  timestamptz,
  accepted_at timestamptz,
  revoked_at  timestamptz
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  this_year constant integer := public.current_event_year();
  -- The table's own rule for an address (invitations_email_format, 001_schema.sql).
  address_pattern constant text := '^[^@[:space:]]+@[^@[:space:]]+$';
  max_address_length constant integer := 254;
  -- Leading and trailing white space of any kind, as JavaScript's trim() removes it.
  surrounding_space constant text := '^[[:space:]]+|[[:space:]]+$';
  -- One lock for every call (see TWO ADMIN TABS AT ONCE in the header).
  lock_key constant bigint := hashtextextended('create_email_invitations', 0);
  entry text;
  address text;
  profile_active boolean;
  invitation public.invitations;
begin
  if not public.is_admin() then
    raise exception 'create_email_invitations: only an active admin may invite people'
      using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(lock_key);

  foreach entry in array coalesce(create_email_invitations.emails, array[]::text[]) loop
    address := lower(regexp_replace(entry, surrounding_space, '', 'g'));

    if address is null or address !~ address_pattern or char_length(address) > max_address_length then
      return query select 'invalid'::text, entry,
        null::uuid, null::text, null::text, null::text, null::integer, null::integer, null::integer,
        null::timestamptz, null::timestamptz, null::timestamptz;
      continue;
    end if;

    -- On the guest list already, active or removed (users_email_lower_key
    -- makes the address unique ignoring case, so this is one row at most).
    select u.is_active into profile_active
    from public.users u
    where lower(u.email) = address;
    if found then
      return query select (case when profile_active then 'registered' else 'removed' end)::text, address,
        null::uuid, null::text, null::text, null::text, null::integer, null::integer, null::integer,
        null::timestamptz, null::timestamptz, null::timestamptz;
      continue;
    end if;

    -- Invited already: the invitation claim_membership would use (005_membership.sql, step 3).
    select i.* into invitation
    from public.invitations i
    where i.type = 'email'
      and lower(i.email) = address
      and i.status = 'pending'
      and i.use_count < i.max_uses
      and i.event_year = this_year
    order by i.created_at desc, i.id
    limit 1;
    if found then
      return query select 'already_invited'::text, address,
        invitation.id, invitation.type, invitation.token, invitation.status, invitation.max_uses,
        invitation.use_count, invitation.event_year, invitation.created_at, invitation.accepted_at,
        invitation.revoked_at;
      continue;
    end if;

    -- A new one. The column defaults make the token, the status (pending),
    -- one use and this year (001_schema.sql).
    insert into public.invitations as i (type, email)
    values ('email', address)
    returning i.* into invitation;
    return query select 'created'::text, address,
      invitation.id, invitation.type, invitation.token, invitation.status, invitation.max_uses,
      invitation.use_count, invitation.event_year, invitation.created_at, invitation.accepted_at,
      invitation.revoked_at;
  end loop;
end;
$$;

comment on function public.create_email_invitations(text[]) is
  'Email invitations (ISSUE-023, ADR-042): for each address, in order, creates a pending email invitation (created) '
  'unless an active profile has it (registered), a removed one has it (removed), or a pending email invitation to it '
  'this year exists (already_invited, with that invitation). Entries that aren''t addresses come back invalid. '
  'Returns the outcome, the trimmed lowercase address and the invitation''s columns. Sends nothing: the panel emails '
  'each one through the invite-user Edge Function. Admin only (42501). SECURITY DEFINER because only it can read '
  'users.email.';

-- -----------------------------------------------------------------------------
-- Function privileges: Supabase (and Postgres, via PUBLIC) grant EXECUTE on
-- new functions to everyone. Take it back, then grant only signed-in callers;
-- the function checks for the admin itself.
-- -----------------------------------------------------------------------------

revoke execute on function public.create_email_invitations(text[])
  from public, anon, authenticated, service_role;
grant execute on function public.create_email_invitations(text[]) to authenticated;

-- Ask PostgREST to reload its schema cache, so the new RPC is served now.
notify pgrst, 'reload schema';

commit;
