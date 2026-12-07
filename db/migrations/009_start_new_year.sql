-- =============================================================================
-- db/migrations/009_start_new_year.sql: start_new_year(), the function behind
-- the admin's New Year panel (ISSUE-028, ADR-045; SPEC.md § Yearly
-- Lifecycle; ADR-008).
--
-- HOW TO APPLY
--   After 008_email_invitations.sql (it needs 001, 002 and 005; the rest is
--   the order they were written in).
--   Supabase dashboard → SQL Editor → New query → paste this whole file →
--   Run. It runs in one transaction and is safe to re-run. Applying it
--   changes no data: it only adds the function. Check it on dev with
--   tests/db/test_028_new_year.sql, which also changes nothing (it rolls
--   back).
--
-- WHAT "START NEW YEAR" IS (ADR-008)
--   Every year-scoped row (messages, country_claims, invitations) carries an
--   event_year, and "this year" is current_event_year(): the newest
--   event_settings row's year. So starting a year is mostly adding its
--   event_settings row. From that moment:
--     * the board, the meeples, the country claims and the activity feed
--       show nothing from earlier years: RLS (002_rls.sql) and the
--       activity_feed view (004_activity_feed.sql) read only the current
--       year. Earlier rows stay in the database, untouched: that's the
--       archive, reachable only from the Supabase dashboard (SPEC: not
--       browsable in the app);
--     * last year's pending invitations stop working, because
--       claim_membership() accepts only this year's (005_membership.sql,
--       steps 3 and 4). Nothing needs changing for that: this file leaves
--       claim_membership alone. The invitations keep their status, so the
--       record of who was invited and who joined stays as it was;
--     * new messages, claims and invitations get the new year from their
--       column defaults.
--   The one other thing a new year needs is a fresh start for every
--   profile: no country, no flag, and RSVP back to "no response" (SPEC).
--   That's an UPDATE of every profile, which no API role may make (the
--   admin may edit name, country, flag and RSVP one person at a time, and
--   nobody may write event_settings and users in one request).
--
-- WHY THIS IS ONE FUNCTION
--   The two steps must happen together or not at all (ISSUE-003's note). A
--   new year with last year's countries still on everyone, or everyone reset
--   with no new year, would each be a mess to repair by hand. A function
--   runs inside one transaction, so if anything fails part-way, everything
--   it did is undone. It has no exception handler on purpose: an error
--   anywhere must abort the whole call, never be caught and carried past.
--   It runs as the table owner (SECURITY DEFINER), with an empty
--   search_path so every name is schema-qualified, and checks for an active
--   admin itself, like the other admin functions (007, 008). Running as the
--   owner also makes "every profile" mean every profile: under Row Level
--   Security an UPDATE silently skips rows the caller can't see, so a
--   caller's-rights version would quietly miss anyone a future policy hid
--   from the admin.
--
-- WHAT IT DOES: start_new_year(new_year, event_date, theme_title, theme_desc)
--   1. Refuses anyone but an active admin (42501).
--   2. Takes a transaction-level advisory lock, so two calls (two admin
--      tabs) run one after the other, then reads current_event_year().
--   3. Refuses a new year that isn't after the current one (22023). Years
--      only go forward: the archive is "every year but the newest", so an
--      earlier year would hide nothing and bring nothing back, and the same
--      year again would be a second press.
--   4. Inserts the new year's event_settings row. The title and description
--      are trimmed (white space of any kind, as JavaScript's trim() does);
--      a missing description is ''. The table's own checks then apply: a
--      date is required (23502), the title isn't blank and is at most 100
--      characters, the description at most 1,000 (23514). Same rules as
--      the Theme panel (ADR-038).
--   5. Clears every profile's country and flag_url and sets rsvp to
--      'no_response': active and removed people, the admin included. Only
--      rows that need it are written. Nothing else about a profile changes:
--      name, email, role, active status, sign-in link (auth_user_id), the
--      invitation they joined with, and registered_at all stay, so
--      returning guests sign in as before and skip the registration form.
--      Clearing a country logs no claim: users_record_country_claim logs
--      only a change *to* a country (001_schema.sql).
--   6. Returns the new event_settings row.
--
-- WHAT IT DOESN'T DO
--   * Delete or move anything. Messages, likes, claims, invitations and the
--     old event_settings rows stay exactly as they were.
--   * Touch flag files. They stay in each member's storage folder as the
--     archive (ADR-018; ISSUE-004's note: a member or the admin can still
--     delete their own folder's files, so this archive is best-effort).
--     flags.js's "delete the previous file" step won't touch them, because
--     flag_url is null afterwards.
--   * Revoke last year's invitations. They're refused by year already, and
--     revoking would rewrite their history (revoked means the admin
--     cancelled it, ADR-009).
--   * Send any email. The Emails panel's RSVP follow-up then goes to every
--     active guest, because everyone is "no response" (ADR-043).
--   * Undo. There's no "end the year" or delete for event_settings through
--     the API. Recovering from a mistake is SQL in the dashboard (README §
--     Admin: New Year panel).
--
-- ERROR CODES, as PostgREST passes them to the browser:
--   42501  insufficient_privilege: not an active admin (signed out, a
--          member, a removed admin, a signed-in stranger)
--   22023  invalid_parameter_value: the new year is missing, or not after
--          the current year (including "already started")
--   23502  not_null_violation: no event date
--   23514  check_violation: a blank or over-long title, an over-long
--          description (the table's own checks)
-- =============================================================================

begin;

-- The parameter names are the keys the app sends (supabase-js rpc() passes
-- named arguments), and three match event_settings' columns, so inside the
-- body they're always written start_new_year.<name>.
create or replace function public.start_new_year(
  new_year integer,
  event_date date,
  theme_title text,
  theme_desc text default ''
)
returns public.event_settings
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  -- One lock for every call (step 2 in the header). Released at commit.
  lock_key constant bigint := hashtextextended('start_new_year', 0);
  -- Leading and trailing white space of any kind, as JavaScript's trim() removes it.
  surrounding_space constant text := '^[[:space:]]+|[[:space:]]+$';
  -- Where every RSVP starts each year (users.rsvp's default, 001_schema.sql).
  no_answer constant text := 'no_response';
  this_year integer;
  created public.event_settings;
begin
  if not public.is_admin() then
    raise exception 'start_new_year: only an active admin may start a new year'
      using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(lock_key);

  -- Read only once the lock is held. This function is VOLATILE, so this
  -- statement sees anything a call that held the lock before it committed:
  -- a second tab's press finds the year already moved on, and is refused.
  this_year := public.current_event_year();
  if start_new_year.new_year is null or start_new_year.new_year <= this_year then
    raise exception 'start_new_year: the new year must come after %, not %',
      this_year, coalesce(start_new_year.new_year::text, 'null')
      using errcode = '22023',
            hint = 'Years only go forward. If that year was just started (another tab, or a press whose answer was lost), reload to see it.';
  end if;

  -- The new year's row: from now on current_event_year() is new_year. The
  -- table's checks refuse a missing date or a bad title or description.
  insert into public.event_settings as s (year, event_date, theme_title, theme_desc)
  values (
    start_new_year.new_year,
    start_new_year.event_date,
    coalesce(regexp_replace(start_new_year.theme_title, surrounding_space, '', 'g'), ''),
    coalesce(regexp_replace(start_new_year.theme_desc, surrounding_space, '', 'g'), '')
  )
  returning s.* into created;

  -- A fresh start for every profile (step 5 in the header). The WHERE skips
  -- rows that are already clear, so they aren't rewritten.
  update public.users u
  set country = null,
      flag_url = null,
      rsvp = no_answer
  where u.country is not null
     or u.flag_url is not null
     or u.rsvp <> no_answer;

  return created;
end;
$$;

comment on function public.start_new_year(integer, date, text, text) is
  'Start New Year (ISSUE-028, ADR-045): in one transaction, adds the new year''s event_settings row (so '
  'current_event_year() moves to it and earlier years become the archive) and clears every profile''s country and '
  'flag and sets RSVP to no_response. Accounts, roles, active status and sign-in links are kept; nothing is deleted. '
  'Returns the new row. Admin only (42501). Raises 22023 for a year that isn''t after the current one, 23502 for no '
  'date, 23514 for a bad title or description.';

-- -----------------------------------------------------------------------------
-- Function privileges: Supabase (and Postgres, via PUBLIC) grant EXECUTE on
-- new functions to everyone. Take it back, then grant only signed-in callers;
-- the function checks for the admin itself.
-- -----------------------------------------------------------------------------

revoke execute on function public.start_new_year(integer, date, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.start_new_year(integer, date, text, text) to authenticated;

-- Ask PostgREST to reload its schema cache, so the new RPC is served now.
notify pgrst, 'reload schema';

commit;
