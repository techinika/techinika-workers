import { Env } from "./env";
import { jsonResp } from "./supabase";
import { asString } from "./validation";

// ── Identity ────────────────────────────────────────────────────────────────

export type Identity = {
  authenticated: boolean;
  userId: string | null;
  email: string | null;
  role: string | null;
  name: string | null;
  imageRef: string | null;
  isAdmin: boolean;
  isActive: boolean;
  viaApiKey: boolean;
};

type AuthorProfile = {
  id?: string;
  auth_user_id?: string | null;
  email?: string | null;
  role?: string | null;
  is_admin?: boolean | null;
  active?: boolean | null;
};

function unauthenticated(): Identity {
  return {
    authenticated: false,
    userId: null,
    email: null,
    role: null,
    name: null,
    imageRef: null,
    isAdmin: false,
    isActive: false,
    viaApiKey: false,
  };
}

async function lookupAuthorProfile(env: Env, userId: string): Promise<AuthorProfile | null> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY) return null;
  const select = "id,auth_user_id,email,role,is_admin,active";
  const queries = [
    `auth_user_id=eq.${encodeURIComponent(userId)}&select=${select}&limit=1`,
    `id=eq.${encodeURIComponent(userId)}&select=${select}&limit=1`,
  ];
  for (const query of queries) {
    try {
      const res = await fetch(`${env.SUPABASE_URL}/rest/v1/authors?${query}`, {
        headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}` },
        signal: AbortSignal.timeout(4_000),
      });
      if (!res.ok) continue;
      const rows = await res.json() as AuthorProfile[];
      if (rows[0]) return rows[0];
    } catch {}
  }
  return null;
}

export async function resolveIdentity(request: Request, env: Env): Promise<Identity> {
  const apiKey = request.headers.get("X-API-Key");
  if (apiKey && env.WORKER_API_KEY && apiKey === env.WORKER_API_KEY) {
    return { authenticated: true, userId: null, email: null, role: null, name: null, imageRef: null, isAdmin: true, isActive: true, viaApiKey: true };
  }

  const cookieHeader = request.headers.get("Cookie") || "";
  const authHeader = request.headers.get("Authorization") || "";
  if (!cookieHeader && !authHeader) return unauthenticated();

  try {
    const res = await fetch(`${env.AUTH_URL}/api/auth/status`, {
      method: "GET",
      headers: { Cookie: cookieHeader, Authorization: authHeader },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return unauthenticated();
    const data = (await res.json()) as {
      authenticated?: boolean;
      user?: {
        id?: string;
        email?: string | null;
        name?: string;
        full_name?: string;
        image_ref?: string | null;
        image?: string | null;
        avatar_url?: string | null;
        is_admin?: boolean;
        isAdmin?: boolean;
      } | null;
      role?: string | null;
      isAdmin?: boolean;
      isActive?: boolean;
    };

    if (data.authenticated === true && !!data.user?.id) {
      const userId = data.user.id as string;
      const profile = await lookupAuthorProfile(env, userId);
      return {
        authenticated: true,
        userId,
        email: asString(profile?.email) || asString(data.user.email),
        role: asString(profile?.role) || asString(data.role),
        name: asString(data.user.name) || asString(data.user.full_name),
        imageRef: asString(data.user.image_ref) || asString(data.user.image) || asString(data.user.avatar_url),
        isAdmin: profile?.is_admin === true || data.isAdmin === true || data.user.is_admin === true || data.user.isAdmin === true,
        isActive: profile?.active !== undefined && profile.active !== null ? profile.active === true : data.isActive !== false,
        viaApiKey: false,
      };
    }
    return unauthenticated();
  } catch {
    return unauthenticated();
  }
}

// ── Company membership / permissions ────────────────────────────────────────

export type CompanyRole =
  | "creator"
  | "manager"
  | "events_manager"
  | "opportunities_manager"
  | "hiring_manager"
  | "admin"
  | "employee";

export const ALL_COMPANY_ROLES: CompanyRole[] = [
  "creator",
  "manager",
  "events_manager",
  "opportunities_manager",
  "hiring_manager",
  "admin",
  "employee",
];

export function isValidCompanyRole(value: unknown): value is CompanyRole {
  return typeof value === "string" && (ALL_COMPANY_ROLES as string[]).includes(value);
}

export const EVENT_ROLES: CompanyRole[] = ["creator", "manager", "events_manager", "admin"];
export const OPPORTUNITY_ROLES: CompanyRole[] = ["creator", "manager", "opportunities_manager", "hiring_manager", "admin"];
export const COMPANY_ROLES: CompanyRole[] = ["creator", "manager", "admin"];

export const USER_COMPANY_ROLES = [
  "creator",
  "manager",
  "events_manager",
  "opportunities_manager",
  "employee",
] as const;

export const USER_COMPANY_STATUSES = [
  "confirmation_pending",
  "accepted",
  "rejected",
] as const;

export function isValidUserCompanyRole(value: unknown): value is (typeof USER_COMPANY_ROLES)[number] {
  return typeof value === "string" && (USER_COMPANY_ROLES as readonly string[]).includes(value);
}

export function isValidUserCompanyStatus(value: unknown): value is (typeof USER_COMPANY_STATUSES)[number] {
  return typeof value === "string" && (USER_COMPANY_STATUSES as readonly string[]).includes(value);
}

export type Membership = {
  id: string;
  user_id: string;
  company_id: string;
  role: CompanyRole;
  status: string;
  added_by?: string | null;
};

export function isActiveStatus(status: string | null | undefined): boolean {
  return status === "accepted" || status === "active";
}

export async function getMembership(env: Env, userId: string, companyId: string): Promise<Membership | null> {
  const res = await fetch(
    `${env.SUPABASE_URL}/rest/v1/user_company?user_id=eq.${userId}&company_id=eq.${companyId}&select=*&limit=1`,
    { headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}` } },
  );
  if (!res.ok) return null;
  const rows = (await res.json()) as Membership[];
  return rows[0] || null;
}

