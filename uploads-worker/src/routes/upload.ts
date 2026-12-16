import { Env } from "../env";
import { jsonResp } from "../cors";
import { verifyApiKey } from "../auth";
import { optimizeLossless } from "../optimize";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024; // safe limit for CVs/PDFs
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

function imageExtension(fileName: string): string | null {
  const match = fileName.toLowerCase().match(/\.([^.]+)$/);
  const ext = match?.[1] || "";
  return IMAGE_MIME_BY_EXTENSION[ext] ? ext : null;
}

function detectImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return "image/gif";
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x41 && bytes[9] === 0x56 && bytes[10] === 0x49 && bytes[11] === 0x46) return "image/avif"; // sometimes avif in riff; fall through to ftyp below
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (brand === "avif" || brand === "avis" || brand === "heic" || brand === "mif1") return "image/avif";
  }
  // SVG: allow if looks like XML/SVG text (no binary)
  const head = new TextDecoder().decode(bytes.slice(0, 256)).trim().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "image/svg+xml";
  return null;
}

function detectDocMime(bytes: Uint8Array, ext: string): boolean {
  if (ext === "pdf") {
    return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d; // %PDF-
  }
  if (ext === "docx") {
    // ZIP container (PK..)
    return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) && (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08);
  }
  if (ext === "doc") {
    // OLE compound file
    return bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0 && bytes[4] === 0xa1 && bytes[5] === 0xb1 && bytes[6] === 0x1a && bytes[7] === 0xe1;
  }
  return false;
}

function stripJpegExif(bytes: Uint8Array): Uint8Array {
  if (!(bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) return bytes;
  const out: number[] = [0xff, 0xd8];
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) { // malformed, keep rest
      for (let j = i; j < bytes.length; j++) out.push(bytes[j]);
      return new Uint8Array(out);
    }
    // skip fill bytes
    while (i < bytes.length && bytes[i] === 0xff) i++;
    if (i >= bytes.length) break;
    const marker = bytes[i++];
    if (marker === 0xd9) { out.push(0xff, 0xd9); break; } // EOI
    if (marker === 0xda) { // SOS: copy rest as-is
      out.push(0xff, 0xda);
      for (let j = i; j < bytes.length; j++) out.push(bytes[j]);
      return new Uint8Array(out);
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { // no length
      out.push(0xff, marker);
      continue;
    }
    if (i + 2 > bytes.length) break;
    const segLen = (bytes[i] << 8) | bytes[i + 1];
    if (segLen < 2 || i + segLen > bytes.length) {
      for (let j = i - 2; j < bytes.length; j++) out.push(bytes[j]);
      return new Uint8Array(out);
    }
    const isApp1 = marker === 0xe1;
    const payload = bytes.slice(i + 2, i + segLen);
    const isExif = payload.length >= 6 && payload[0] === 0x45 && payload[1] === 0x78 && payload[2] === 0x69 && payload[3] === 0x66 && payload[4] === 0x00 && payload[5] === 0x00;
    const isXmp = payload.length >= 28 && new TextDecoder().decode(payload.slice(0, 28)).startsWith("http://ns.adobe.com/xap/1.0/");
    if (!(isApp1 && (isExif || isXmp))) {
      out.push(0xff, marker);
      for (let j = i; j < i + segLen; j++) out.push(bytes[j]);
    }
    i += segLen;
  }
  return new Uint8Array(out);
}

async function stripImageMetadata(file: Blob, mime: string): Promise<Blob> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (mime === "image/jpeg") {
      const stripped = stripJpegExif(bytes);
      if (stripped.byteLength !== bytes.byteLength) return new Blob([stripped], { type: mime });
      return file;
    }
    if (mime === "image/png") {
      // optimizeLossless already strips non-keep chunks incl. eXIf/tEXt/iTXt/zTXt; do a light strip here too
      const stripped = stripPngMetadata(bytes);
      return stripped.byteLength !== bytes.byteLength ? new Blob([stripped], { type: mime }) : file;
    }
    if (mime === "image/webp") {
      const stripped = stripWebpExif(bytes);
      return stripped.byteLength !== bytes.byteLength ? new Blob([stripped], { type: mime }) : file;
    }
    return file;
  } catch {
    return file;
  }
}

