import { Env } from "./env";
import { corsHeaders, jsonResp } from "./cors";
import { handleSendEmail } from "./routes/send-email";
import { handleSendBatch } from "./routes/send-batch";
import { handleSubscriptionCheck } from "./routes/subscription-check";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env, origin) });
    }

    try {
      if (url.pathname === "/api/send-email" && request.method === "POST") {
        return await handleSendEmail(request, env, origin);
      }

      if (url.pathname === "/api/send-batch" && request.method === "POST") {
        return await handleSendBatch(request, env, origin);
      }

      if (url.pathname === "/api/subscription-check" && request.method === "GET") {
        return await handleSubscriptionCheck(request, env, origin);
      }

      return jsonResp({ error: "Not found" }, 404, origin);
    } catch (err) {
      console.error("Comms worker error:", err);
      return jsonResp({ error: "Internal server error" }, 500, origin);
    }
  },
};
