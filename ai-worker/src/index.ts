import { Env } from "./env";
import { corsHeaders } from "./cors";
import { jsonResp } from "./gemini";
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
      return new Response(null, { status: 204, headers: corsHeaders(env, origin) });
    }

    try {
      if (url.pathname === "/api/ai/compare" && request.method === "POST") {
        return await handleCompareApplicants(request, env, origin);
      }
      if (url.pathname === "/api/ai/generate" && request.method === "POST") {
        return await handleGenerate(request, env, origin);
      }
      if (url.pathname === "/api/ai/summary" && request.method === "POST") {
        return await handleSummary(request, env, origin);
      }
      if (url.pathname === "/api/ai/feedback" && request.method === "POST") {
        return await handleFeedback(request, env, origin);
      }
      if (url.pathname === "/api/ai/seo" && request.method === "POST") {
        return await handleSEO(request, env, origin);
      }
      if (url.pathname === "/api/ai/refine" && request.method === "POST") {
        return await handleRefine(request, env, origin);
      }
      if (url.pathname === "/api/ai/match-companies" && request.method === "POST") {
        return await handleMatchCompanies(request, env, origin);
      }
      if (url.pathname === "/api/ai/match-batch" && request.method === "POST") {
        return await handleMatchBatch(request, env, origin);
      }

      return jsonResp({ error: "Not found" }, 404, origin);
    } catch (err) {
      console.error("AI worker error:", err);
      return jsonResp({ error: "Internal server error" }, 500, origin);
    }
  },
};
