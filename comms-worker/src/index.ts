import { Env } from "./env";
import { jsonResp, withCors } from "./cors";
import { verifyWorkerApiKey } from "./auth";
import { verifyApp } from "./app-auth";
import { handleSendEmail } from "./routes/send-email";
import { handleSendBatch } from "./routes/send-batch";
import { handleSubscriptionCheck } from "./routes/subscription-check";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");

    if (request.method === "OPTIONS") {
      return await withCors(new Response(null, { status: 204 }), env, origin);
    }

    try {
      if (request.headers.has("X-Client-Id") || request.headers.has("X-Client-Secret")) {
        const app = await verifyApp(request, env);
        if (!app.ok) return await withCors(jsonResp({ error: "Unauthorized" }, 401, origin, env), env, origin);
      }

      if (url.pathname.startsWith("/api/")) {
        if (!verifyWorkerApiKey(request, env)) {
          return await withCors(jsonResp({ error: "Unauthorized" }, 401, origin, env), env, origin);
        }
      }

      let response: Response;
      if (url.pathname === "/api/send-email" && request.method === "POST") {
        response = await handleSendEmail(request, env, origin);
      } else if (url.pathname === "/api/send-batch" && request.method === "POST") {
        response = await handleSendBatch(request, env, origin);
      } else if (url.pathname === "/api/subscription-check" && request.method === "GET") {
        response = await handleSubscriptionCheck(request, env, origin);
      } else if (url.pathname === "/api/send-email" || url.pathname === "/api/send-batch" || url.pathname === "/api/subscription-check") {
        response = jsonResp({ error: "Method not allowed" }, 405, origin, env);
      } else {
        response = jsonResp({ error: "Not found" }, 404, origin, env);
      }
      return await withCors(response, env, origin);
    } catch (err) {
      console.error("Comms worker error:", err instanceof Error ? err.message : String(err));
      return await withCors(jsonResp({ error: "Internal server error" }, 500, origin, env), env, origin);
    }
  },
};
