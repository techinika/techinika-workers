import { Env } from "../env";
import { jsonResp, supabaseGet, supabaseInsert, supabaseUpdate, supabaseDelete } from "../supabase";
import { COMPANY_WITH_LOGO_SELECT, CompanyWithAsset, resolveCompanyLogo } from "../hydration";
import { asString, clampInt, normalizeCompanyContactFields } from "../validation";
import { handleGetCompanyDashboardSummary } from "./dashboard";
import {
  requireUser,
  requireSameUser,
  requireCompany,
  getMembership,
  getMembershipById,
  COMPANY_ROLES,
  isValidCompanyRole,
  Identity,
  Membership,
} from "../authz";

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
  const res = await supabaseGet(env, "events", `organizer_id=eq.${companyId}&order=start_date.asc`);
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
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  const invalid = normalizeCompanyContactFields(body);
  if (invalid) return jsonResp({ error: invalid }, 400, origin);
  const res = await supabaseInsert(env, "featured_startups", body);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  const company = data[0];

  // The creator automatically becomes the owner (active) of their company.
  if (company && typeof company.id === "string" && identity.userId) {
    await supabaseInsert(env, "user_company", {
      user_id: identity.userId,
      company_id: company.id,
      role: "creator",
      status: "active",
      added_by: identity.userId,
    });
    await supabaseUpdate(env, "featured_startups", `id=eq.${company.id}`, { claimed: true });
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
  const res = await supabaseDelete(env, "featured_startups", `id=eq.${companyId}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp({ success: true }, 200, origin);
}

export async function handleClaimCompany(request: Request, env: Env, origin: string | null, identity: Identity) {
  const body = await request.json() as { user_id?: string; company_id?: string; added_by?: string };
  if (!body.company_id) return jsonResp({ error: "company_id is required" }, 400, origin);
  if (body.user_id && body.user_id !== identity.userId) {
    return jsonResp({ error: "Forbidden" }, 403, origin);
  }
  const userId = identity.userId as string;

  // Cannot claim a company you already have a link with.
  const existing = await getMembership(env, userId, body.company_id);
  if (existing) return jsonResp({ error: "You already have a request or membership for this company" }, 409, origin);

  // Company must exist and not already be claimed by someone else.
  const companyRes = await supabaseGet(env, "featured_startups", `id=eq.${body.company_id}&select=id,claimed&limit=1`);
  if (!companyRes.ok) return jsonResp({ error: await companyRes.text() }, 400, origin);
  const companies = await companyRes.json() as { id: string; claimed?: boolean | null }[];
  const company = companies[0];
  if (!company) return jsonResp({ error: "Company not found" }, 404, origin);
  if (company.claimed) return jsonResp({ error: "This company has already been claimed" }, 409, origin);

  const insertRes = await supabaseInsert(env, "user_company", {
    user_id: userId,
    company_id: body.company_id,
    role: "manager",
    status: "confirmation_pending",
    added_by: body.added_by || userId,
  });
  if (!insertRes.ok) return jsonResp({ error: await insertRes.text() }, 400, origin);
  await supabaseUpdate(env, "featured_startups", `id=eq.${body.company_id}`, { claimed: true });
  const data = await insertRes.json() as Record<string, unknown>[];
  return jsonResp(data[0], 201, origin);
}

// ── User Company Reads ───────────────────────────────────────

export async function handleGetUserCompanies(env: Env, userId: string, origin: string | null) {
  const select = "*, company:featured_startups(*)";
  const res = await supabaseGet(env, "user_company", `user_id=eq.${userId}&select=${encodeURIComponent(select)}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp(await res.json(), 200, origin);
}

export async function handleGetUserPendingRequests(env: Env, userId: string, origin: string | null) {
  const select = "*, company:featured_startups(*)";
  const res = await supabaseGet(env, "user_company", `user_id=eq.${userId}&status=eq.confirmation_pending&select=${encodeURIComponent(select)}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp(await res.json(), 200, origin);
}

export async function handleGetUserPendingRequestByCompany(env: Env, userId: string, companyId: string, origin: string | null) {
  const res = await supabaseGet(env, "user_company", `user_id=eq.${userId}&company_id=eq.${companyId}&status=eq.confirmation_pending&limit=1`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0] || null, 200, origin);
}

export async function handleGetUserCompanyById(env: Env, userId: string, companyId: string, origin: string | null) {
  const select = "*, company:featured_startups(*)";
  const res = await supabaseGet(env, "user_company", `user_id=eq.${userId}&company_id=eq.${companyId}&select=${encodeURIComponent(select)}&limit=1`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0] || null, 200, origin);
}

export async function handleRemoveUserCompany(env: Env, userId: string, companyId: string, origin: string | null) {
  const res = await supabaseDelete(env, "user_company", `user_id=eq.${userId}&company_id=eq.${companyId}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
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
  const body = await request.json() as { user_email?: string; user_id?: string; role: string; status?: string; added_by?: string };

  let userId = body.user_id;
  if (!userId && body.user_email) {
    const userRes = await supabaseGet(env, "authors", `email=eq.${body.user_email}&select=id&limit=1`);
    if (!userRes.ok) return jsonResp({ error: await userRes.text() }, 400, origin);
    const users = await userRes.json() as { id: string }[];
    if (!users[0]) return jsonResp({ error: "User not found with this email" }, 404, origin);
    userId = users[0].id;
  }
  if (!userId) return jsonResp({ error: "user_id or user_email required" }, 400, origin);

  const role = body.role;
  if (!isValidCompanyRole(role)) return jsonResp({ error: "Invalid role" }, 400, origin);

  const status = body.status === "accepted" || body.status === "active" ? body.status : "confirmation_pending";

  // Managers may push a user straight to an active membership.
  const res = await supabaseInsert(env, "user_company", {
    company_id: companyId,
    user_id: userId,
    role,
    status,
    added_by: identity.userId || body.added_by || null,
  });
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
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
  const body = await request.json() as Record<string, unknown>;
  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };

  if (body.role !== undefined && !isValidCompanyRole(body.role)) {
    return jsonResp({ error: "Invalid role" }, 400, origin);
  }

  if (isSelf) {
    if (body.role !== undefined) updates.role = body.role;
    if (body.status !== undefined) {
      if (body.status === "accepted" || body.status === "active") {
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

  const res = await supabaseUpdate(env, "user_company", `id=eq.${target.id}`, updates);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 200, origin);
}

export async function handleDeleteCompanyUser(env: Env, origin: string | null, target: Membership, manager: boolean, isSelf: boolean) {
  if (!isSelf && !manager) {
    return jsonResp({ error: "Forbidden" }, 403, origin);
  }
  const res = await supabaseDelete(env, "user_company", `id=eq.${target.id}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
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
    const user = await requireSameUser(request, env, origin, parts[3]);
    if (!user.ok) return user.response;
    return handleRemoveUserCompany(env, parts[3], parts[5], origin);
  }

  // Company users list
  if (path.match(/^\/api\/companies\/[^/]+\/users$/) && method === "GET") {
    const id = path.split("/")[3];
    const auth = await requireCompany(request, env, origin, id, COMPANY_ROLES);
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