function stripPngMetadata(bytes: Uint8Array): Uint8Array {
  const sig = [137,80,78,71,13,10,26,10];
  if (bytes.length < 8 || !sig.every((v, i) => bytes[i] === v)) return bytes;
  const keep = new Set(["IHDR","PLTE","tRNS","IDAT","IEND","gAMA","sRGB","cHRM","sBIT","pHYs"]);
  const out: number[] = [...sig];
  let i = 8;
  while (i + 12 <= bytes.length) {
    const len = (bytes[i] << 24) | (bytes[i+1] << 16) | (bytes[i+2] << 8) | bytes[i+3];
    const type = String.fromCharCode(bytes[i+4], bytes[i+5], bytes[i+6], bytes[i+7]);
    const total = 12 + len;
    if (i + total > bytes.length) return bytes;
    if (keep.has(type)) { for (let j = 0; j < total; j++) out.push(bytes[i + j]); }
    i += total;
    if (type === "IEND") break;
  }
  return out.length === bytes.length ? bytes : new Uint8Array(out);
}

function stripWebpExif(bytes: Uint8Array): Uint8Array {
  // RIFF....WEBP then chunks; drop EXIF/XMP chunks
  if (bytes.length < 12) return bytes;
  const tag = String.fromCharCode(bytes[0],bytes[1],bytes[2],bytes[3],bytes[8],bytes[9],bytes[10],bytes[11]);
  if (tag !== "RIFFWEBP") return bytes;
  const out: number[] = [];
  for (let j = 0; j < 12; j++) out.push(bytes[j]);
  let i = 12;
  let changed = false;
  while (i + 8 <= bytes.length) {
    const ctype = String.fromCharCode(bytes[i],bytes[i+1],bytes[i+2],bytes[i+3]);
    const clen = bytes[i+4] | (bytes[i+5] << 8) | (bytes[i+6] << 16) | (bytes[i+7] << 24);
    const padded = clen + (clen % 2);
    if (i + 8 + padded > bytes.length) { // copy rest
      for (let j = i; j < bytes.length; j++) out.push(bytes[j]);
      break;
    }
    if (ctype === "EXIF" || ctype === "XMP ") { changed = true; i += 8 + padded; continue; }
    for (let j = 0; j < 8 + padded; j++) out.push(bytes[i + j]);
    i += 8 + padded;
  }
  if (!changed) return bytes;
  // fix RIFF size
  const riffSize = out.length - 8;
  out[4] = riffSize & 0xff; out[5] = (riffSize >> 8) & 0xff; out[6] = (riffSize >> 16) & 0xff; out[7] = (riffSize >> 24) & 0xff;
  return new Uint8Array(out);
}

function normalizeFolder(value: string | undefined): FolderResult {
  if (!value) return { ok: true };
  const trimmed = value.trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed) return { ok: false, error: "Invalid folder path" };

  const segments = trimmed.split("/");
  if (segments.length > 6) return { ok: false, error: "Invalid folder path" };

  const safe: string[] = [];
  for (const raw of segments) {
    const segment = raw.trim().replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-");
    if (!segment || segment === "." || segment === ".." || segment.length > 128) {
      return { ok: false, error: "Invalid folder path" };
    }
    safe.push(segment);
  }
  const folder = safe.join("/");
  // allow common app folders (companies/<id>, events/<id>, speakers/<id>, applications/<id>, etc.)
  if (!/^[a-zA-Z0-9._-]+(\/[a-zA-Z0-9._-]+)*$/.test(folder)) return { ok: false, error: "Invalid folder path" };
  return { ok: true, folder };
}

