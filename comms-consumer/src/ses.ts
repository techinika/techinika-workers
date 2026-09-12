import { Env } from "./env";

// Amazon SES outbound email via raw AWS Signature Version 4. The consumer has
// no runtime dependencies, so the signer and MIME encoder are implemented here
// on top of WebCrypto instead of pulling in the AWS SDK.

export interface SesPayload {
  from: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
  reply_to?: string;
  attachments?: { filename: string; content: string; contentType?: string }[];
}

export interface SesBatchResult {
  id?: string;
  error?: { message?: string };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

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
  const long = `${short}T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`;
  return { short, long };
}

async function buildAuthHeader(
  env: Env,
  method: string,
  host: string,
  body: string,
  now: Date,
): Promise<{ amzDate: string; bodySha: string; auth: string }> {
  const region = env.AWS_REGION;
  const { short, long } = amzDate(now);
  const bodySha = await sha256Hex(body);

  const canonicalHeaders = [
    `content-type:application/x-www-form-urlencoded; charset=utf-8`,
    `host:${host}`,
    `x-amz-content-sha256:${bodySha}`,
    `x-amz-date:${long}`,
  ].join("\n");
  const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [method, "/", "", canonicalHeaders, "", signedHeaders, bodySha].join("\n");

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

// RFC 2047-encode header values that contain non-ASCII characters so they can
// be safely used in MIME headers (subject, attachment filenames).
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

function buildMime(p: SesPayload): string {
  const CRLF = "\r\n";
  const hasAttachments = !!p.attachments?.length;
  const boundary = randomBoundary("TECHINIKA_MIXED");
  const altBoundary = randomBoundary("TECHINIKA_ALT");
  const body = p.html.replace(/\r?\n/g, CRLF);
  const text = p.text ? p.text.replace(/\r?\n/g, CRLF) : undefined;

  const head: string[] = [];
  head.push(`From: ${stripInjection(p.from)}`);
  head.push(`To: ${stripInjection(p.to)}`);
  if (p.reply_to) head.push(`Reply-To: ${stripInjection(p.reply_to)}`);
  head.push(`Subject: ${encodeHeader(stripInjection(p.subject))}`);
  head.push("MIME-Version: 1.0");

  if (!hasAttachments) {
    head.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
    head.push("");
    if (text) {
      head.push(`--${altBoundary}`);
      head.push("Content-Type: text/plain; charset=UTF-8");
      head.push("Content-Transfer-Encoding: 7bit");
      head.push("");
      head.push(text);
    }
    head.push(`--${altBoundary}`);
    head.push("Content-Type: text/html; charset=UTF-8");
    head.push("Content-Transfer-Encoding: 7bit");
    head.push("");
    head.push(body);
    head.push(`--${altBoundary}--`);
    return head.join(CRLF);
  }

  head.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  head.push("");
  head.push(`--${boundary}`);
  head.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
  head.push("");
  if (text) {
    head.push(`--${altBoundary}`);
    head.push("Content-Type: text/plain; charset=UTF-8");
    head.push("Content-Transfer-Encoding: 7bit");
    head.push("");
    head.push(text);
  }
  head.push(`--${altBoundary}`);
  head.push("Content-Type: text/html; charset=UTF-8");
  head.push("Content-Transfer-Encoding: 7bit");
  head.push("");
  head.push(body);
  head.push(`--${altBoundary}--`);

  for (const att of p.attachments ?? []) {
    const filename = encodeHeader(stripInjection(att.filename || "file"));
    head.push(`--${boundary}`);
    head.push(`Content-Type: ${guessContentType(att.filename || "file").toLowerCase()}; name="${filename}"`);
    head.push("Content-Transfer-Encoding: base64");
    head.push(`Content-Disposition: attachment; filename="${filename}"`);
    head.push("");
    head.push(wrapBase64(att.content));
  }
  head.push(`--${boundary}--`);

  return head.join(CRLF);
}

export async function sesSend(env: Env, payload: SesPayload): Promise<void> {
  const region = env.AWS_REGION;
  if (!region) throw new Error("AWS_REGION is not configured");
  const host = `email.${region}.amazonaws.com`;

  const raw = buildMime(payload);
  const body = [
    "Action=SendRawEmail",
    "Version=2010-12-01",
    `Source=${encodeURIComponent(stripInjection(payload.from))}`,
    `Destinations.member.1=${encodeURIComponent(stripInjection(payload.to))}`,
    `RawMessage.Data=${encodeURIComponent(base64Bytes(new TextEncoder().encode(raw)))}`,
  ].join("&");

  const { amzDate, bodySha, auth } = await buildAuthHeader(env, "POST", host, body, new Date());

  const res = await fetch(`https://${host}/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      "x-amz-content-sha256": bodySha,
      "x-amz-date": amzDate,
      Authorization: auth,
    },
    body,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`SES send failed: ${res.status} ${errText}`);
  }
}

export async function sesBatch(env: Env, payloads: SesPayload[]): Promise<SesBatchResult[]> {
  const results: SesBatchResult[] = Array.from({ length: payloads.length }, () => ({}));
  const CONCURRENCY = 10;

  for (let i = 0; i < payloads.length; i += CONCURRENCY) {
    const chunk = payloads.slice(i, i + CONCURRENCY);
    const outcomes = await Promise.all(
      chunk.map(async (p) => {
        try {
          await sesSend(env, p);
          return { ok: true };
        } catch (error) {
          return { ok: false, message: (error as Error).message };
        }
      }),
    );

    const failed = outcomes.filter((o) => !o.ok).length;
    if (failed === chunk.length) {
      throw new Error(outcomes[0]?.ok ? "SES batch failed" : outcomes[0]?.message || "SES batch failed");
    }

    outcomes.forEach((o, idx) => {
      const target = i + idx;
      results[target] = o.ok
        ? { id: `ses:${target}` }
        : { error: { message: o.message } };
    });

    if (i + CONCURRENCY < payloads.length) await sleep(250);
  }

  return results;
}