import { Env } from "./env";
import { routeEvents } from "./routes/events";
import { routeOpportunities } from "./routes/opportunities";
import { routeCompanies } from "./routes/companies";
import { routeAssets } from "./routes/assets";
import { jsonResp } from "./supabase";
import { corsHeaders, withCors } from "./cors";

const DEFAULT_TTL = 60;

function cacheTtl(env: Env): number {
  const parsed = parseInt(env.API_CACHE_TTL || "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_TTL;
}

async function serveCached(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  handler: () => Promise<Response>,
): Promise<Response> {
  const hasCredentials =
    request.headers.has("Origin") ||
    request.headers.has("Cookie") ||
    request.headers.has("Authorization") ||
    request.headers.has("X-API-Key");
  const cacheable = request.method === "GET" && !hasCredentials;

  if (!cacheable) {
    return handler();
  }

  const cache = caches.default;
  const cacheKey = new Request(request.url);
  const cached = await cache.match(cacheKey);
  if (cached) {
    return cached;
  }

  const response = await handler();
  if (response.status === 200) {
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", `public, max-age=${cacheTtl(env)}`);
    const fresh = new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
    ctx.waitUntil(cache.put(cacheKey, fresh.clone()));
    return fresh;
  }

  return response;
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    url.pathname = url.pathname.replace(/\/+/g, "/");
    const origin = request.headers.get("Origin");

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env, origin) });
    }

    const handle = async (): Promise<Response> => {
      // Events routes
      const eventResponse = await routeEvents(request, env, url, origin);
      if (eventResponse) return eventResponse;

      // Opportunities routes
      const oppResponse = await routeOpportunities(request, env, url, origin);
      if (oppResponse) return oppResponse;

      // Companies routes
      const compResponse = await routeCompanies(request, env, url, origin);
      if (compResponse) return compResponse;

      // Assets routes
      const assetResponse = routeAssets(request, env, url, origin);
      if (assetResponse) return assetResponse;

      return jsonResp({ error: "Not found" }, 404, origin);
    };

    try {
      const response = await serveCached(request, env, ctx, handle);
      return withCors(response, env, origin);
    } catch (err) {
      console.error("Worker error:", err);
      return withCors(jsonResp({ error: "Internal server error" }, 500, origin), env, origin);
    }
  },
};