function formString(formData: FormData, key: string): string | undefined {
  const value = formData.get(key);
  return typeof value === "string" && value ? value : undefined;
}

function sanitizeSegment(segment: string): string {
  return segment.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "") || "file";
}

function publicUrl(env: Env, key: string): string {
  const raw = (env.ASSETS_URL || "https://assets.techinika.com").trim().replace(/\/+$/, "");
  const base = raw.startsWith("https://") ? raw : "https://assets.techinika.com";
  return `${base}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

export async function handleUpload(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!verifyApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_DOCUMENT_BYTES + MAX_REQUEST_OVERHEAD_BYTES) {
    return jsonResp({ error: "File too large" }, 413, origin);
  }

  try {
    const contentType = request.headers.get("Content-Type") || "";

    let file: Blob;
    let fileName: string;
    let folder: string | undefined;
    let authorId: string | null = null;
    let record = false;
    let optimize = true;
    let optimized = false;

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

    const extDoc = documentExtension(fileName);
    const extImg = imageExtension(fileName);
    if (safeFolder?.startsWith("applications/") && !extDoc) {
      return jsonResp({ error: "Only PDF, DOC, and DOCX files are allowed in application folders" }, 400, origin);
    }
    if (!extDoc && !extImg) {
      return jsonResp({ error: "Unsupported file type" }, 400, origin);
    }

    const bytes = new Uint8Array(await file.arrayBuffer());

    if (extImg) {
      if (bytes.byteLength > MAX_IMAGE_BYTES) {
        return jsonResp({ error: "Images must be 5MB or smaller" }, 413, origin);
      }
      const detected = detectImageMime(bytes);
      if (!detected || !ALLOWED_IMAGE_MIME_TYPES.has(detected)) {
        return jsonResp({ error: "Invalid or unsupported image content" }, 400, origin);
      }
      const expected = IMAGE_MIME_BY_EXTENSION[extImg];
      if (detected !== expected && !(expected === "image/avif" && detected === "image/avif")) {
        // allow svg detected as svg only when ext svg; others must match
        return jsonResp({ error: "Image content does not match file extension" }, 400, origin);
      }
      const declared = file.type.trim().toLowerCase();
      if (declared && declared !== "application/octet-stream" && declared !== detected) {
        // tolerate common alias mismatches only when bytes are authoritative
        if (!(declared === "image/jpg" && detected === "image/jpeg")) {
          return jsonResp({ error: "Image MIME type does not match file content" }, 400, origin);
        }
      }
      file = new Blob([bytes], { type: detected });
      // strip EXIF/metadata
      file = await stripImageMetadata(file, detected);
      if (optimize && detected === "image/png") {
        const result = await optimizeLossless(file);
        file = result.blob;
        optimized = result.optimized;
      } else {
        optimized = false;
      }
    } else {
      // document
      if (bytes.byteLength > MAX_DOCUMENT_BYTES) {
        return jsonResp({ error: "Documents must be 10MB or smaller" }, 413, origin);
      }
      if (!detectDocMime(bytes, extDoc!)) {
        return jsonResp({ error: "Invalid or unsupported document content" }, 400, origin);
      }
      const allowed = DOCUMENT_MIME_TYPES[extDoc!] || [];
      const declared = file.type.trim().toLowerCase();
      if (declared && declared !== "application/octet-stream" && !allowed.includes(declared)) {
        return jsonResp({ error: "Document MIME type does not match file content" }, 400, origin);
      }
      const safeMime = allowed[0] || "application/octet-stream";
      file = new Blob([bytes], { type: declared && allowed.includes(declared) ? declared : safeMime });
      optimized = false;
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
        console.error("Supabase asset insert failed");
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
    console.error("Upload error:", error instanceof Error ? error.message : String(error));
    return jsonResp({ error: "Upload failed" }, 500, origin);
  }
}
