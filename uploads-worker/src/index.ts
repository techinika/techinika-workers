import { Env } from "./env";
import { corsHeaders, jsonResp } from "./cors";
import { handleUpload } from "./routes/upload";
import { handleAsset } from "./routes/serve";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env, origin) });
    }

    try {
      if (url.pathname === "/api/upload" && request.method === "POST") {
        return await handleUpload(request, env, origin);
      }

      if (
        (request.method === "GET" || request.method === "HEAD") &&
        !url.pathname.startsWith("/api/")
      ) {
        return await handleAsset(request, env);
      }

      return jsonResp({ error: "Not found" }, 404, origin);
    } catch (err) {
      console.error("Uploads worker error:", err);
      return jsonResp({ error: "Internal server error" }, 500, origin);
    }
  },
};
