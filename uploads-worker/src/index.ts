import { Env } from "./env";
import { jsonResp, withCors } from "./cors";
import { verifyApp } from "./app-auth";
import { handleUpload } from "./routes/upload";
import { handleAsset } from "./routes/serve";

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

      let response: Response;
      if (url.pathname === "/api/upload" && request.method === "POST") {
        response = await handleUpload(request, env, origin);
      } else if (
        (request.method === "GET" || request.method === "HEAD") &&
        !url.pathname.startsWith("/api/")
      ) {
        return await handleAsset(request, env);
      } else {
        response = jsonResp({ error: "Not found" }, 404, origin);
      }
      return await withCors(response, env, origin);
    } catch (err) {
      console.error("Uploads worker error:", err instanceof Error ? err.message : String(err));
      return await withCors(jsonResp({ error: "Internal server error" }, 500, origin), env, origin);
    }
  },
};
