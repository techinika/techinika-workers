import { Env } from "./env";
import { getRegisteredAllowedOrigins, isTechinikaOrigin } from "./app-auth";

function normalizeOrigin(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

export function corsHeaders(
  env: Env | undefined,
  origin: string | null,
  registeredOrigins: string[] = [],
): Record<string, string> {
  const cleaned = origin ? normalizeOrigin(origin) : "";
  const configured = env?.ALLOWED_ORIGINS
    ? env.ALLOWED_ORIGINS.split(",").map(normalizeOrigin).filter(Boolean)
    : [];
  const registered = registeredOrigins.map(normalizeOrigin);
  const allowed = !!cleaned && (
    isTechinikaOrigin(cleaned) ||
    configured.includes(cleaned) ||
    registered.includes(cleaned)
  );
  return {
    ...(allowed ? { "Access-Control-Allow-Origin": cleaned } : {}),
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, X-Client-Id, X-Client-Secret",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

export async function withCors(response: Response, env: Env | undefined, origin: string | null): Promise<Response> {
  const registeredOrigins = env ? await getRegisteredAllowedOrigins(env).catch(() => []) : [];
  return applyCors(response, env, origin, registeredOrigins);
}

export function applyCors(
  response: Response,
  env: Env | undefined,
  origin: string | null,
  registeredOrigins: string[] = [],
): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(env, origin, registeredOrigins))) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function jsonResp(
  data: unknown,
  status = 200,
  origin: string | null = null,
  env?: Env,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders(env, origin),
    },
  });
}
