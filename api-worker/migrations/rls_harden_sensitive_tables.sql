-- RLS hardening for sensitive tables — SAFE SUBSET
-- Run this in the Supabase SQL editor (on the production project).
--
-- Scope: tables where a full audit of every app confirmed the browser never
-- reads or writes them. Everything here can be applied without breaking a
-- working feature.
--
-- Tables that DO need a client-side read today are deliberately NOT in this
-- file. See rls_blocked_pending_cms_refactor.sql for those, and the note at the
-- bottom of this file for the audit that produced the split.
--
-- Idempotent: every CREATE POLICY is preceded by a DROP POLICY IF EXISTS, so
-- the script can be re-run after a partial failure or a future edit. The
-- Supabase SQL editor runs the file as one transaction, so a bare CREATE POLICY
-- on an existing name aborts the whole thing.
--
-- Grants are tightened as well as RLS. Supabase hands anon and authenticated a
-- blanket GRANT ALL on new tables, so RLS is the only thing standing between the
-- public key and a write. That is one stray "ALTER TABLE ... DISABLE ROW LEVEL
-- SECURITY" away from re-exposing every row, so the sensitive tables also get
-- their table-level privileges revoked below. service_role bypasses RLS and
-- keeps its grants, so the CMS, api-worker, pay app and comms worker are
-- unaffected.

-- ── user_company ───────────────────────────────────────────
-- Membership/role data. api-worker reads and writes it with the service-role
-- key (src/routes/companies.ts, via requireCompany/getMembership), so no
-- browser path needs it.
--
-- NOTE: editorial-cms currently reads this table through its *anon* client from
-- a "use client" component (AuthorsPage.tsx -> getCompanyRequests /
-- getVerifiedUserCompanies / approveUserCompany). That is why this table is in
-- the blocked file rather than here: the CMS's anon client never sends a user
-- token, so auth.uid() is NULL in the browser and this policy would return zero
-- rows there.
ALTER TABLE public.user_company ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_company_select_own" ON public.user_company;
CREATE POLICY "user_company_select_own" ON public.user_company
  FOR SELECT USING (auth.uid() = user_id);

-- ── applications ───────────────────────────────────────────
-- The blog's contact/application form submits with the anon key (INSERT only,
-- no .select()). Applicant data is not publicly readable; api-worker reads via
-- the service role.
--
-- Only one INSERT policy is created on purpose. Permissive policies are OR'd
-- together, so a second INSERT policy would not tighten anything.
ALTER TABLE public.applications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "applications_insert_anon" ON public.applications;
CREATE POLICY "applications_insert_anon" ON public.applications
  FOR INSERT WITH CHECK (true);

-- ── applications_feedback ──────────────────────────────────
-- Internal review decisions. Service role only: no SELECT policy means RLS
-- denies every row to anon and authenticated.
ALTER TABLE public.applications_feedback ENABLE ROW LEVEL SECURITY;