export async function getMembershipById(env: Env, userCompanyId: string): Promise<Membership | null> {
  const res = await fetch(
    `${env.SUPABASE_URL}/rest/v1/user_company?id=eq.${userCompanyId}&select=*&limit=1`,
    { headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}` } },
  );
  if (!res.ok) return null;
  const rows = (await res.json()) as Membership[];
  return rows[0] || null;
}

// ── Guard outcomes ──────────────────────────────────────────────────────────

export type IdentityOutcome =
  | { ok: true; identity: Identity }
  | { ok: false; response: Response };

export type MembershipOutcome =
  | { ok: true; identity: Identity; membership: Membership }
  | { ok: false; response: Response };

export async function requireUser(request: Request, env: Env, origin: string | null): Promise<IdentityOutcome> {
  const identity = await resolveIdentity(request, env);

  if (!identity.authenticated || (!identity.userId && !identity.isAdmin)) {
    return { ok: false, response: jsonResp({ error: "Unauthorized" }, 401, origin) };
  }
  if (!identity.isActive) {
    return { ok: false, response: jsonResp({ error: "Account inactive" }, 403, origin) };
  }
  return { ok: true, identity };
}

export async function requireSameUser(
  request: Request,
  env: Env,
  origin: string | null,
  expectedUserId: string,
): Promise<IdentityOutcome> {
  const user = await requireUser(request, env, origin);
  if (!user.ok) return user;
  if (!user.identity.isAdmin && user.identity.userId !== expectedUserId) {
    return { ok: false, response: jsonResp({ error: "Forbidden" }, 403, origin) };
  }
  return user;
}

export async function requireCompany(
  request: Request,
  env: Env,
  origin: string | null,
  companyId: string,
  roles?: CompanyRole[],
): Promise<MembershipOutcome> {
  const user = await requireUser(request, env, origin);
  if (!user.ok) return user;

  // Platform admins may operate on any company.
  if (user.identity.isAdmin) {
    return {
      ok: true,
      identity: user.identity,
      membership: { id: "", user_id: user.identity.userId || "", company_id: companyId, role: "manager", status: "active" },
    };
  }

  if (!companyId) {
    return { ok: false, response: jsonResp({ error: "Bad request" }, 400, origin) };
  }

  const membership = await getMembership(env, user.identity.userId as string, companyId);
  if (!membership || !isActiveStatus(membership.status)) {
    return { ok: false, response: jsonResp({ error: "Not a member of this company" }, 403, origin) };
  }
  if (roles && roles.length > 0 && !roles.includes(membership.role)) {
    return { ok: false, response: jsonResp({ error: "Forbidden" }, 403, origin) };
  }
  return { ok: true, identity: user.identity, membership };
}