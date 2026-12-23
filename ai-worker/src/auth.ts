import { Env } from "./env";
import { verifyUserSession } from "./user-session";

export function verifyApiKey(request: Request, env: Env): boolean {
  const apiKey = request.headers.get("X-API-Key");
  return !!env.WORKER_API_KEY && apiKey === env.WORKER_API_KEY;
}

export function verifyAuth(request: Request, env: Env): Promise<boolean> | boolean {
  if (verifyApiKey(request, env)) return true;

  const cookieHeader = request.headers.get("Cookie") || "";
  const authHeader = request.headers.get("Authorization") || "";
  try {
    return (async () => {
      const res = await fetch(`${env.AUTH_URL}/api/auth/status`, {
        method: "GET",
        headers: { Cookie: cookieHeader, Authorization: authHeader },
      });
      if (res.ok) {
        const data = await res.json() as { authenticated?: boolean };
        return data.authenticated === true;
      }
      return false;
    })();
  } catch {
    return false;
  }
}