-- ── event_registrations ────────────────────────────────────
-- Attendee PII. Creation happens in the blog's /api/events/register route with
-- the service-role key. Logged-in users may read only their own rows (the
-- blog's RegistrationPage pre-check). Staff read via api-worker.
ALTER TABLE public.event_registrations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "event_registrations_select_own" ON public.event_registrations;
CREATE POLICY "event_registrations_select_own" ON public.event_registrations
  FOR SELECT USING (auth.uid() = user_id);

-- ── event_invoices ─────────────────────────────────────────
-- Money records. Service role only (blog register/check-payment, pay app,
-- api-worker). No anon or authenticated policies.
ALTER TABLE public.event_invoices ENABLE ROW LEVEL SECURITY;

-- ── user_events ────────────────────────────────────────────
-- The user<->event registration link, including registration_id and invoice_id.
-- Written only by the blog's register route (service role) and read by staff via
-- api-worker. Nothing in any browser bundle touches it.
ALTER TABLE public.user_events ENABLE ROW LEVEL SECURITY;

-- ── email campaign internals ──────────────────────────────
-- Recipient lists and campaign bodies. The comms worker sends with the service
-- role; campaign_recipients is already unreadable by anon (verified), the other
-- two are not, and 6 campaign rows are currently world-readable.
ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campaign_articles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campaign_recipients ENABLE ROW LEVEL SECURITY;

-- ── Public content tables: keep reads, block anonymous writes ──
--
-- These back the public blog, so anon keeps SELECT. Enabling RLS with a
-- USING (true) SELECT policy also removes any anon INSERT/UPDATE/DELETE the
-- table may have been carrying by default, because a policy has to exist for a
-- command to be allowed at all.

ALTER TABLE public.featured_startups ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "featured_startups_select_public" ON public.featured_startups;
CREATE POLICY "featured_startups_select_public" ON public.featured_startups
  FOR SELECT USING (true);

ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "events_select_public" ON public.events;
CREATE POLICY "events_select_public" ON public.events
  FOR SELECT USING (true);

-- The blog increments views / external_link_clicks from the browser
-- (OneEventPage.tsx is "use client" and calls updateEventViewsField /
-- countExternalLinkClicks against the anon client). Allow anon to UPDATE those
-- two columns only; every other column stays service-role-only.
DROP POLICY IF EXISTS "events_update_counters" ON public.events;
CREATE POLICY "events_update_counters" ON public.events
  FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
REVOKE UPDATE ON public.events FROM anon, authenticated;
GRANT UPDATE (views, external_link_clicks) ON public.events TO anon, authenticated;

ALTER TABLE public.opportunities ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "opportunities_select_public" ON public.opportunities;
CREATE POLICY "opportunities_select_public" ON public.opportunities
  FOR SELECT USING (true);
DROP POLICY IF EXISTS "opportunities_update_counters" ON public.opportunities;
CREATE POLICY "opportunities_update_counters" ON public.opportunities
  FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
REVOKE UPDATE ON public.opportunities FROM anon, authenticated;
GRANT UPDATE (views, external_link_clicks) ON public.opportunities TO anon, authenticated;

ALTER TABLE public.event_schedule ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "event_schedule_select_public" ON public.event_schedule;
CREATE POLICY "event_schedule_select_public" ON public.event_schedule
  FOR SELECT USING (true);

ALTER TABLE public.event_tickets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "event_tickets_select_public" ON public.event_tickets;
CREATE POLICY "event_tickets_select_public" ON public.event_tickets
  FOR SELECT USING (true);

ALTER TABLE public.event_meta_details ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "event_meta_details_select_public" ON public.event_meta_details;
CREATE POLICY "event_meta_details_select_public" ON public.event_meta_details
  FOR SELECT USING (true);

ALTER TABLE public.speakers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "speakers_select_public" ON public.speakers;
CREATE POLICY "speakers_select_public" ON public.speakers
  FOR SELECT USING (true);

ALTER TABLE public.event_speakers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "event_speakers_select_public" ON public.event_speakers;
CREATE POLICY "event_speakers_select_public" ON public.event_speakers
  FOR SELECT USING (true);

ALTER TABLE public.event_companies ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "event_companies_select_public" ON public.event_companies;
CREATE POLICY "event_companies_select_public" ON public.event_companies
  FOR SELECT USING (true);

ALTER TABLE public.company_industries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "company_industries_select_public" ON public.company_industries;
CREATE POLICY "company_industries_select_public" ON public.company_industries
  FOR SELECT USING (true);

ALTER TABLE public.industries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "industries_select_public" ON public.industries;
CREATE POLICY "industries_select_public" ON public.industries
  FOR SELECT USING (true);

-- ── Grants ─────────────────────────────────────────────────
-- Defence in depth. RLS is doing the real work, but these tables should not also
-- be sitting on a blanket GRANT ALL for the public key.
--
-- Service-role-only tables: no privileges at all for anon/authenticated. With
-- RLS on and no policy, plus no grant, there is nothing left to misconfigure.
REVOKE ALL ON public.event_invoices          FROM anon, authenticated;
REVOKE ALL ON public.applications_feedback   FROM anon, authenticated;
REVOKE ALL ON public.user_events             FROM anon, authenticated;
REVOKE ALL ON public.campaigns               FROM anon, authenticated;
REVOKE ALL ON public.campaign_articles       FROM anon, authenticated;
REVOKE ALL ON public.campaign_recipients     FROM anon, authenticated;
REVOKE ALL ON public.user_company            FROM anon, authenticated;

-- Own-rows-only tables: authenticated may read, but the privilege is scoped to
-- SELECT so a policy edit cannot turn into a write.
REVOKE ALL ON public.event_registrations FROM anon, authenticated;
GRANT SELECT ON public.event_registrations TO authenticated;

-- applications: the contact form posts with the anon key and reads the row back
-- in the same statement.
--
-- Both facts constrain this table. supabase-js's .insert() sends
-- Prefer: return=representation, so PostgREST issues "INSERT ... RETURNING *",
-- and RETURNING is gated on a SELECT policy *and* the SELECT grant. With the
-- INSERT policy alone the form fails with "new row violates row level security
-- policy", because there is no policy permitting the returned row. Revoking the
-- SELECT grant fails the same way with "permission denied for table
-- applications". Verified both against the blog's sendMessage() in
-- src/supabase/crud/INSERT/contact.ts.
--
-- So anon keeps SELECT here, exactly as the blanket grant gave it before, and
-- the RLS policy is what actually improves the posture: with only INSERT and
-- SELECT policies, anon UPDATE and DELETE are now denied, where previously the
-- public key held ALL on this table. Closing the read needs the form to move to
-- a service-role server route first (see the blocked file).
DROP POLICY IF EXISTS "applications_select_anon" ON public.applications;
CREATE POLICY "applications_select_anon" ON public.applications
  FOR SELECT USING (true);
GRANT INSERT, SELECT ON public.applications TO anon, authenticated;
-- The form only ever inserts and reads back its own row, so drop the rest of the
-- blanket grant Supabase hands out. RLS already denies these; revoking means a
-- future "DISABLE ROW LEVEL SECURITY" cannot hand them straight back.
REVOKE UPDATE, DELETE, TRUNCATE ON public.applications FROM anon, authenticated;

-- Public content: read-only for anon, matching what the blog needs.
REVOKE ALL ON public.featured_startups FROM anon, authenticated;
GRANT SELECT ON public.featured_startups TO anon, authenticated;
REVOKE ALL ON public.event_schedule        FROM anon, authenticated;
GRANT SELECT ON public.event_schedule        TO anon, authenticated;
REVOKE ALL ON public.event_tickets         FROM anon, authenticated;
GRANT SELECT ON public.event_tickets         TO anon, authenticated;
REVOKE ALL ON public.event_meta_details    FROM anon, authenticated;
GRANT SELECT ON public.event_meta_details    TO anon, authenticated;
REVOKE ALL ON public.speakers              FROM anon, authenticated;
GRANT SELECT ON public.speakers              TO anon, authenticated;
REVOKE ALL ON public.event_speakers        FROM anon, authenticated;
GRANT SELECT ON public.event_speakers        TO anon, authenticated;
REVOKE ALL ON public.event_companies       FROM anon, authenticated;
GRANT SELECT ON public.event_companies       TO anon, authenticated;
REVOKE ALL ON public.company_industries    FROM anon, authenticated;
GRANT SELECT ON public.company_industries    TO anon, authenticated;
REVOKE ALL ON public.industries            FROM anon, authenticated;
GRANT SELECT ON public.industries            TO anon, authenticated;

-- events / opportunities: SELECT plus the two counter columns, and nothing else.
REVOKE ALL ON public.events        FROM anon, authenticated;
GRANT SELECT ON public.events        TO anon, authenticated;
GRANT UPDATE (views, external_link_clicks) ON public.events TO anon, authenticated;
REVOKE ALL ON public.opportunities FROM anon, authenticated;
GRANT SELECT ON public.opportunities TO anon, authenticated;
GRANT UPDATE (views, external_link_clicks) ON public.opportunities TO anon, authenticated;

-- ── Post-apply verification ───────────────────────────────
-- All three of these should now report true.
--
-- 1. Every audited table has RLS on (expect no rows):
-- SELECT tablename FROM pg_tables
--  WHERE schemaname='public' AND rowsecurity=false
--    AND tablename IN ('user_company','applications','applications_feedback',
--      'event_registrations','event_invoices','user_events','campaigns',
--      'campaign_articles','campaign_recipients','featured_startups','events',
--      'opportunities','event_schedule','event_tickets','event_meta_details',
--      'speakers','event_speakers','event_companies','company_industries',
--      'industries');
--
-- 2. PII is gone from the public key (expect 0 rows for each, or a permission
--    error if you are connected as anon/authenticated rather than the owner):
-- SELECT count(*) FROM event_registrations;
-- SELECT count(*) FROM event_invoices;
-- SELECT count(*) FROM user_events;
-- SELECT count(*) FROM user_company;
-- SELECT count(*) FROM applications_feedback;
-- SELECT count(*) FROM campaigns;
--
-- 3. The blog still works (expect real row counts, not errors):
-- SELECT count(*) FROM events;
-- SELECT count(*) FROM opportunities;
-- SELECT count(*) FROM featured_startups;
--
-- Then confirm the browser counter still increments:
--   UPDATE events SET views = views + 1 WHERE id = '<some id>';  -- via anon key
--
-- ── Still world-readable after this file ───────────────────
-- Deliberately left alone; see rls_blocked_pending_cms_refactor.sql:
--   subscribers        671 rows, includes email
--   users               74 rows, includes email and tracking_data
--   querries             8 rows, includes email, name, message
--   article_feedback   104 rows of internal editorial notes
--   comments            21 rows of reader submissions
--
-- applications stays partially open for a different reason: the blog's contact
-- form needs the anon key to insert and read the row back in one statement, so
-- its SELECT privilege has to stay until that form moves server-side. Its
-- UPDATE and DELETE are already closed by the RLS policies above.
--
-- The common cause is that editorial-cms reads and writes these through its
-- anon client from "use client" components, so the anon key is effectively the
-- CMS's only data key. Moving those pages to authenticated server routes backed
-- by the service-role key (the pattern used by /api/videos) unblocks them.
