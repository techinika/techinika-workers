import { Env } from "./env";

export function verifyApiKey(request: Request, env: Env): boolean {
  const apiKey = request.headers.get("X-API-Key");
  return !!env.WORKER_API_KEY && apiKey === env.WORKER_API_KEY;
}
