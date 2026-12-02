-- =============================================================================
-- db/migrations/004_activity_feed.sql: the activity_feed view
-- (ISSUE-018, ADR-028; SPEC.md § Activity Feed).
--
-- HOW TO APPLY
--   After 003_storage.sql: Supabase dashboard → SQL Editor → New query → paste
--   this whole file → Run. It runs in one transaction and is safe to re-run.
--   Check it on dev with tests/db/test_018_activity_feed.sql.
--
-- WHAT IT IS
--   One list of this year's country claims and messages, for the dashboard's
--   activity feed. The API reads it like a table: GET /rest/v1/activity_feed.
--
--     id               the claim's or message's own uuid. Both are random, so
--                      they never collide, and (occurred_at, id) is a stable
--                      position for paging (ADR-022).
--     kind             'claim' or 'message'
--     occurred_at      claimed_at or created_at
--     actor_name       who did it, or null if the caller can't see their
--                      profile (removed people; the app says "Former member")
--     actor_flag_url   their flag image, or null
--     country          claims: the country they claimed. Messages: null
--     message_preview  messages: the first 140 characters, with "…" if cut.
--                      Claims: null
--
-- SECURITY (ADR-017)
--   security_invoker = true: the view reads the tables as the caller, so their
--   grants and RLS policies apply. Without it, a view runs as its owner and
--   would show every row to anyone who may select from it. Signed-in strangers
--   and deactivated people therefore see no rows, and anon has no privilege.
--
-- NO ORDER BY HERE
--   The app asks for `occurred_at desc, id desc` itself, page by page. The
--   explicit year filter lets each half use its (event_year, <time>, id)
--   index. RLS filters by year as well.
-- =============================================================================

begin;

create or replace view public.activity_feed
with (security_invoker = true)
as
select
  c.id,
  'claim'::text as kind,
  c.claimed_at as occurred_at,
  u.name as actor_name,
  u.flag_url as actor_flag_url,
  c.country,
  null::text as message_preview
from public.country_claims c
-- LEFT: members can't see removed people's profiles, and an inner join would drop their items.
left join public.users u on u.id = c.user_id
where c.event_year = (select public.current_event_year())
union all
select
  m.id,
  'message'::text,
  m.created_at,
  u.name,
  u.flag_url,
  null::text,
  case when char_length(m.text) > 140 then left(m.text, 140) || '…' else m.text end
from public.messages m
left join public.users u on u.id = m.user_id
where m.event_year = (select public.current_event_year());

comment on view public.activity_feed is
  'The dashboard''s activity feed: this year''s country claims and messages in one list. security_invoker, so the '
  'caller''s RLS applies. Order by occurred_at desc, id desc. actor_name is null for people the caller can''t see '
  '(removed members). ISSUE-018, ADR-028.';

-- Same rule as 002_rls.sql: revoke whatever Supabase's defaults gave, then
-- grant exactly what's needed. Nobody writes through the view.
revoke all on table public.activity_feed from public, anon, authenticated, service_role;
grant select on table public.activity_feed to authenticated;

-- Ask PostgREST to reload its schema cache, so the new view is served now.
notify pgrst, 'reload schema';

commit;
