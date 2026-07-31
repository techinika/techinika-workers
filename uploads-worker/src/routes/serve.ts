import { Env } from "../env";

export async function handleAsset(request: Request, env: Env): Promise<Response> {
  let key: string;
  try {
    key = decodeURIComponent(new URL(request.url).pathname.replace(/^\/+/, ""));
  } catch {
    return new Response("Not found", { status: 404 });
  }

  if (!key) {
    return new Response("Not found", { status: 404 });
  }

  const object = await env.UPLOADS.get(key);
  if (!object) {
    return new Response("Not found", { status: 404 });
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("Access-Control-Allow-Origin", "*");

  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}
