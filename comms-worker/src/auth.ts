import { Env } from "./env";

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

  const cookieHeader = request.headers.get("Cookie") || "";
  const authHeader = request.headers.get("Authorization") || "";
  try {
    const res = await fetch(`${env.AUTH_URL}/api/auth/status`, {
      method: "GET",
      headers: { Cookie: cookieHeader, Authorization: authHeader },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const data = await res.json() as { authenticated?: boolean };
      return data.authenticated === true;
    }
  } catch {}
  return false;
}
