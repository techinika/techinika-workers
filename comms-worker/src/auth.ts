import { Env } from "./env";
import { verifyUserSession } from "./user-session";

export function verifyWorkerApiKey(request: Request, env: Env): boolean {
  const expected = env.WORKER_API_KEY;
  if (!expected) return false;
  const apiKey = request.headers.get("X-API-Key");
  if (apiKey && apiKey === expected) return true;
  const auth = request.headers.get("Authorization") || "";
  if (auth === `Bearer ${expected}`) return true;
  return false;
}


export async function verifyAuth(request: Request, env: Env): Promise<boolean> {
  if (verifyWorkerApiKey(request, env)) return true;
  const session = await verifyUserSession(request, env);
  return session.authenticated && session.active;
}
