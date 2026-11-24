export interface SesEnv {
  AWS_REGION: string;
  AWS_ACCESS_KEY_ID: string;
  AWS_SECRET_ACCESS_KEY: string;
}

export interface SesAttachment {
  filename: string;
  content: string;
  contentType?: string;
  cid?: string;
  contentId?: string;
  disposition?: "attachment" | "inline";
}

export interface SesPayload {
  from: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
  reply_to?: string;
  attachments?: SesAttachment[];
}

export interface SesBatchResult {
  id?: string;
  error?: { message?: string };
}

export class SesError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "SesError";
    this.status = status;
    this.code = code;
  }
}

export function sesErrorStatus(error: unknown): number {
  if (error instanceof Error && error.name === "TimeoutError") return 504;
  if (error instanceof SesError) {
    if (/MessageSize|MessageRejected|InvalidParameter|MailFrom|Sender|Address|Domain/i.test(error.code)) return 422;
    if (/Throttling|TooManyRequests|ServiceUnavailable|InternalFailure|LimitExceeded/i.test(error.code)) return 503;
  }
  return 502;
}

export function sesErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Failed to send email";
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const REQUEST_TIMEOUT_MS = 10_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function base64Bytes(data: Uint8Array): string {
  let out = "";
  for (let i = 0; i < data.length; i += 3) {
    const b0 = data[i];
    const b1 = i + 1 < data.length ? data[i + 1] : 0;
    const b2 = i + 2 < data.length ? data[i + 2] : 0;
    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < data.length ? B64_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < data.length ? B64_ALPHABET[b2 & 63] : "=";
  }
  return out;
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacSha256(key: ArrayBuffer | string, msg: string): Promise<ArrayBuffer> {
  const keyBuf = typeof key === "string" ? new TextEncoder().encode(key) : key;
  const imported = await crypto.subtle.importKey("raw", keyBuf, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", imported, new TextEncoder().encode(msg));
}

async function sha256Hex(input: string | ArrayBuffer): Promise<string> {
  const data = typeof input === "string" ? new TextEncoder().encode(input) : input;
  return toHex(await crypto.subtle.digest("SHA-256", data));
}

function pad2(n: number): string {
  return n.toString().padStart(2, "0");
}

function amzDate(d: Date): { short: string; long: string } {
  const short = `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`;
  const long = `${short}T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}Z`;
  return { short, long };
}

async function buildAuthHeader(
  env: SesEnv,
  host: string,
  body: string,
  now: Date,
): Promise<{ amzDate: string; bodySha: string; auth: string }> {
  const region = env.AWS_REGION;
  const { short, long } = amzDate(now);
  const bodySha = await sha256Hex(body);

  const canonicalHeaders = [
    "content-type:application/x-www-form-urlencoded; charset=utf-8",
    `host:${host}`,
    `x-amz-content-sha256:${bodySha}`,
    `x-amz-date:${long}`,
  ].join("\n");
  const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = ["POST", "/", "", canonicalHeaders, "", signedHeaders, bodySha].join("\n");

  const scope = `${short}/${region}/ses/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", long, scope, await sha256Hex(canonicalRequest)].join("\n");

  const kDate = await hmacSha256("AWS4" + env.AWS_SECRET_ACCESS_KEY, short);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, "ses");
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  return {
    amzDate: long,
    bodySha,
    auth: `AWS4-HMAC-SHA256 Credential=${env.AWS_ACCESS_KEY_ID}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

function encodeHeader(value: string): string {
  if (/^[\x00-\x7F]*$/.test(value)) return value;
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `=?UTF-8?B?${btoa(binary)}?=`;
}

function stripInjection(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function formatAddress(value: string): string {
  const cleaned = stripInjection(value);
  const match = cleaned.match(/^(?:"([^"]*)"|([^<>]*))\s*<([^<>]+)>$/);
  if (!match) return cleaned;
  const rawName = (match[1] ?? match[2] ?? "").trim();
  const email = match[3].trim();
  if (!rawName) return email;
  const name = /^[\x00-\x7F]*$/.test(rawName)
    ? `"${rawName.replace(/(["\\])/g, "\\$1")}"`
    : encodeHeader(rawName);
  return `${name} <${email}>`;
}

function extractEmail(value: string): string {
  const cleaned = stripInjection(value);
  const match = cleaned.match(/<([^<>]+)>\s*$/);
  return (match ? match[1] : cleaned).trim();
}

function safeCid(value: string | undefined): string {
  const cleaned = stripInjection(value || "").replace(/[<>]/g, "");
  return /^[A-Za-z0-9._@-]{1,128}$/.test(cleaned) ? cleaned : "";
}

function safeContentType(value: string | undefined, filename: string): string {
  const cleaned = stripInjection(value || "").toLowerCase();
  if (cleaned && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(;\s*[^;\r\n]+)*$/.test(cleaned)) {
    return cleaned;
  }
  return guessContentType(filename).toLowerCase();
}

function randomBoundary(prefix: string): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return `${prefix}_${hex}`;
}

function guessContentType(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    txt: "text/plain",
    csv: "text/csv",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    zip: "application/zip",
  };
  return map[ext] ?? "application/octet-stream";
}

function wrapBase64(raw: string): string {
  const clean = raw.replace(/\s+/g, "");
  const lines: string[] = [];
  for (let i = 0; i < clean.length; i += 76) lines.push(clean.slice(i, i + 76));
  return lines.join("\r\n");
}

function buildAlternativeBody(p: SesPayload, altBoundary: string): string {
  const CRLF = "\r\n";
  const lines: string[] = [];
  const text = p.text ? p.text.replace(/\r?\n/g, CRLF) : undefined;
  const html = p.html.replace(/\r?\n/g, CRLF);

  if (text) {
    lines.push(`--${altBoundary}`);
    lines.push("Content-Type: text/plain; charset=UTF-8");
    lines.push("Content-Transfer-Encoding: 7bit");
    lines.push("");
    lines.push(text);
  }
  lines.push(`--${altBoundary}`);
  lines.push("Content-Type: text/html; charset=UTF-8");
  lines.push("Content-Transfer-Encoding: 7bit");
  lines.push("");
  lines.push(html);
  lines.push(`--${altBoundary}--`);
  return lines.join(CRLF);
}

function buildAttachmentPart(att: SesAttachment, boundary: string, inline: boolean): string {
  const CRLF = "\r\n";
  const filename = encodeHeader(stripInjection(att.filename || "file"));
  const contentType = safeContentType(att.contentType, att.filename || "file");
  const cid = safeCid(att.cid || att.contentId);

  const lines: string[] = [
    `--${boundary}`,
    `Content-Type: ${contentType}; name="${filename}"`,
    "Content-Transfer-Encoding: base64",
  ];
  if (cid) lines.push(`Content-ID: <${cid}>`);
  lines.push(`Content-Disposition: ${inline ? "inline" : "attachment"}; filename="${filename}"`);
  lines.push("");
  lines.push(wrapBase64(att.content));
  return lines.join(CRLF);
}

function buildMime(p: SesPayload): string {
  const CRLF = "\r\n";
  const boundary = randomBoundary("TECHINIKA_MIXED");
  const altBoundary = randomBoundary("TECHINIKA_ALT");
  const relatedBoundary = randomBoundary("TECHINIKA_RELATED");

  const head: string[] = [
    `From: ${formatAddress(p.from)}`,
    `To: ${formatAddress(p.to)}`,
  ];
  if (p.reply_to) head.push(`Reply-To: ${formatAddress(p.reply_to)}`);
  head.push(`Subject: ${encodeHeader(stripInjection(p.subject))}`);
  head.push("MIME-Version: 1.0");

  const alternativeBody = buildAlternativeBody(p, altBoundary);
  const attachments = p.attachments || [];
  const inlineAttachments = attachments.filter(
    (att) => att.disposition === "inline" || !!(att.cid || att.contentId),
  );
  const regularAttachments = attachments.filter((att) => !inlineAttachments.includes(att));

  if (attachments.length === 0) {
    head.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
    head.push("");
    head.push(alternativeBody);
    return head.join(CRLF);
  }

  const mixed: string[] = [];
  if (inlineAttachments.length > 0) {
    const relatedParts = [
      [`Content-Type: multipart/alternative; boundary="${altBoundary}"`, "", alternativeBody].join(CRLF),
      ...inlineAttachments.map((att) => buildAttachmentPart(att, relatedBoundary, true)),
    ];
    mixed.push(
      [
        `--${boundary}`,
        `Content-Type: multipart/related; boundary="${relatedBoundary}"`,
        "",
        relatedParts.join(CRLF),
        `--${relatedBoundary}--`,
      ].join(CRLF),
    );
  } else {
    mixed.push(
      [
        `--${boundary}`,
        `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
        "",
        alternativeBody,
      ].join(CRLF),
    );
  }

  for (const att of regularAttachments) mixed.push(buildAttachmentPart(att, boundary, false));
  mixed.push(`--${boundary}--`);

  head.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  head.push("");
  head.push(mixed.join(CRLF));
  return head.join(CRLF);
}

function xmlValue(xml: string, tag: string): string | null {
  const match = xml.match(new RegExp(`<(?:[A-Za-z0-9_-]+:)?${tag}>([^<]+)</(?:[A-Za-z0-9_-]+:)?${tag}>`));
  return match ? match[1].trim() : null;
}

function buildRequestBody(payload: SesPayload, raw: string): string {
  return [
    "Action=SendRawEmail",
    "Version=2010-12-01",
    `Source=${encodeURIComponent(extractEmail(payload.from))}`,
    `Destinations.member.1=${encodeURIComponent(extractEmail(payload.to))}`,
    `RawMessage.Data=${encodeURIComponent(base64Bytes(new TextEncoder().encode(raw)))}`,
  ].join("&");
}

export function estimateSesApiBytes(payload: SesPayload): number {
  return new TextEncoder().encode(buildRequestBody(payload, buildMime(payload))).length;
}

export async function sesSend(env: SesEnv, payload: SesPayload): Promise<string> {
  const region = env.AWS_REGION;
  if (!region) throw new SesError("AWS_REGION is not configured", 500, "MISSING_CONFIG");
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) {
    throw new SesError("AWS credentials are not configured", 500, "MISSING_CONFIG");
  }

  const host = `email.${region}.amazonaws.com`;
  const body = buildRequestBody(payload, buildMime(payload));

  const { amzDate, bodySha, auth } = await buildAuthHeader(env, host, body, new Date());

  const res = await fetch(`https://${host}/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      "x-amz-content-sha256": bodySha,
      "x-amz-date": amzDate,
      Authorization: auth,
    },
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const xml = await res.text();
  if (!res.ok) {
    const code = xmlValue(xml, "Code") || `HTTP_${res.status}`;
    const message = xmlValue(xml, "Message") || `SES send failed (${res.status})`;
    throw new SesError(message, res.status >= 500 ? 503 : 422, code);
  }

  const messageId = xmlValue(xml, "MessageId");
  if (!messageId) throw new SesError("SES response missing MessageId", 502, "MISSING_MESSAGE_ID");
  return messageId;
}

export async function sesBatch(env: SesEnv, payloads: SesPayload[]): Promise<SesBatchResult[]> {
  const results: SesBatchResult[] = Array.from({ length: payloads.length }, () => ({}));
  const CONCURRENCY = 10;

  for (let i = 0; i < payloads.length; i += CONCURRENCY) {
    const chunk = payloads.slice(i, i + CONCURRENCY);
    const outcomes = await Promise.all(
      chunk.map(async (p) => {
        try {
          const messageId = await sesSend(env, p);
          return { ok: true as const, messageId };
        } catch (error) {
          return { ok: false as const, message: error instanceof Error ? error.message : String(error) };
        }
      }),
    );

    const failed = outcomes.filter((o) => !o.ok).length;
    if (failed === chunk.length) {
      const first = outcomes[0];
      throw new Error(!first.ok ? first.message : "SES batch failed");
    }

    outcomes.forEach((o, idx) => {
      const target = i + idx;
      results[target] = o.ok
        ? { id: o.messageId }
        : { error: { message: o.message } };
    });

    if (i + CONCURRENCY < payloads.length) await sleep(250);
  }

  return results;
}
