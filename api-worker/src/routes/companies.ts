import { Env } from "../env";
import {
  jsonResp,
  supabaseGet,
  supabaseInsert,
  supabaseInsertIfMissing,
  supabaseUpdate,
  supabaseDelete,
} from "../supabase";
import { COMPANY_CONTACT_FIELDS, COMPANY_WITH_LOGO_SELECT, EVENT_SELECT, CompanyWithAsset, resolveCompanyLogo } from "../hydration";
import { asString, clampInt, isSafeId, normalizeCompanyContactFields } from "../validation";
import { handleGetCompanyDashboardSummary } from "./dashboard";
import {
  requireUser,
  requireSameUser,
  requireCompany,
  getMembership,
  getMembershipById,
  COMPANY_ROLES,
  isValidUserCompanyRole,
  isValidUserCompanyStatus,
  Identity,
  Membership,
} from "../authz";

type JsonBody = Record<string, unknown>;

async function readJsonBody(request: Request): Promise<JsonBody | null> {
  try {
    const body = await request.json() as unknown;
    return body && typeof body === "object" && !Array.isArray(body) ? body as JsonBody : null;
  } catch {
    return null;
  }
}

function encodeFilterValue(value: string): string {
  return encodeURIComponent(value);
}

async function ensureAuthor(env: Env, identity: Identity, origin: string | null): Promise<Response | null> {
  const userId = identity.userId;
  if (!userId) return null;

  const existingRes = await supabaseGet(
    env,
    "authors",
    `id=eq.${encodeFilterValue(userId)}&select=id&limit=1`,
  );
  if (!existingRes.ok) {
    return jsonResp({ error: `Failed to verify author: ${await existingRes.text()}` }, 400, origin);
  }

  const existing = await existingRes.json() as { id: string }[];
  if (existing.length > 0) return null;

  const insertRes = await supabaseInsertIfMissing(env, "authors", {
    id: userId,
    name: identity.name || "User",
    image_ref: identity.imageRef,
  });
  if (!insertRes.ok) {
    return jsonResp({ error: `Failed to create author: ${await insertRes.text()}` }, 400, origin);
  }
  return null;
}

async function deleteCompanyRows(env: Env, companyId: string, origin: string | null): Promise<Response | null> {
  for (const table of ["user_company", "company_industries"] as const) {
    const res = await supabaseDelete(env, table, `company_id=eq.${encodeFilterValue(companyId)}`);
    if (!res.ok) {
      return jsonResp({ error: `Failed to clean up ${table}: ${await res.text()}` }, 400, origin);
    }
  }
  return null;
}

async function setCompanyClaimed(env: Env, companyId: string, claimed: boolean): Promise<boolean> {
  const res = await supabaseUpdate(
    env,
    "featured_startups",
    `id=eq.${encodeFilterValue(companyId)}`,
    { claimed },
  );
  if (!res.ok) console.error("Failed to update company claimed flag:", await res.text());
  return res.ok;
}

async function hasActiveCompanyMembers(env: Env, companyId: string): Promise<boolean> {
  const res = await supabaseGet(
    env,
    "user_company",
    `company_id=eq.${encodeFilterValue(companyId)}&status=in.(accepted,active,confirmation_pending)&limit=1&select=id`,
  );
  if (!res.ok) throw new Error(await res.text());
  const rows = await res.json() as { id: string }[];
  return rows.length > 0;
}

async function syncCompanyClaimed(env: Env, companyId: string): Promise<void> {
  if (!companyId) return;
  try {
    await setCompanyClaimed(env, companyId, await hasActiveCompanyMembers(env, companyId));
  } catch (error) {
    console.error("Failed to sync company claimed flag:", error);
  }
}

function hydrateUserCompanyRows(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map((row) => {
    const rawCompany = row.company;
    const company = Array.isArray(rawCompany) ? rawCompany[0] : rawCompany;
    if (!company || typeof company !== "object") return row;
    return { ...row, company: resolveCompanyLogo(company as CompanyWithAsset) };
  });
}

// ── Company Reads (public) ──────────────────────────────────

