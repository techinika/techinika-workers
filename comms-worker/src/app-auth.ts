import { Env } from "./env";

type AuthAppRow = Record<string, unknown>;

const CACHE_MS = 60_000;
let cached: { at: number; key: string; origins: string[] } | null = null;

function sbHeaders(env: Env): Record<string, string> {
  return {
    apikey: env.SUPABASE_ANON_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`,
    "Content-Type": "application/json",
  };
}

function toOriginList(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[\s,]+/)
      : [];
  const out: string[] = [];
  for (const item of values) {
    if (typeof item !== "string") continue;
    const origin = item.trim().replace(/\/+$/, "");
    try {
      const parsed = new URL(origin);
      const allowedProtocol = parsed.protocol === "https:" || (parsed.protocol === "http:" && /^localhost(?::\d+)?$|^127\.0\.0\.1(?::\d+)?$/.test(parsed.host));
      if (allowedProtocol && !parsed.username && !parsed.password) {
        const normalized = parsed.origin;
        if (!out.includes(normalized)) out.push(normalized);
      }
    } catch {}
  }
  return out;
}

async function selectAllowedOrigins(env: Env): Promise<string[]> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY) return [];
  const queries = [
    "active=eq.true&select=allowed_origins&limit=1000",
    "is_active=eq.true&select=allowed_origins&limit=1000",
    "select=allowed_origins,active,is_active&limit=1000",
  ];
  for (const query of queries) {
    try {
      const res = await fetch(`${env.SUPABASE_URL}/rest/v1/auth_apps?${query}`, {
        headers: sbHeaders(env),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) continue;
      const rows = await res.json() as AuthAppRow[];
      const origins: string[] = [];
      for (const row of rows) {
        const active = row.active ?? row.is_active;
        if (active === false) continue;
        for (const origin of toOriginList(row.allowed_origins)) {
          if (!origins.includes(origin)) origins.push(origin);
        }
      }
      if (origins.length > 0) return origins;
    } catch {}
  }
  return [];
}

export async function getRegisteredAllowedOrigins(env: Env): Promise<string[]> {
  const key = `${env.SUPABASE_URL || ""}|${env.SUPABASE_SERVICE_KEY || ""}`;
  if (cached && cached.key === key && Date.now() - cached.at < CACHE_MS) return cached.origins;
  const origins = await selectAllowedOrigins(env);
  cached = { at: Date.now(), key, origins };
  return origins;
}

export function isTechinikaOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      url.protocol === "https:" &&
      (url.hostname === "techinika.com" || url.hostname.endsWith(".techinika.com")) &&
      !url.username &&
      !url.password &&
      url.port === ""
    );
  } catch {
    return false;
  }
}

export function isAllowedCorsOrigin(origin: string | null, registered: string[] = []): boolean {
  if (!origin) return true;
  const cleaned = origin.trim().replace(/\/+$/, "");
  return isTechinikaOrigin(cleaned) || registered.includes(cleaned);
}

export type AppVerification =
  | { ok: true; clientId: string; allowedOrigins: string[]; via: "headers" | "token" }
  | { ok: false };

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function secretMatches(row: AuthAppRow, secret: string, hash: string): boolean {
  const candidates = [row.client_secret, row.secret, row.client_secret_hash, row.secret_hash, row.client_secret_digest]
    .filter((v): v is string => typeof v === "string" && !!v.trim());
  for (const candidate of candidates) {
    const value = candidate.trim();
    if (value === hash) return true;
    if (/^[a-f0-9]{64}$/i.test(value)) {
      if (constantTimeEqual(value.toLowerCase(), hash)) return true;
    } else if (constantTimeEqual(value, secret)) {
      return true;
    }
  }
  return false;
}

function appActive(row: AuthAppRow): boolean {
  const active = row.active ?? row.is_active ?? row.enabled;
  return active === undefined || active === true || active === "true";
}

async function verifyViaHeaders(env: Env, clientId: string, secret: string): Promise<AppVerification> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY) return { ok: false };
  const hash = await sha256Hex(secret);
  const queries = [
    `client_id=eq.${encodeURIComponent(clientId)}&active=eq.true&select=*&limit=1`,
    `client_id=eq.${encodeURIComponent(clientId)}&is_active=eq.true&select=*&limit=1`,
    `client_id=eq.${encodeURIComponent(clientId)}&select=*&limit=1`,
  ];
  for (const query of queries) {
    try {
      const res = await fetch(`${env.SUPABASE_URL}/rest/v1/auth_apps?${query}`, {
        headers: sbHeaders(env),
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) continue;
      const rows = await res.json() as AuthAppRow[];
      const row = rows[0];
      if (!row || !appActive(row)) continue;
      if (!secretMatches(row, secret, hash)) continue;
      return { ok: true, clientId, allowedOrigins: toOriginList(row.allowed_origins), via: "headers" };
    } catch {}
  }
  return { ok: false };
}

async function verifyViaTokenEndpoint(env: Env, clientId: string, secret: string): Promise<AppVerification> {
  const url = envTokenUrl(env) || "https://auth.techinika.com/api/apps/token";
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId, client_id: clientId, clientSecret: secret, client_secret: secret }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { ok: false };
    const data = await res.json() as Record<string, unknown>;
    if (data.active === false || data.is_active === false || data.valid === false || data.ok === false) return { ok: false };
    const app = (data.app && typeof data.app === "object" ? data.app : data) as AuthAppRow;
    return {
      ok: true,
      clientId,
      allowedOrigins: toOriginList(app.allowed_origins),
      via: "token",
    };
  } catch {
    return { ok: false };
  }
}

function envTokenUrl(env: Env): string | null {
  const withEnv = env as Env & { AUTH_URL?: string; AUTH_TOKEN_URL?: string };
  return withEnv.AUTH_TOKEN_URL || (withEnv.AUTH_URL ? `${withEnv.AUTH_URL.replace(/\/+$/, "")}/api/apps/token` : null);
}

export async function verifyApp(request: Request, env: Env): Promise<AppVerification> {
  const clientId = request.headers.get("X-Client-Id")?.trim();
  const secret = request.headers.get("X-Client-Secret")?.trim();
  if (!clientId || !secret) return { ok: false };

  const viaHeaders = await verifyViaHeaders(env, clientId, secret);
  if (viaHeaders.ok) return viaHeaders;
  return verifyViaTokenEndpoint(env, clientId, secret);
}

export async function verifyAppToken(request: Request, _env: Env): Promise<AppVerification> {
  const auth = request.headers.get("Authorization") || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return { ok: false };
  const token = match[1].trim();
  try {
    const res = await fetch("https://auth.techinika.com/api/apps/token", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { ok: false };
    const data = await res.json() as Record<string, unknown>;
    if (data.active === false || data.is_active === false || data.valid === false || data.ok === false) return { ok: false };
    const app = (data.app && typeof data.app === "object" ? data.app : data) as AuthAppRow;
    const clientId = typeof app.client_id === "string" ? app.client_id : (typeof data.client_id === "string" ? data.client_id : "token");
    return { ok: true, clientId, allowedOrigins: toOriginList(app.allowed_origins), via: "token" };
  } catch {
    return { ok: false };
  }
}
