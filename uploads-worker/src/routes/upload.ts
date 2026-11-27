import { Env } from "../env";
import { jsonResp } from "../cors";
import { verifyApiKey } from "../auth";
import { optimizeLossless } from "../optimize";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const MAX_REQUEST_OVERHEAD_BYTES = 6 * 1024 * 1024;

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/svg+xml",
  "image/avif",
]);

const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

const DOCUMENT_MIME_TYPES: Record<string, string[]> = {
  pdf: ["application/pdf"],
  doc: ["application/msword", "application/vnd.ms-word"],
  docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
};

type ValidationResult = { ok: true } | { ok: false; status: number; error: string };
type FolderResult = { ok: true; folder?: string } | { ok: false; error: string };

function typeFromName(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.match(/\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/)) return "image";
  if (lower.match(/\.(mp4|webm|mov|avi|mkv)$/)) return "video";
  return "doc";
}

function documentExtension(fileName: string): string | null {
  const match = fileName.toLowerCase().match(/\.(pdf|doc|docx)$/);
  return match ? match[1] : null;
}

function validateImage(fileName: string, file: Blob): ValidationResult {
  const mime = file.type.trim().toLowerCase();
  const extension = fileName.toLowerCase().match(/\.([^.]+)$/)?.[1] || "";
  const isImage = mime.startsWith("image/") || typeFromName(fileName) === "image";
  if (!isImage) return { ok: true };

  if (mime && mime !== "application/octet-stream") {
    return ALLOWED_IMAGE_MIME_TYPES.has(mime)
      ? { ok: true }
      : { ok: false, status: 400, error: "Unsupported image type" };
  }

  const expectedMime = IMAGE_MIME_BY_EXTENSION[extension];
  return expectedMime && ALLOWED_IMAGE_MIME_TYPES.has(expectedMime)
    ? { ok: true }
    : { ok: false, status: 400, error: "Unsupported image type" };
}

function validateDocument(fileName: string, file: Blob): ValidationResult {
  const extension = documentExtension(fileName);
  if (!extension) return { ok: true };
  if (file.size > MAX_DOCUMENT_BYTES) {
    return { ok: false, status: 413, error: "Documents must be 5MB or smaller" };
  }

  const mime = file.type.trim().toLowerCase();
  const allowed = DOCUMENT_MIME_TYPES[extension] || [];
  if (mime && mime !== "application/octet-stream" && !allowed.includes(mime)) {
    return { ok: false, status: 400, error: "Unsupported document type" };
  }
  return { ok: true };
}

function normalizeFolder(value: string | undefined): FolderResult {
  if (!value) return { ok: true };
  const trimmed = value.trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed) return { ok: false, error: "Invalid folder path" };

  const segments = trimmed.split("/");
  if (segments.length > 5) return { ok: false, error: "Invalid folder path" };

  const safe: string[] = [];
  for (const raw of segments) {
    const segment = raw.trim().replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-");
    if (!segment || segment === "." || segment === ".." || segment.length > 128) {
      return { ok: false, error: "Invalid folder path" };
    }
    safe.push(segment);
  }
  return { ok: true, folder: safe.join("/") };
}

function formString(formData: FormData, key: string): string | undefined {
  const value = formData.get(key);
  return typeof value === "string" && value ? value : undefined;
}

function sanitizeSegment(segment: string): string {
  return segment.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-");
}

function publicUrl(env: Env, key: string): string {
  const base = (env.ASSETS_URL || "https://assets.techinika.com").replace(/\/+$/, "");
  return `${base}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

export async function handleUpload(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!verifyApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_BYTES + MAX_REQUEST_OVERHEAD_BYTES) {
    return jsonResp({ error: "Files must be 10MB or smaller" }, 413, origin);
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
      const f = formData.get("file");
      folder = formString(formData, "folder");
      authorId = formString(formData, "authorId") || null;
      record = formData.get("record") === "true";
      optimize = formData.get("optimize") !== "false";
      if (!f || typeof f === "string") {
        return jsonResp({ error: "No file provided" }, 400, origin);
      }
      file = f;
      fileName = (f as File).name || "upload";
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

      const dataStr = typeof body.file === "string" ? body.file : typeof body.file.data === "string" ? body.file.data : "";
      if (!dataStr) {
        return jsonResp({ error: "No file provided" }, 400, origin);
      }
      const base64Match = dataStr.match(/^data:([^;]+);base64,(.+)$/);
      if (base64Match) {
        const bytes = Uint8Array.from(atob(base64Match[2]), (c) => c.charCodeAt(0));
        file = new Blob([bytes], { type: base64Match[1] });
      } else {
        const bytes = Uint8Array.from(atob(dataStr), (c) => c.charCodeAt(0));
        file = new Blob([bytes], { type: "application/octet-stream" });
      }
    }

    const normalizedFolder = normalizeFolder(folder);
    if (!normalizedFolder.ok) {
      return jsonResp({ error: normalizedFolder.error }, 400, origin);
    }
    const safeFolder = normalizedFolder.folder;

    if (file.size > MAX_UPLOAD_BYTES) {
      return jsonResp({ error: "Files must be 10MB or smaller" }, 413, origin);
    }

    if (safeFolder?.startsWith("applications/") && !documentExtension(fileName)) {
      return jsonResp({ error: "Only PDF, DOC, and DOCX files are allowed in application folders" }, 400, origin);
    }

    const image = validateImage(fileName, file);
    if (!image.ok) {
      return jsonResp({ error: image.error }, image.status, origin);
    }

    const document = validateDocument(fileName, file);
    if (!document.ok) {
      return jsonResp({ error: document.error }, document.status, origin);
    }

    let optimized = false;
    if (optimize && typeFromName(fileName) === "image") {
      const result = await optimizeLossless(file);
      file = result.blob;
      optimized = result.optimized;
    }

    const name = fileName || "upload";
    const uniqueId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const key = safeFolder
      ? `${safeFolder}/${uniqueId}-${sanitizeSegment(name)}`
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
        asset_id: assetId,
      },
      200,
      origin,
    );
  } catch (error) {
    console.error("Upload error:", error);
    return jsonResp({ error: "Upload failed" }, 500, origin);
  }
}
