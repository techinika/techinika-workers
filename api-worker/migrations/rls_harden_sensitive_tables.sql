-- RLS hardening for sensitive + content tables
-- Run this in the Supabase SQL editor (on the production project).
--
-- Scope:
--  * Locks PII/money tables (event_registrations, event_invoices, applications,
--    applications_feedback, user_company) against the anonymous key.
--  * Blocks anonymous writes to public content tables while keeping public reads.
--  * Preserves the blog's anonymous view/click counters via column-level grants
--    on events and opportunities (views, external_link_clicks only).
--
-- Design notes:
--  * api-worker, editorial-cms, the pay app, and the blog's event server routes
--    (register, check-payment) all use the service-role key, which bypasses RLS.
--  * auth.uid() is the app's registered user id (same namespace as authors.id).

-- ── user_company ───────────────────────────────────────────
-- Membership/role data. No anonymous access. Authenticated users may read only
-- their own memberships; all writes go through api-worker (service role).
ALTER TABLE public.user_company ENABLE ROW LEVEL SECURITY;

CREATE POLICY "user_company_select_own" ON public.user_company
  FOR SELECT USING (auth.uid() = user_id);

-- ── applications ───────────────────────────────────────────
-- The blog submits applications with the anon key (INSERT only, no .select()).
-- Applicant data is not publicly readable; api-worker reads via service role.
ALTER TABLE public.applications ENABLE ROW LEVEL SECURITY;

CREATE POLICY "applications_insert_anon" ON public.applications
  FOR INSERT WITH CHECK (true);

CREATE POLICY "applications_insert_auth" ON public.applications
  FOR INSERT WITH CHECK (auth.uid() IS NOT NULL);

-- ── applications_feedback ──────────────────────────────────
-- Internal review decisions. Service role only.
ALTER TABLE public.applications_feedback ENABLE ROW LEVEL SECURITY;

-- ── event_registrations ────────────────────────────────────
-- Attendee PII. Registration creation happens in the blog's /api/events/register
-- route (service role). Logged-in users may only read their own registrations
-- (the blog's RegistrationPage pre-check uses the Supabase session).
-- Staff read via api-worker (service role).
ALTER TABLE public.event_registrations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "event_registrations_select_own" ON public.event_registrations
  FOR SELECT USING (auth.uid() = user_id);

-- ── event_invoices ─────────────────────────────────────────
-- Money records. Service role only (blog register/check-payment, pay app,
-- api-worker). No anonymous or authenticated policies.
ALTER TABLE public.event_invoices ENABLE ROW LEVEL SECURITY;

-- ── Public content tables: keep reads, block anonymous writes ──

ALTER TABLE public.featured_startups ENABLE ROW LEVEL SECURITY;
CREATE POLICY "featured_startups_select_public" ON public.featured_startups
  FOR SELECT USING (true);

ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "events_select_public" ON public.events
  FOR SELECT USING (true);
-- The blog increments views / external_link_clicks from the browser. Allow anon
-- to UPDATE those two columns only; all other columns stay service-role-only.
CREATE POLICY "events_update_counters" ON public.events
  FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
REVOKE UPDATE ON public.events FROM anon, authenticated;
GRANT UPDATE (views, external_link_clicks) ON public.events TO anon, authenticated;

ALTER TABLE public.opportunities ENABLE ROW LEVEL SECURITY;
CREATE POLICY "opportunities_select_public" ON public.opportunities
  FOR SELECT USING (true);
CREATE POLICY "opportunities_update_counters" ON public.opportunities
  FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
REVOKE UPDATE ON public.opportunities FROM anon, authenticated;
GRANT UPDATE (views, external_link_clicks) ON public.opportunities TO anon, authenticated;

ALTER TABLE public.event_schedule ENABLE ROW LEVEL SECURITY;
CREATE POLICY "event_schedule_select_public" ON public.event_schedule
  FOR SELECT USING (true);

ALTER TABLE public.event_tickets ENABLE ROW LEVEL SECURITY;
CREATE POLICY "event_tickets_select_public" ON public.event_tickets
  FOR SELECT USING (true);

ALTER TABLE public.event_meta_details ENABLE ROW LEVEL SECURITY;
CREATE POLICY "event_meta_details_select_public" ON public.event_meta_details
  FOR SELECT USING (true);

ALTER TABLE public.speakers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "speakers_select_public" ON public.speakers
  FOR SELECT USING (true);

ALTER TABLE public.event_speakers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "event_speakers_select_public" ON public.event_speakers
  FOR SELECT USING (true);

ALTER TABLE public.event_companies ENABLE ROW LEVEL SECURITY;
CREATE POLICY "event_companies_select_public" ON public.event_companies
  FOR SELECT USING (true);

ALTER TABLE public.company_industries ENABLE ROW LEVEL SECURITY;
CREATE POLICY "company_industries_select_public" ON public.company_industries
  FOR SELECT USING (true);

ALTER TABLE public.industries ENABLE ROW LEVEL SECURITY;
CREATE POLICY "industries_select_public" ON public.industries
  FOR SELECT USING (true);

-- ── Post-apply check (expect 0 rows) ───────────────────────
-- SELECT tablename FROM pg_tables
-- WHERE schemaname='public' AND rowsecurity=false AND tablename IN
-- ('user_company','applications','applications_feedback','event_registrations',
--  'event_invoices','featured_startups','events','opportunities','event_schedule',
--  'event_tickets','event_meta_details','speakers','event_speakers',
--  'event_companies','company_industries','industries');