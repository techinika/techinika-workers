import { EmailAttachment } from "./env";

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_SES_MESSAGE_BYTES = 10 * 1024 * 1024;

export type AttachmentValidationResult =
  | { ok: true; attachments?: EmailAttachment[]; encodedBytes: number; headerBytes: number }
  | { ok: false; status: number; error: string };

function cleanBase64(content: string): string {
  return content.replace(/\s+/g, "");
}

function isValidBase64(content: string): boolean {
  return content.length > 0 && content.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(content);
}

function decodedByteLength(content: string): number {
  return atob(content).length;
}

function isSafeContentType(value: string): boolean {
  return /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+(;\s*[^;\r\n]+)*$/.test(value);
}

function normalizeCid(value: string): string | null {
  const cleaned = value.trim().replace(/[<>]/g, "");
  return /^[A-Za-z0-9._@-]{1,128}$/.test(cleaned) ? cleaned : null;
}

export function estimateBytes(value: string | null | undefined): number {
  return value ? new TextEncoder().encode(value).length : 0;
}

export function estimateWrappedBase64Bytes(encodedBytes: number): number {
  return encodedBytes + Math.ceil(encodedBytes / 76) * 2;
}

export function estimateSesPayloadBytes(rawMimeBytes: number): number {
  return Math.ceil((rawMimeBytes * 4) / 3);
}

export function validateAttachments(value: unknown): AttachmentValidationResult {
  if (value === undefined || value === null) {
    return { ok: true, encodedBytes: 0, headerBytes: 0 };
  }
  if (!Array.isArray(value)) {
    return { ok: false, status: 400, error: "attachments must be an array" };
  }

  let encodedBytes = 0;
  let headerBytes = 0;
  const attachments: EmailAttachment[] = [];

  for (const item of value) {
    if (!item || typeof item !== "object") {
      return { ok: false, status: 400, error: "Each attachment must be an object" };
    }

    const attachment = item as Record<string, unknown>;
    const filename = typeof attachment.filename === "string" ? attachment.filename.trim() : "";
    const content = typeof attachment.content === "string" ? cleanBase64(attachment.content) : "";
    const contentType = typeof attachment.contentType === "string" ? attachment.contentType.trim() : undefined;

    if (!filename) return { ok: false, status: 400, error: "Attachment filename is required" };
    if (!content) return { ok: false, status: 400, error: "Attachment content must not be empty" };
    if (!isValidBase64(content)) {
      return { ok: false, status: 400, error: "Attachment content must be valid base64" };
    }
    if (contentType && !isSafeContentType(contentType)) {
      return { ok: false, status: 400, error: "Invalid attachment contentType" };
    }

    let cid: string | undefined;
    const rawCid = attachment.cid ?? attachment.contentId;
    if (rawCid !== undefined && rawCid !== null) {
      if (typeof rawCid !== "string") return { ok: false, status: 400, error: "Invalid attachment cid" };
      const normalized = normalizeCid(rawCid);
      if (!normalized) return { ok: false, status: 400, error: "Invalid attachment cid" };
      cid = normalized;
    }

    let disposition: "attachment" | "inline" | undefined;
    if (attachment.disposition !== undefined) {
      if (attachment.disposition === "inline") disposition = "inline";
      else if (attachment.disposition === "attachment") disposition = "attachment";
      else return { ok: false, status: 400, error: "Invalid attachment disposition" };
    }
    if (cid) disposition = "inline";

    const bytes = decodedByteLength(content);
    if (bytes > MAX_ATTACHMENT_BYTES) {
      return { ok: false, status: 413, error: "Attachment exceeds the 20MB size limit" };
    }

    encodedBytes += content.length;
    headerBytes += estimateBytes(filename) * 2 + estimateBytes(contentType) + estimateBytes(cid) + 320;

    attachments.push({
      filename,
      content,
      ...(contentType ? { contentType } : {}),
      ...(cid ? { cid } : {}),
      ...(disposition ? { disposition } : {}),
    });
  }

  return { ok: true, attachments, encodedBytes, headerBytes };
}

export function isQueueSizeError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /10204|MessageSizeOutOfBounds|message.*(?:too large|size)|payload.*(?:too large|size)|size.*limit/i.test(text);
}
