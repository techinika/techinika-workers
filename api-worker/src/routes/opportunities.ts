import { Env } from "../env";
import {
  jsonResp,
  supabaseHeaders,
  supabaseGet,
  supabaseInsert,
  supabaseInsertBatch,
  supabaseUpdate,
  supabaseDelete,
  supabaseCount,
} from "../supabase";
import { requireCompany, requireUser, OPPORTUNITY_ROLES, COMPANY_ROLES, MembershipOutcome } from "../authz";
import {
  asString,
  clampInt,
  isSafeId,
  isValidApplicationLink,
  normalizeCompanyContactFields,
  normalizeOpportunityStatus,
  normalizeTags,
  parseDateValue,
} from "../validation";
import {
  APPLICATION_STATUSES,
  canonicalApplicationStatus,
  emptyApplicationStatusCounts,
  feedbackTime,
} from "../statuses";

// ── Opportunity authorization helper ────────────────────────

async function authorizeOpportunity(request: Request, env: Env, origin: string | null, oppId: string, roles = OPPORTUNITY_ROLES): Promise<MembershipOutcome> {
  const oppRes = await supabaseGet(env, "opportunities", `id=eq.${oppId}&select=company_id&limit=1`);
  if (!oppRes.ok) return { ok: false, response: jsonResp({ error: "Opportunity not found" }, 404, origin) };
  const opps = await oppRes.json() as { company_id?: string }[];
  const companyId = opps[0]?.company_id;
  if (!companyId) return { ok: false, response: jsonResp({ error: "Opportunity not found" }, 404, origin) };
  return requireCompany(request, env, origin, companyId, roles);
}

// ── Opportunities CRUD ──────────────────────────────────────

const OPPORTUNITY_APPLICATION_METHODS = ["dashboard", "email"] as const;

function deriveApplicationType(value: unknown): string | null {
  const link = asString(value);
  if (!link) return null;
  return link === "apply" ? "internal" : "external";
}

function normalizeOpportunityBody(
  body: Record<string, unknown>,
  isCreate: boolean,
  origin: string | null,
  existingApplicationLink?: unknown,
): Response | null {
  if ("status" in body) {
    if (isCreate && (body.status === null || body.status === undefined || body.status === "")) {
      body.status = "Draft";
    } else {
      const status = normalizeOpportunityStatus(body.status);
      if (!status) return jsonResp({ error: "Invalid status" }, 400, origin);
      body.status = status;
    }
  }

  if ("application_link" in body) {
    if (body.application_link === "") body.application_link = null;
    if (!isValidApplicationLink(body.application_link)) {
      return jsonResp({ error: "application_link must be 'apply' or a valid http(s) URL" }, 400, origin);
    }
  }

  if ("application_method" in body) {
    const method = asString(body.application_method)?.toLowerCase() || null;
    if (method && !(OPPORTUNITY_APPLICATION_METHODS as readonly string[]).includes(method)) {
      return jsonResp({ error: "Invalid application_method" }, 400, origin);
    }
    body.application_method = method;
  }

  if (isCreate || "application_link" in body || "application_type" in body) {
    body.application_type = deriveApplicationType(
      "application_link" in body ? body.application_link : existingApplicationLink,
    );
  }

  if ("expires_at" in body) {
    if (body.expires_at === "") {
      body.expires_at = null;
    } else if (body.expires_at !== null && body.expires_at !== undefined && parseDateValue(body.expires_at) === null) {
      return jsonResp({ error: "Invalid expires_at" }, 400, origin);
    }
  }

  for (const field of ["views", "external_link_clicks"] as const) {
    if (isCreate && (!(field in body) || body[field] === null || body[field] === undefined || body[field] === "")) {
      body[field] = 0;
    } else if (field in body && body[field] !== null && body[field] !== undefined) {
      const value = Number(body[field]);
      if (!Number.isInteger(value) || value < 0) return jsonResp({ error: `Invalid ${field}` }, 400, origin);
      body[field] = value;
    }
  }

  if ("featured" in body) {
    if (body.featured === "true") body.featured = true;
    else if (body.featured === "false") body.featured = false;
    else if (body.featured !== null && typeof body.featured !== "boolean") {
      return jsonResp({ error: "Invalid featured" }, 400, origin);
    }
  }

  for (const field of ["tags", "hints"] as const) {
    if (field in body) body[field] = normalizeTags(body[field]);
  }

  if ("kanban_wip_limits" in body && body.kanban_wip_limits !== null) {
    const value = body.kanban_wip_limits;
    if (typeof value !== "object" || Array.isArray(value)) {
      return jsonResp({ error: "Invalid kanban_wip_limits" }, 400, origin);
    }
    const limits: Record<string, number | null> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      if (raw === null || raw === "") {
        limits[key] = null;
        continue;
      }
      const count = Number(raw);
      if (!Number.isInteger(count) || count < 0) {
        return jsonResp({ error: "Invalid kanban_wip_limits" }, 400, origin);
      }
      limits[key] = count;
    }
    body.kanban_wip_limits = limits;
  }

  if ("kanban_triggers" in body && body.kanban_triggers !== null) {
    const value = body.kanban_triggers;
    if (typeof value !== "object" || Array.isArray(value)) {
      return jsonResp({ error: "Invalid kanban_triggers" }, 400, origin);
    }
  }

  return null;
}

