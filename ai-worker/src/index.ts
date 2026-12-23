import { Env } from "./env";
import { withCors } from "./cors";
import { jsonResp } from "./gemini";
import { verifyApiKey } from "./auth";
import { verifyApp } from "./app-auth";
import { handleCompareApplicants } from "./routes/compare";
import { handleGenerate } from "./routes/generate";
import { handleSummary } from "./routes/summary";
import { handleFeedback } from "./routes/feedback";
import { handleSEO } from "./routes/seo";
import { handleRefine } from "./routes/refine";
import { handleMatchCompanies, handleMatchBatch } from "./routes/match";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");

    if (request.method === "OPTIONS") {
      return await withCors(new Response(null, { status: 204 }), env, origin);
    }

    try {
      if (request.headers.has("X-Client-Id") || request.headers.has("X-Client-Secret")) {
        const app = await verifyApp(request, env);
        if (!app.ok) return await withCors(jsonResp({ error: "Unauthorized" }, 401, origin), env, origin);
      }

      if (url.pathname.startsWith("/api/ai/")) {
        if (!verifyApiKey(request, env)) {
          return await withCors(jsonResp({ error: "Unauthorized" }, 401, origin), env, origin);
        }
        if (request.method !== "POST") {
          return await withCors(jsonResp({ error: "Method not allowed" }, 405, origin), env, origin);
        }
      }

      let response: Response;
      if (url.pathname === "/api/ai/compare" && request.method === "POST") {
        response = await handleCompareApplicants(request, env, origin);
      } else if (url.pathname === "/api/ai/generate" && request.method === "POST") {
        response = await handleGenerate(request, env, origin);
      } else if (url.pathname === "/api/ai/summary" && request.method === "POST") {
        response = await handleSummary(request, env, origin);
      } else if (url.pathname === "/api/ai/feedback" && request.method === "POST") {
        response = await handleFeedback(request, env, origin);
      } else if (url.pathname === "/api/ai/seo" && request.method === "POST") {
        response = await handleSEO(request, env, origin);
      } else if (url.pathname === "/api/ai/refine" && request.method === "POST") {
        response = await handleRefine(request, env, origin);
      } else if (url.pathname === "/api/ai/match-companies" && request.method === "POST") {
        response = await handleMatchCompanies(request, env, origin);
      } else if (url.pathname === "/api/ai/match-batch" && request.method === "POST") {
        response = await handleMatchBatch(request, env, origin);
      } else {
        response = jsonResp({ error: "Not found" }, 404, origin);
      }
      return await withCors(response, env, origin);
    } catch (err) {
      console.error("AI worker error:", err instanceof Error ? err.message : String(err));
      return await withCors(jsonResp({ error: "Internal server error" }, 500, origin), env, origin);
    }
  },
};
