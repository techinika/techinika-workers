import { Env } from "../env";
import { jsonResp } from "../cors";
import { verifyApiKey } from "../auth";
import { optimizeLossless } from "../optimize";

function typeFromName(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.match(/\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/)) return "image";
  if (lower.match(/\.(mp4|webm|mov|avi|mkv)$/)) return "video";
  return "doc";
}

function sanitizeSegment(segment: string): string {
  return segment.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-");
}

function publicUrl(env: Env, key: string): string {
  const base = env.ASSETS_URL.replace(/\/+$/, "");
  return `${base}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

export async function handleUpload(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!verifyApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  try {
    const contentType = request.headers.get("Content-Type") || "";

    let file: Blob;
    let fileName: string;
    let folder: string | undefined;
    let authorId: string | null = null;
    let record = false;
    let optimize = true;

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const f = formData.get("file") as File | null;
      folder = (formData.get("folder") as string) || undefined;
      authorId = (formData.get("authorId") as string) || null;
      record = formData.get("record") === "true";
      optimize = formData.get("optimize") !== "false";
      if (!f) {
        return jsonResp({ error: "No file provided" }, 400, origin);
      }
      file = f;
      fileName = f.name || "upload";
    } else {
      const body = await request.json() as {
        file?: string | { data: string };
        fileName?: string;
        folder?: string;
        authorId?: string;
        record?: boolean;
        optimize?: boolean;
      };
      fileName = body.fileName || "upload";
      folder = body.folder || undefined;
      authorId = body.authorId || null;
      record = body.record === true;
      optimize = body.optimize !== false;

      if (!body.file) {
        return jsonResp({ error: "No file provided" }, 400, origin);
      }

      const dataStr = typeof body.file === "string" ? body.file : body.file.data;
      const base64Match = dataStr.match(/^data:([^;]+);base64,(.+)$/);
      if (base64Match) {
        const bytes = Uint8Array.from(atob(base64Match[2]), (c) => c.charCodeAt(0));
        file = new Blob([bytes], { type: base64Match[1] });
      } else {
        const bytes = Uint8Array.from(atob(dataStr), (c) => c.charCodeAt(0));
        file = new Blob([bytes], { type: "application/octet-stream" });
      }
    }

    let optimized = false;
    if (optimize && typeFromName(fileName) === "image") {
      const result = await optimizeLossless(file);
      file = result.blob;
      optimized = result.optimized;
    }

    const name = fileName || "upload";
    const folderSegment = folder ? sanitizeSegment(folder.replace(/^\/+|\/+$/g, "")) : "";
    const uniqueId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const key = folderSegment
      ? `${folderSegment}/${uniqueId}-${sanitizeSegment(name)}`
      : `${uniqueId}-${sanitizeSegment(name)}`;

    await env.UPLOADS.put(key, file.stream(), {
      httpMetadata: { contentType: file.type || "application/octet-stream" },
      customMetadata: { originalName: name },
    });

    const url = publicUrl(env, key);

    let assetId: string | null = null;
    if (record) {
      const fileType = typeFromName(fileName);
      const insertRes = await fetch(`${env.SUPABASE_URL}/rest/v1/assets`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: env.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`,
          Prefer: "return=representation",
        },
        body: JSON.stringify({
          name,
          url,
          type: fileType,
          views: 0,
          author_id: authorId || null,
        }),
      });

      if (!insertRes.ok) {
        const errText = await insertRes.text();
        console.error("Supabase asset insert failed:", errText);
        return jsonResp({ error: "Failed to create asset record" }, 500, origin);
      }

      const asset = (await insertRes.json()) as Array<{ id: string }>;
      assetId = asset[0]?.id ?? null;
    }

    return jsonResp(
      {
        url,
        name,
        fileType: typeFromName(fileName),
        optimized,
        ...(assetId ? { asset_id: assetId } : {}),
      },
      200,
      origin,
    );
  } catch (error) {
    console.error("Upload error:", error);
    return jsonResp({ error: "Upload failed" }, 500, origin);
  }
}
