import { Env } from "./env";

export type UserSession = {
  authenticated: boolean;
  userId: string | null;
  email: string | null;
  role: string | null;
  isAdmin: boolean;
  active: boolean;
};

type AuthorProfile = {
  id?: string;
  auth_user_id?: string | null;
  email?: string | null;
  role?: string | null;
  is_admin?: boolean | null;
  active?: boolean | null;
};

function emptySession(): UserSession {
  return { authenticated: false, userId: null, email: null, role: null, isAdmin: false, active: false };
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
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) continue;
      const rows = await res.json() as AuthorProfile[];
      if (rows[0]) return rows[0];
    } catch {}
  }
  return null;
}

export async function verifyUserSession(request: Request, env: Env): Promise<UserSession> {
  const cookieHeader = request.headers.get("Cookie") || "";
  const authHeader = request.headers.get("Authorization") || "";
  if (!cookieHeader && !authHeader) return emptySession();
  try {
    const res = await fetch(`${env.AUTH_URL}/api/auth/status`, {
      method: "GET",
      headers: { Cookie: cookieHeader, Authorization: authHeader },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return emptySession();
    const data = await res.json() as {
      authenticated?: boolean;
      user?: { id?: string; email?: string | null; is_admin?: boolean; isAdmin?: boolean } | null;
      role?: string | null;
      isAdmin?: boolean;
      isActive?: boolean;
    };
    if (data.authenticated !== true || !data.user?.id) return emptySession();
    const userId = data.user.id;
    const profile = await lookupAuthorProfile(env, userId);
    const active = profile?.active !== undefined && profile.active !== null ? profile.active === true : data.isActive !== false;
    return {
      authenticated: true,
      userId,
      email: profile?.email || data.user.email || null,
      role: profile?.role || data.role || null,
      isAdmin: profile?.is_admin === true || data.isAdmin === true || data.user.is_admin === true || data.user.isAdmin === true,
      active,
    };
  } catch {
    return emptySession();
  }
}