export async function handleCreateOpportunity(request: Request, env: Env, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  const invalid = normalizeOpportunityBody(body, true, origin);
  if (invalid) return invalid;
  const res = await supabaseInsert(env, "opportunities", body);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 201, origin);
}

export async function handleUpdateOpportunity(request: Request, env: Env, oppId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  delete body?.company_id;

  let existingApplicationLink: unknown;
  if (!("application_link" in body) && "application_type" in body) {
    const existingRes = await supabaseGet(env, "opportunities", `id=eq.${oppId}&select=application_link&limit=1`);
    if (!existingRes.ok) return jsonResp({ error: await existingRes.text() }, 400, origin);
    const existing = await existingRes.json() as { application_link?: unknown }[];
    existingApplicationLink = existing[0]?.application_link;
  }

  const invalid = normalizeOpportunityBody(body, false, origin, existingApplicationLink);
  if (invalid) return invalid;
  const res = await supabaseUpdate(env, "opportunities", `id=eq.${oppId}`, { ...body, updated_at: new Date().toISOString() });
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 200, origin);
}

export async function handleDeleteOpportunity(env: Env, oppId: string, origin: string | null) {
  const res = await supabaseDelete(env, "opportunities", `id=eq.${oppId}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp({ success: true }, 200, origin);
}

// ── Opportunity with Stats ──────────────────────────────────

export async function handleGetOpportunityWithStats(env: Env, oppId: string, origin: string | null) {
  const oppRes = await supabaseGet(env, "opportunities", `id=eq.${oppId}&select=*`);
  if (!oppRes.ok) return jsonResp({ error: await oppRes.text() }, 400, origin);
  const opps = await oppRes.json() as Record<string, unknown>[];
  if (!opps[0]) return jsonResp({ error: "Not found" }, 404, origin);

  const totalApps = await supabaseCount(env, "applications", `opportunity_id=eq.${oppId}`);

  return jsonResp({ ...opps[0], total_apps: totalApps }, 200, origin);
}

// ── Applications ────────────────────────────────────────────

type FeedbackRow = {
  status?: string | null;
  created_at?: string | null;
};

type ApplicationSummaryRow = {
  id: string;
  name?: string | null;
  email?: string | null;
  location?: string | null;
  feedback?: FeedbackRow[] | null;
  application_feedback?: FeedbackRow[];
};

type ApplicationRow = {
  id: string;
  feedback?: FeedbackRow[] | null;
  application_feedback?: FeedbackRow[];
} & Record<string, unknown>;

const APPLICATION_PAGE_SIZE = 500;
const MAX_APPLICATIONS = 10000;

async function fetchApplicationSummaries(env: Env, oppId: string): Promise<ApplicationSummaryRow[]> {
  const rows: ApplicationSummaryRow[] = [];
  const select = "id,created_at,name,email,location,feedback:applications_feedback(status,created_at)";
  for (let offset = 0; offset < MAX_APPLICATIONS; offset += APPLICATION_PAGE_SIZE) {
    const res = await supabaseGet(
      env,
      "applications",
      `opportunity_id=eq.${oppId}&select=${encodeURIComponent(select)}&order=created_at.desc&feedback.order=created_at.desc&limit=${APPLICATION_PAGE_SIZE}&offset=${offset}`,
    );
    if (!res.ok) throw new Error(await res.text());
    const page = await res.json() as ApplicationSummaryRow[];
    rows.push(...page);
    if (page.length < APPLICATION_PAGE_SIZE) break;
  }
  return rows;
}

async function fetchApplicationDetails(env: Env, ids: string[]): Promise<ApplicationRow[]> {
  const rows: ApplicationRow[] = [];
  const select = "*, feedback:applications_feedback(*)";
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const res = await supabaseGet(
      env,
      "applications",
      `id=in.(${chunk.join(",")})&select=${encodeURIComponent(select)}&feedback.order=created_at.desc`,
    );
    if (!res.ok) throw new Error(await res.text());
    rows.push(...(await res.json() as ApplicationRow[]));
  }
  return rows;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export async function handleGetApplications(env: Env, oppId: string, url: URL, origin: string | null) {
  const all = url.searchParams.get("all") === "true";
  const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10) || 1);
  const limit = all ? 500 : clampInt(url.searchParams.get("limit"), 50, 1, 500);
  const status = asString(url.searchParams.get("status")) || "";
  const search = (asString(url.searchParams.get("search")) || "").toLowerCase();

  let summaries: ApplicationSummaryRow[];
  try {
    summaries = await fetchApplicationSummaries(env, oppId);
  } catch (error) {
    return jsonResp({ error: errorMessage(error, "Failed to load applications") }, 400, origin);
  }

  const applications = summaries.map(row => {
    const feedback = [...(row.feedback || [])].sort((a, b) => feedbackTime(b) - feedbackTime(a));
    return { ...row, feedback, application_feedback: feedback };
  });

  const status_counts = emptyApplicationStatusCounts(applications.length);
  for (const application of applications) {
    const current = canonicalApplicationStatus(application.application_feedback?.[0]?.status);
    if (current in status_counts) status_counts[current] += 1;
  }

  let filtered = applications;
  if (search) {
    filtered = filtered.filter(application =>
      [application.name, application.email, application.location].some(
        value => typeof value === "string" && value.toLowerCase().includes(search),
      ),
    );
  }
  if (status && status !== "all") {
    const target = canonicalApplicationStatus(status);
    filtered = filtered.filter(
      application => canonicalApplicationStatus(application.application_feedback?.[0]?.status) === target,
    );
  }

  const total = filtered.length;
  const offset = (page - 1) * limit;
  const pageSummaries = all ? filtered.slice(0, 500) : filtered.slice(offset, offset + limit);

  let details: ApplicationRow[] = [];
  if (pageSummaries.length) {
    try {
      details = await fetchApplicationDetails(env, pageSummaries.map(row => row.id));
    } catch (error) {
      return jsonResp({ error: errorMessage(error, "Failed to load application details") }, 400, origin);
    }
  }

  const byId = new Map(details.map(row => [row.id, row]));
  const data = pageSummaries.map(summary => {
    const detail = byId.get(summary.id) || summary;
    const feedback = [...(detail.feedback || [])].sort((a, b) => feedbackTime(b) - feedbackTime(a));
    return { ...detail, feedback, application_feedback: feedback };
  });

  return jsonResp({ data, total, status_counts }, 200, origin);
}

export async function handleBulkApplicationFeedback(
  request: Request,
  env: Env,
  oppId: string,
  origin: string | null,
  reviewerId: string | null,
) {
  let body: {
    application_ids?: unknown;
    status?: unknown;
    feedback_message?: unknown;
    reviewer_id?: unknown;
  };
  try {
    body = await request.json() as typeof body;
  } catch {
    return jsonResp({ error: "Invalid JSON body" }, 400, origin);
  }

  if (!Array.isArray(body.application_ids) || body.application_ids.length === 0 || body.application_ids.length > 500) {
    return jsonResp({ error: "application_ids must contain between 1 and 500 ids" }, 400, origin);
  }
  const ids = [...new Set(body.application_ids)];
  if (!ids.every(isSafeId)) return jsonResp({ error: "Invalid application id" }, 400, origin);

  const status = asString(body.status);
  if (!status || !(APPLICATION_STATUSES as readonly string[]).includes(status)) {
    return jsonResp({ error: "Invalid status" }, 400, origin);
  }

  const checkRes = await supabaseGet(env, "applications", `id=in.(${ids.join(",")})&opportunity_id=eq.${oppId}&select=id`);
  if (!checkRes.ok) return jsonResp({ error: await checkRes.text() }, 400, origin);
  const owned = await checkRes.json() as { id: string }[];
  if (owned.length !== ids.length) {
    return jsonResp({ error: "One or more applications do not belong to this opportunity" }, 404, origin);
  }

  const rows = ids.map(id => ({
    application_id: id,
    status,
    feedback_message: asString(body.feedback_message),
    reviewer_id: asString(body.reviewer_id) || reviewerId,
    created_at: new Date().toISOString(),
  }));
  const res = await supabaseInsertBatch(env, "applications_feedback", rows);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);

  return jsonResp({ updated: ids.length }, 200, origin);
}

// ── Application Feedback ────────────────────────────────────

export async function handleUpdateApplicationFeedback(request: Request, env: Env, applicationId: string, origin: string | null, reviewerId: string) {
  const body = await request.json() as { status?: unknown; feedback_message?: unknown };
  const status = asString(body.status);
  if (!status || !(APPLICATION_STATUSES as readonly string[]).includes(status)) {
    return jsonResp({ error: "Invalid status" }, 400, origin);
  }
  const feedback_message = asString(body.feedback_message);

  // Check for existing feedback
  const existingRes = await supabaseGet(env, "applications_feedback", `application_id=eq.${applicationId}&select=id&limit=1`);
  if (!existingRes.ok) return jsonResp({ error: await existingRes.text() }, 400, origin);
  const existing = await existingRes.json() as { id: string }[];

  if (existing[0]) {
    const res = await supabaseUpdate(env, "applications_feedback", `id=eq.${existing[0].id}`, { status, feedback_message, reviewer_id: reviewerId });
    if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
    const data = await res.json() as Record<string, unknown>[];
    return jsonResp(data[0], 200, origin);
  } else {
    const res = await supabaseInsert(env, "applications_feedback", { application_id: applicationId, status, feedback_message, reviewer_id: reviewerId });
    if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
    const data = await res.json() as Record<string, unknown>[];
    return jsonResp(data[0], 201, origin);
  }
}

// ── Tier / Subscription ─────────────────────────────────────

export async function handleUpdateCompanyTier(request: Request, env: Env, companyId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  const invalid = normalizeCompanyContactFields(body);
  if (invalid) return jsonResp({ error: invalid }, 400, origin);
  const res = await supabaseUpdate(env, "featured_startups", `id=eq.${companyId}`, { ...body, updated_at: new Date().toISOString() });
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp({ success: true }, 200, origin);
}

// ── Increment Link Clicks ───────────────────────────────────

export async function handleIncrementLinkClicks(env: Env, oppId: string, origin: string | null) {
  // Use RPC like the original code
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/increment_external_link_clicks`, {
    method: "POST",
    headers: supabaseHeaders(env),
    body: JSON.stringify({ opp_id: oppId }),
  });
  if (!res.ok) {
    // Fallback: manual increment
    const getRes = await supabaseGet(env, "opportunities", `id=eq.${oppId}&select=external_link_clicks`);
    if (!getRes.ok) return jsonResp({ error: await getRes.text() }, 400, origin);
    const opps = await getRes.json() as { external_link_clicks: number }[];
    const current = opps[0]?.external_link_clicks || 0;
    const patchRes = await supabaseUpdate(env, "opportunities", `id=eq.${oppId}`, { external_link_clicks: current + 1, updated_at: new Date().toISOString() });
    if (!patchRes.ok) return jsonResp({ error: await patchRes.text() }, 400, origin);
    return jsonResp({ success: true }, 200, origin);
  }
  return jsonResp({ success: true }, 200, origin);
}

