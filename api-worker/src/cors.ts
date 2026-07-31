import { Env } from "./env";

const DEFAULT_ORIGINS =
  "https://org.techinika.com,https://techinika.com,https://admin.techinika.com,http://localhost:3000,http://localhost:3001";

export function corsHeaders(env: Env | undefined, origin: string | null): Record<string, string> {
  const allowed = (env?.ALLOWED_ORIGINS || DEFAULT_ORIGINS)
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  const allowOrigin = origin && allowed.includes(origin) ? origin : allowed[0];
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Max-Age": "86400",
  };
}