export async function handleGetCompanyBySlug(env: Env, slug: string, origin: string | null) {
  const res = await supabaseGet(env, "featured_startups", `slug=eq.${slug}&limit=1&select=${encodeURIComponent(COMPANY_WITH_LOGO_SELECT)}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as CompanyWithAsset[];
  return jsonResp(data[0] ? resolveCompanyLogo(data[0]) : null, 200, origin);
}

export async function handleGetCompanyById(env: Env, companyId: string, origin: string | null) {
  const res = await supabaseGet(env, "featured_startups", `id=eq.${companyId}&limit=1&select=${encodeURIComponent(COMPANY_WITH_LOGO_SELECT)}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as CompanyWithAsset[];
  return jsonResp(data[0] ? resolveCompanyLogo(data[0]) : null, 200, origin);
}

export async function handleGetAllCompanies(env: Env, origin: string | null) {
  const res = await supabaseGet(env, "featured_startups", `order=created_at.desc&select=${encodeURIComponent(COMPANY_WITH_LOGO_SELECT)}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as CompanyWithAsset[];
  return jsonResp(data.map(resolveCompanyLogo), 200, origin);
}

export async function handleSearchCompanies(env: Env, url: URL, origin: string | null) {
  const q = asString(url.searchParams.get("q")) || "";
  const limit = clampInt(url.searchParams.get("limit"), 10, 1, 50);
  const res = await supabaseGet(
    env,
    "featured_startups",
    `name=ilike.%25${encodeURIComponent(q)}%25&limit=${limit}&select=${encodeURIComponent(COMPANY_WITH_LOGO_SELECT)}`,
  );
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as CompanyWithAsset[];
  return jsonResp(data.map(resolveCompanyLogo), 200, origin);
}

export async function handleGetCompanyEvents(env: Env, companyId: string, origin: string | null) {
  const res = await supabaseGet(env, "events", `organizer_id=eq.${companyId}&order=start_date.asc&select=${encodeURIComponent(EVENT_SELECT)}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp(await res.json(), 200, origin);
}

export async function handleGetCompanyOpportunities(env: Env, companyId: string, origin: string | null) {
  const res = await supabaseGet(env, "opportunities", `company_id=eq.${companyId}&order=created_at.desc`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp(await res.json(), 200, origin);
}

// ── Company Writes ───────────────────────────────────────────

export async function handleCreateCompany(request: Request, env: Env, origin: string | null, identity: Identity) {
  const body = await readJsonBody(request);
  if (!body) return jsonResp({ error: "Invalid JSON body" }, 400, origin);

  const creatorId = identity.userId;
  delete body.id;
  delete body.creator_user_id;

  const invalid = normalizeCompanyContactFields(body);
  if (invalid) return jsonResp({ error: invalid }, 400, origin);

  const res = await supabaseInsert(env, "featured_startups", body);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  const company = data[0];
  const companyId = typeof company?.id === "string" ? company.id : "";

  if (!companyId) return jsonResp({ error: "Created company has no id" }, 500, origin);

  if (creatorId) {
    const authorError = await ensureAuthor(env, identity, origin);
    if (authorError) {
      await deleteCompanyRows(env, companyId, origin);
      await supabaseDelete(env, "featured_startups", `id=eq.${encodeFilterValue(companyId)}`);
      return authorError;
    }

    const membershipRes = await supabaseInsert(env, "user_company", {
      user_id: creatorId,
      company_id: companyId,
      role: "creator",
      status: "accepted",
      added_by: creatorId,
    });
    if (!membershipRes.ok) {
      await deleteCompanyRows(env, companyId, origin);
      await supabaseDelete(env, "featured_startups", `id=eq.${encodeFilterValue(companyId)}`);
      return jsonResp({ error: `Failed to link creator: ${await membershipRes.text()}` }, 500, origin);
    }
  }

  if (!(await setCompanyClaimed(env, companyId, !!creatorId))) {
    await deleteCompanyRows(env, companyId, origin);
    await supabaseDelete(env, "featured_startups", `id=eq.${encodeFilterValue(companyId)}`);
    return jsonResp({ error: "Failed to mark company as claimed" }, 500, origin);
  }

  return jsonResp(company, 201, origin);
}

export async function handleUpdateCompany(request: Request, env: Env, companyId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  delete body?.slug;
  const invalid = normalizeCompanyContactFields(body);
  if (invalid) return jsonResp({ error: invalid }, 400, origin);
  const res = await supabaseUpdate(env, "featured_startups", `id=eq.${companyId}`, { ...body, updated_at: new Date().toISOString() });
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 200, origin);
}

export async function handleDeleteCompany(env: Env, companyId: string, origin: string | null) {
  const cleanupError = await deleteCompanyRows(env, companyId, origin);
  if (cleanupError) return cleanupError;
  const res = await supabaseDelete(env, "featured_startups", `id=eq.${encodeFilterValue(companyId)}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp({ success: true }, 200, origin);
}

export async function handleClaimCompany(request: Request, env: Env, origin: string | null, identity: Identity) {
  const body = await readJsonBody(request);
  if (!body) return jsonResp({ error: "Invalid JSON body" }, 400, origin);

  const userId = asString(body.user_id);
  const companyId = asString(body.company_id);
  if (!userId) return jsonResp({ error: "user_id is required" }, 400, origin);
  if (!companyId) return jsonResp({ error: "company_id is required" }, 400, origin);
  if (!identity.isAdmin && identity.userId !== userId) {
    return jsonResp({ error: "Forbidden" }, 403, origin);
  }

  const requestedRole = body.role === undefined ? "manager" : body.role;
  if (!isValidUserCompanyRole(requestedRole)) return jsonResp({ error: "Invalid role" }, 400, origin);

  const companyRes = await supabaseGet(
    env,
    "featured_startups",
    `id=eq.${encodeFilterValue(companyId)}&select=id,claimed,${COMPANY_CONTACT_FIELDS}&limit=1`,
  );
  if (!companyRes.ok) return jsonResp({ error: await companyRes.text() }, 400, origin);
  const companies = await companyRes.json() as { id: string }[];
  if (!companies[0]) return jsonResp({ error: "Company not found" }, 404, origin);

  const existing = await getMembership(env, userId, companyId);
  const addedBy = asString(body.added_by) || userId;
  if (existing) {
    const status = existing.status;
    if (status === "accepted" || status === "active") {
      return jsonResp({ error: "You are already a member of this company" }, 409, origin);
    }
    if (status === "confirmation_pending") {
      return jsonResp({ error: "Your request to join this company is already pending approval" }, 409, origin);
    }
    const updateRes = await supabaseUpdate(
      env,
      "user_company",
      `id=eq.${encodeFilterValue(existing.id)}`,
      {
        role: requestedRole,
        status: "confirmation_pending",
        added_by: addedBy,
        created_at: new Date().toISOString(),
      },
    );
    if (!updateRes.ok) return jsonResp({ error: await updateRes.text() }, 400, origin);
    const updated = await updateRes.json() as Record<string, unknown>[];
    await setCompanyClaimed(env, companyId, true);
    return jsonResp(updated[0], 200, origin);
  }

  const insertRes = await supabaseInsert(env, "user_company", {
    user_id: userId,
    company_id: companyId,
    role: requestedRole,
    status: "confirmation_pending",
    added_by: addedBy,
  });
  if (!insertRes.ok) return jsonResp({ error: await insertRes.text() }, 400, origin);
  await setCompanyClaimed(env, companyId, true);
  const data = await insertRes.json() as Record<string, unknown>[];
  return jsonResp(data[0], 201, origin);
}

// ── User Company Reads ───────────────────────────────────────

export async function handleGetUserCompanies(env: Env, userId: string, origin: string | null) {
  const select = `*,company:featured_startups(${COMPANY_WITH_LOGO_SELECT})`;
  const res = await supabaseGet(
    env,
    "user_company",
    `user_id=eq.${encodeFilterValue(userId)}&select=${encodeURIComponent(select)}`,
  );
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp(hydrateUserCompanyRows(await res.json() as Record<string, unknown>[]), 200, origin);
}

export async function handleGetUserPendingRequests(env: Env, userId: string, origin: string | null) {
  const select = `*,company:featured_startups(${COMPANY_WITH_LOGO_SELECT})`;
  const res = await supabaseGet(
    env,
    "user_company",
    `user_id=eq.${encodeFilterValue(userId)}&status=eq.confirmation_pending&select=${encodeURIComponent(select)}`,
  );
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp(hydrateUserCompanyRows(await res.json() as Record<string, unknown>[]), 200, origin);
}

export async function handleGetUserPendingRequestByCompany(env: Env, userId: string, companyId: string, origin: string | null) {
  const select = `*,company:featured_startups(${COMPANY_WITH_LOGO_SELECT})`;
  const res = await supabaseGet(
    env,
    "user_company",
    `user_id=eq.${encodeFilterValue(userId)}&company_id=eq.${encodeFilterValue(companyId)}&status=eq.confirmation_pending&limit=1&select=${encodeURIComponent(select)}`,
  );
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = hydrateUserCompanyRows(await res.json() as Record<string, unknown>[]);
  return jsonResp(data[0] || null, 200, origin);
}

export async function handleGetUserCompanyById(env: Env, userId: string, companyId: string, origin: string | null) {
  const select = `*,company:featured_startups(${COMPANY_WITH_LOGO_SELECT})`;
  const res = await supabaseGet(
    env,
    "user_company",
    `user_id=eq.${encodeFilterValue(userId)}&company_id=eq.${encodeFilterValue(companyId)}&select=${encodeURIComponent(select)}&limit=1`,
  );
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = hydrateUserCompanyRows(await res.json() as Record<string, unknown>[]);
  return jsonResp(data[0] || null, 200, origin);
}

export async function handleRemoveUserCompany(env: Env, userId: string, companyId: string, origin: string | null) {
  const res = await supabaseDelete(
    env,
    "user_company",
    `user_id=eq.${encodeFilterValue(userId)}&company_id=eq.${encodeFilterValue(companyId)}`,
  );
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  await syncCompanyClaimed(env, companyId);
  return jsonResp({ success: true }, 200, origin);
}

// ── Company Users ────────────────────────────────────────────

export async function handleGetCompanyUsers(env: Env, companyId: string, origin: string | null) {
  const select = "*, author:authors!user_company_user_id_fkey1(id, name, image_ref)";
  const res = await supabaseGet(env, "user_company", `company_id=eq.${companyId}&select=${encodeURIComponent(select)}&order=created_at.desc`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp(await res.json(), 200, origin);
}

export async function handleAddCompanyUser(request: Request, env: Env, companyId: string, origin: string | null, identity: Identity) {
  const body = await readJsonBody(request);
  if (!body) return jsonResp({ error: "Invalid JSON body" }, 400, origin);

  const role = body.role;
  if (!isValidUserCompanyRole(role)) return jsonResp({ error: "Invalid role" }, 400, origin);

  const isCreatorLink = role === "creator";
  if (isCreatorLink && !identity.userId) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  const userId = isCreatorLink ? identity.userId : asString(body.user_id);
  if (!userId) {
    if (asString(body.user_email)) {
      return jsonResp({ error: "user_email lookup requires the authors email migration; provide user_id" }, 400, origin);
    }
    return jsonResp({ error: "user_id is required" }, 400, origin);
  }

  const status = isCreatorLink
    ? "accepted"
    : isValidUserCompanyStatus(body.status)
      ? body.status
      : "confirmation_pending";
  const addedBy = identity.userId || asString(body.added_by) || null;

  if (isCreatorLink) {
    const authorError = await ensureAuthor(env, identity, origin);
    if (authorError) return authorError;
  }

  const existing = await getMembership(env, userId, companyId);
  if (existing) {
    const res = await supabaseUpdate(env, "user_company", `id=eq.${encodeFilterValue(existing.id)}`, {
      role,
      status,
      added_by: addedBy,
      updated_at: new Date().toISOString(),
    });
    if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
    const updated = await res.json() as Record<string, unknown>[];
    if (status === "accepted") await setCompanyClaimed(env, companyId, true);
    return jsonResp(updated[0], 200, origin);
  }

  const res = await supabaseInsert(env, "user_company", {
    company_id: companyId,
    user_id: userId,
    role,
    status,
    added_by: addedBy,
  });
  if (!res.ok) {
    const error = await res.text();
    if (res.status === 409) return jsonResp({ error: "Membership already exists" }, 409, origin);
    return jsonResp({ error }, 400, origin);
  }
  const data = await res.json() as Record<string, unknown>[];
  if (status === "accepted") await setCompanyClaimed(env, companyId, true);
  return jsonResp(data[0], 201, origin);
}

// Users may change their own role freely, but cannot self-approve their status.
// Managers/creators may change another member's role and approve/reject status.
export async function handleUpdateCompanyUser(
  request: Request,
  env: Env,
  origin: string | null,
  target: Membership,
  isSelf: boolean,
  manager: boolean,
) {
  const body = await readJsonBody(request);
  if (!body) return jsonResp({ error: "Invalid JSON body" }, 400, origin);
  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };

  if (body.role !== undefined && !isValidUserCompanyRole(body.role)) {
    return jsonResp({ error: "Invalid role" }, 400, origin);
  }
  if (body.status !== undefined && !isValidUserCompanyStatus(body.status)) {
    return jsonResp({ error: "Invalid status" }, 400, origin);
  }

  if (isSelf) {
    if (body.role !== undefined) updates.role = body.role;
    if (body.status !== undefined) {
      if (body.status === "accepted") {
        return jsonResp({ error: "You cannot approve your own membership" }, 403, origin);
      }
      updates.status = body.status;
    }
  } else {
    if (!manager) {
      return jsonResp({ error: "Forbidden" }, 403, origin);
    }
    if (body.role !== undefined) updates.role = body.role;
    if (body.status !== undefined) updates.status = body.status;
  }

  const res = await supabaseUpdate(env, "user_company", `id=eq.${encodeFilterValue(target.id)}`, updates);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];

  const nextStatus = typeof updates.status === "string" ? updates.status : target.status;
  if (nextStatus === "accepted" || nextStatus === "active") {
    await setCompanyClaimed(env, target.company_id, true);
  } else if (nextStatus === "rejected") {
    await syncCompanyClaimed(env, target.company_id);
  }

  return jsonResp(data[0], 200, origin);
}

export async function handleDeleteCompanyUser(env: Env, origin: string | null, target: Membership, manager: boolean, isSelf: boolean) {
  if (!isSelf && !manager) {
    return jsonResp({ error: "Forbidden" }, 403, origin);
  }
  const res = await supabaseDelete(env, "user_company", `id=eq.${encodeFilterValue(target.id)}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  await syncCompanyClaimed(env, target.company_id);
  return jsonResp({ success: true }, 200, origin);
}

// ── Industries ───────────────────────────────────────────────

export async function handleGetAllIndustries(env: Env, origin: string | null) {
  const res = await supabaseGet(env, "industries", "order=name");
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp(await res.json(), 200, origin);
}

export async function handleGetCompanyIndustries(env: Env, companyId: string, origin: string | null) {
  const select = "industry:industries(*)";
  const res = await supabaseGet(env, "company_industries", `company_id=eq.${companyId}&select=${encodeURIComponent(select)}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as { industry: { id: string } }[];
  const industryIds = data.map(d => d.industry?.id).filter(Boolean);
  return jsonResp(industryIds, 200, origin);
}

export async function handleSetCompanyIndustries(request: Request, env: Env, companyId: string, origin: string | null) {
  const body = await request.json() as { industry_ids: string[] };
  await supabaseDelete(env, "company_industries", `company_id=eq.${companyId}`);
  if ((body.industry_ids || []).length === 0) return jsonResp({ success: true }, 200, origin);
  const inserts = body.industry_ids.map(industry_id => ({ company_id: companyId, industry_id }));
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/company_industries`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}` },
    body: JSON.stringify(inserts),
  });
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp({ success: true }, 200, origin);
}

// ── Router ───────────────────────────────────────────────────

export async function routeCompanies(request: Request, env: Env, url: URL, origin: string | null): Promise<Response | null> {
  const method = request.method;
  const path = url.pathname;

  // Company by slug
  if (path.match(/^\/api\/companies\/by-slug\/[^/]+$/) && method === "GET") {
    const slug = path.split("/")[4];
    return handleGetCompanyBySlug(env, slug, origin);
  }

  // Company by ID
  if (path.match(/^\/api\/companies\/[^/]+$/) && method === "GET" && !path.includes("/tier") && !path.includes("/events") && !path.includes("/opportunities") && !path.includes("/users") && !path.includes("/industries") && path !== "/api/companies/search") {
    const id = path.split("/")[3];
    return handleGetCompanyById(env, id, origin);
  }

  // All companies
  if (path === "/api/companies" && method === "GET") return handleGetAllCompanies(env, origin);
  if (path === "/api/companies" && method === "POST") {
    const user = await requireUser(request, env, origin);
    if (!user.ok) return user.response;
    return handleCreateCompany(request, env, origin, user.identity);
  }

  // Search companies
  if (path === "/api/companies/search" && method === "GET") return handleSearchCompanies(env, url, origin);

  // Company events
  if (path.match(/^\/api\/companies\/[^/]+\/events$/) && method === "GET") {
    const id = path.split("/")[3];
    return handleGetCompanyEvents(env, id, origin);
  }

  // Company opportunities
  if (path.match(/^\/api\/companies\/[^/]+\/opportunities$/) && method === "GET") {
    const id = path.split("/")[3];
    return handleGetCompanyOpportunities(env, id, origin);
  }

  // Company dashboard summary
  if (path.match(/^\/api\/companies\/[^/]+\/dashboard-summary$/) && method === "GET") {
    const id = path.split("/")[3];
    const auth = await requireCompany(request, env, origin, id);
    if (!auth.ok) return auth.response;
    return handleGetCompanyDashboardSummary(env, id, origin);
  }

  // Update company
  if (path.match(/^\/api\/companies\/[^/]+$/) && method === "PATCH") {
    const id = path.split("/")[3];
    const auth = await requireCompany(request, env, origin, id, COMPANY_ROLES);
    if (!auth.ok) return auth.response;
    return handleUpdateCompany(request, env, id, origin);
  }

  // Delete company
  if (path.match(/^\/api\/companies\/[^/]+$/) && method === "DELETE") {
    const id = path.split("/")[3];
    const auth = await requireCompany(request, env, origin, id, COMPANY_ROLES);
    if (!auth.ok) return auth.response;
    return handleDeleteCompany(env, id, origin);
  }

  // Claim company
  if (path === "/api/companies/claim" && method === "POST") {
    const user = await requireUser(request, env, origin);
    if (!user.ok) return user.response;
    return handleClaimCompany(request, env, origin, user.identity);
  }

  // User companies
  if (path.match(/^\/api\/users\/[^/]+\/companies$/) && method === "GET") {
    const userId = path.split("/")[3];
    const user = await requireSameUser(request, env, origin, userId);
    if (!user.ok) return user.response;
    return handleGetUserCompanies(env, userId, origin);
  }

  // User pending requests
  if (path.match(/^\/api\/users\/[^/]+\/pending-requests$/) && method === "GET") {
    const userId = path.split("/")[3];
    const user = await requireSameUser(request, env, origin, userId);
    if (!user.ok) return user.response;
    return handleGetUserPendingRequests(env, userId, origin);
  }

  // User pending request by company
  if (path.match(/^\/api\/users\/[^/]+\/pending-request\/[^/]+$/) && method === "GET") {
    const parts = path.split("/");
    const user = await requireSameUser(request, env, origin, parts[3]);
    if (!user.ok) return user.response;
    return handleGetUserPendingRequestByCompany(env, parts[3], parts[5], origin);
  }

  // User company by ID
  if (path.match(/^\/api\/users\/[^/]+\/company\/[^/]+$/) && method === "GET") {
    const parts = path.split("/");
    const user = await requireSameUser(request, env, origin, parts[3]);
    if (!user.ok) return user.response;
    return handleGetUserCompanyById(env, parts[3], parts[5], origin);
  }

  // Remove user company (leave)
  if (path.match(/^\/api\/users\/[^/]+\/companies\/[^/]+$/) && method === "DELETE") {
    const parts = path.split("/");
    if (!isSafeId(parts[3]) || !isSafeId(parts[5])) {
      return jsonResp({ error: "Invalid user id or company id" }, 400, origin);
    }
    const user = await requireUser(request, env, origin);
    if (!user.ok) return user.response;
    const isSelf = user.identity.userId === parts[3];
    if (!isSelf && !user.identity.isAdmin) {
      const auth = await requireCompany(request, env, origin, parts[5], COMPANY_ROLES);
      if (!auth.ok) return auth.response;
    }
    return handleRemoveUserCompany(env, parts[3], parts[5], origin);
  }

  // Company users list
  if (path.match(/^\/api\/companies\/[^/]+\/users$/) && method === "GET") {
    const id = path.split("/")[3];
    const auth = await requireCompany(request, env, origin, id);
    if (!auth.ok) return auth.response;
    return handleGetCompanyUsers(env, id, origin);
  }
  if (path.match(/^\/api\/companies\/[^/]+\/users$/) && method === "POST") {
    const id = path.split("/")[3];
    const auth = await requireCompany(request, env, origin, id, COMPANY_ROLES);
    if (!auth.ok) return auth.response;
    return handleAddCompanyUser(request, env, id, origin, auth.identity);
  }

  // User-company updates/deletes (by userCompanyId, or companyId/userId):
  // `/api/companies/_user/{userCompanyId}` and `/api/companies/{companyId}/users/{userId}`
  const userCompanyPatch = path.match(/^\/api\/companies\/_user\/[^/]+$/) && method === "PATCH";
  const userCompanyDelete = path.match(/^\/api\/companies\/_user\/[^/]+$/) && method === "DELETE";
  const companyUserPatch = path.match(/^\/api\/companies\/[^/]+\/users\/[^/]+$/) && method === "PATCH";
  const companyUserDelete = path.match(/^\/api\/companies\/[^/]+\/users\/[^/]+$/) && method === "DELETE";

  if (userCompanyPatch || userCompanyDelete || companyUserPatch || companyUserDelete) {
    const userCompanyId =
      (userCompanyPatch || userCompanyDelete) ? path.split("/")[4] : path.split("/")[5];

    const target = await getMembershipById(env, userCompanyId);
    const identity = await requireUser(request, env, origin);
    if (!identity.ok) return identity.response;

    if (!target) return jsonResp({ error: "Membership not found" }, 404, origin);

    const isSelf = target.user_id === identity.identity.userId;
    let manager = false;
    if (!isSelf) {
      if (identity.identity.isAdmin) {
        manager = true;
      } else {
        const managerAuth = await requireCompany(request, env, origin, target.company_id, COMPANY_ROLES);
        if (!managerAuth.ok) return managerAuth.response;
        manager = true;
      }
    }

    if (method === "PATCH") {
      if (isSelf) {
        return handleUpdateCompanyUser(request, env, origin, target, true, false);
      }
      return handleUpdateCompanyUser(request, env, origin, target, false, manager);
    }
    return handleDeleteCompanyUser(env, origin, target, manager, isSelf);
  }

  // Industries
  if (path === "/api/industries" && method === "GET") return handleGetAllIndustries(env, origin);

  // Company industries
  if (path.match(/^\/api\/companies\/[^/]+\/industries$/) && method === "GET") {
    const id = path.split("/")[3];
    return handleGetCompanyIndustries(env, id, origin);
  }
  if (path.match(/^\/api\/companies\/[^/]+\/industries$/) && method === "PUT") {
    const id = path.split("/")[3];
    const auth = await requireCompany(request, env, origin, id, COMPANY_ROLES);
    if (!auth.ok) return auth.response;
    return handleSetCompanyIndustries(request, env, id, origin);
  }

  return null;
}