// ── Company Tier Info ───────────────────────────────────────

export async function handleGetCompanyTierInfo(env: Env, companyId: string, origin: string | null) {
  const res = await supabaseGet(env, "featured_startups", `id=eq.${companyId}&select=opportunity_tier,opportunity_listings_used,opportunity_listings_purchased,subscription_started_at,subscription_expires_at,momo_pay_code,momo_pay_name,organizer_emails`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0] || null, 200, origin);
}

export async function handleGetOpportunityById(env: Env, oppId: string, origin: string | null) {
  const res = await supabaseGet(env, "opportunities", `id=eq.${oppId}&select=*&limit=1`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0] || null, 200, origin);
}

// ── Router ──────────────────────────────────────────────────

export async function routeOpportunities(request: Request, env: Env, url: URL, origin: string | null): Promise<Response | null> {
  const method = request.method;
  const path = url.pathname;

  // Opportunities CRUD
  if (path === "/api/opportunities" && method === "POST") {
    let companyId: string | null = null;
    try {
      const body = await request.clone().json() as { company_id?: string };
      companyId = body.company_id || null;
    } catch {
      return jsonResp({ error: "Invalid JSON body" }, 400, origin);
    }
    if (!companyId) return jsonResp({ error: "company_id is required" }, 400, origin);
    const auth = await requireCompany(request, env, origin, companyId, OPPORTUNITY_ROLES);
    if (!auth.ok) return auth.response;
    return handleCreateOpportunity(request, env, origin);
  }
  if (path.match(/^\/api\/opportunities\/[^/]+$/) && method === "GET" && !path.includes("/with-stats") && !path.includes("/applications") && !path.includes("/click")) {
    const id = path.split("/")[3];
    return handleGetOpportunityById(env, id, origin);
  }
  if (path.match(/^\/api\/opportunities\/[^/]+$/) && method === "PATCH") {
    const id = path.split("/")[3];
    const auth = await authorizeOpportunity(request, env, origin, id, OPPORTUNITY_ROLES);
    if (!auth.ok) return auth.response;
    return handleUpdateOpportunity(request, env, id, origin);
  }
  if (path.match(/^\/api\/opportunities\/[^/]+$/) && method === "DELETE") {
    const id = path.split("/")[3];
    const auth = await authorizeOpportunity(request, env, origin, id, OPPORTUNITY_ROLES);
    if (!auth.ok) return auth.response;
    return handleDeleteOpportunity(env, id, origin);
  }

  // Opportunity with stats
  if (path.match(/^\/api\/opportunities\/[^/]+\/with-stats$/) && method === "GET") {
    const id = path.split("/")[3];
    const auth = await authorizeOpportunity(request, env, origin, id, OPPORTUNITY_ROLES);
    if (!auth.ok) return auth.response;
    return handleGetOpportunityWithStats(env, id, origin);
  }

  // Applications
  if (path.match(/^\/api\/opportunities\/[^/]+\/applications$/) && method === "GET") {
    const id = path.split("/")[3];
    const auth = await authorizeOpportunity(request, env, origin, id, OPPORTUNITY_ROLES);
    if (!auth.ok) return auth.response;
    return handleGetApplications(env, id, url, origin);
  }
  if (path.match(/^\/api\/opportunities\/[^/]+\/applications\/bulk-feedback$/) && method === "POST") {
    const id = path.split("/")[3];
    const auth = await authorizeOpportunity(request, env, origin, id, OPPORTUNITY_ROLES);
    if (!auth.ok) return auth.response;
    return handleBulkApplicationFeedback(request, env, id, origin, auth.identity.userId);
  }

  // Application feedback
  if (path.match(/^\/api\/applications\/[^/]+\/feedback$/) && method === "POST") {
    const appId = path.split("/")[3];
    const appRes = await supabaseGet(env, "applications", `id=eq.${appId}&select=opportunity_id&limit=1`);
    const auth = await authorizeOpportunityFromApplication(request, env, origin, appRes, OPPORTUNITY_ROLES);
    if (!auth.ok) return auth.response;
    const user = await requireUser(request, env, origin);
    if (!user.ok) return user.response;
    return handleUpdateApplicationFeedback(request, env, appId, origin, user.identity.userId as string);
  }

  // Increment link clicks
  if (path.match(/^\/api\/opportunities\/[^/]+\/click$/) && method === "POST") {
    const id = path.split("/")[3];
    return handleIncrementLinkClicks(env, id, origin);
  }

  // Tier management
  if (path.match(/^\/api\/companies\/[^/]+\/tier$/) && method === "GET") {
    const companyId = path.split("/")[3];
    const auth = await requireCompany(request, env, origin, companyId, COMPANY_ROLES);
    if (!auth.ok) return auth.response;
    return handleGetCompanyTierInfo(env, companyId, origin);
  }
  if (path.match(/^\/api\/companies\/[^/]+\/tier$/) && method === "PATCH") {
    const companyId = path.split("/")[3];
    const auth = await requireCompany(request, env, origin, companyId, COMPANY_ROLES);
    if (!auth.ok) return auth.response;
    return handleUpdateCompanyTier(request, env, companyId, origin);
  }

  return null;
}

async function authorizeOpportunityFromApplication(
  request: Request,
  env: Env,
  origin: string | null,
  appRes: Response,
  roles = OPPORTUNITY_ROLES,
): Promise<MembershipOutcome> {
  if (!appRes.ok) return { ok: false, response: jsonResp({ error: "Application not found" }, 404, origin) };
  const apps = await appRes.json() as { opportunity_id?: string }[];
  const oppId = apps[0]?.opportunity_id;
  if (!oppId) return { ok: false, response: jsonResp({ error: "Application not found" }, 404, origin) };
  return authorizeOpportunity(request, env, origin, oppId, roles);
}