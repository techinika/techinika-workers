import { Env } from "../env";
import { verifyWorkerApiKey } from "../auth";
import { jsonResp } from "../cors";
import { MAX_RESEND_MESSAGE_BYTES, validateAttachments } from "../attachment-validation";
import { estimateResendPayloadBytes, resendErrorStatus, resendErrorMessage, resendSend } from "../resend";

type SendBatchAttachment = {
  filename: string;
  contentType?: string;
  content: string;
};

type SendBatchBody = {
  subject?: string;
  html?: string;
  message?: string;
  text?: string;
  toList?: unknown;
  project?: "cms" | "shared";
  campaignId?: string;
  from?: string;
  replyTo?: string;
  attachments?: SendBatchAttachment[];
};

const MAX_REQUEST_BODY_BYTES = 30 * 1024 * 1024;
const MAX_BATCH_RECIPIENTS = 50;
const BATCH_CONCURRENCY = 5;
const encoder = new TextEncoder();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_FROM = "Techinika <no-reply@techinika.com>";
const FROM_EMAIL_RE = /<([^>]+)>|([^\s<>]+@[^\s<>]+\.[^\s<>]+)/;

type ParsedBody<T> = { ok: true; body: T } | { ok: false; status: number; error: string };

async function parseJsonBody<T>(request: Request): Promise<ParsedBody<T>> {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BODY_BYTES) {
    return { ok: false, status: 413, error: "Request body exceeds the 30MB size limit" };
  }

  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return { ok: false, status: 400, error: "Unable to read request body" };
  }

  if (encoder.encode(raw).length > MAX_REQUEST_BODY_BYTES) {
    return { ok: false, status: 413, error: "Request body exceeds the 30MB size limit" };
  }

  try {
    const body = JSON.parse(raw) as T;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return { ok: false, status: 400, error: "Invalid JSON body" };
    }
    return { ok: true, body };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON body" };
  }
}

function isValidEmail(value: string): boolean {
  return EMAIL_RE.test(value);
}

function cleanRecipients(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const email = item.trim().toLowerCase();
    if (!email || !isValidEmail(email) || seen.has(email)) continue;
    seen.add(email);
    out.push(email);
  }
  return out;
}

function resolveFrom(requested: unknown, env: Env): string {
  const fallback = env.EMAIL_FROM || DEFAULT_FROM;
  if (typeof requested !== "string" || !requested.trim()) return fallback;
  const value = requested.trim();
  const match = value.match(FROM_EMAIL_RE);
  const email = (match?.[1] || match?.[2] || "").trim().toLowerCase();
  if (!email || !isValidEmail(email)) return fallback;
  const domain = email.split("@")[1] || "";
  if (domain === "techinika.com" || domain.endsWith(".techinika.com")) return value;
  return fallback;
}

function resolveReplyTo(value: unknown): { ok: true; replyTo?: string } | { ok: false; error: string } {
  if (value === undefined || value === null || value === "") return { ok: true };
  if (typeof value !== "string") return { ok: false, error: "replyTo must be a string" };
  const trimmed = value.trim();
  if (!trimmed) return { ok: true };
  if (!isValidEmail(trimmed)) return { ok: false, error: "Invalid replyTo address" };
  return { ok: true, replyTo: trimmed };
}

export async function handleSendBatch(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!verifyWorkerApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin, env);
  }

  const parsed = await parseJsonBody<SendBatchBody>(request);
  if (!parsed.ok) {
    return jsonResp({ error: parsed.error }, parsed.status, origin, env);
  }
  const body = parsed.body;

  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  const html = typeof body.html === "string" && body.html.trim() ? body.html : (typeof body.message === "string" && body.message.trim() ? body.message : "");
  const text = typeof body.text === "string" && body.text.trim() ? body.text : undefined;
  if (!subject || !html) {
    return jsonResp({ error: "Missing required fields: subject and html/message" }, 400, origin, env);
  }

  const replyTo = resolveReplyTo(body.replyTo);
  if (!replyTo.ok) {
    return jsonResp({ error: replyTo.error }, 400, origin, env);
  }

  const attachments = validateAttachments(body.attachments);
  if (!attachments.ok) {
    return jsonResp({ error: attachments.error }, attachments.status, origin, env);
  }

    const shared = {
    subject,
    html,
    from: resolveFrom(body.from, env),
    ...(text ? { text } : {}),
    ...(replyTo.replyTo ? { reply_to: replyTo.replyTo } : {}),
    ...(attachments.attachments ? { attachments: attachments.attachments } : {}),
    headers: {
      "List-Unsubscribe": "<https://techinika.com/unsubscribe>, <mailto:no-reply@techinika.com?subject=unsubscribe>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };

  if (body.campaignId) {
    try {
      await env.EMAIL_QUEUE.send({
        kind: "campaign",
        ...shared,
        project: body.project || "shared",
        campaignId: body.campaignId,
        ...(replyTo.replyTo ? { replyTo: replyTo.replyTo } : {}),
      });
      return jsonResp({ success: true, queued: true, sent: 0, failed: [] }, 200, origin, env);
    } catch (error) {
      console.error("Batch enqueue error:", error);
      return jsonResp({ error: "Failed to queue batch" }, 502, origin, env);
    }
  }

  const toList = cleanRecipients(body.toList);
  if (toList.length === 0) {
    return jsonResp({ error: "Missing recipients: provide a valid toList" }, 400, origin, env);
  }
  if (toList.length > MAX_BATCH_RECIPIENTS) {
    return jsonResp({ error: `toList cannot exceed ${MAX_BATCH_RECIPIENTS} recipients per request` }, 400, origin, env);
  }

  try {
    if (estimateResendPayloadBytes({ ...shared, to: toList[0] }) > MAX_RESEND_MESSAGE_BYTES) {
      return jsonResp(
        { error: "Email exceeds the 40MB provider size limit. Reduce attachment size or send a download link." },
        413,
        origin,
        env,
      );
    }

    const failed: string[] = [];
    let sent = 0;
    for (let i = 0; i < toList.length; i += BATCH_CONCURRENCY) {
      const chunk = toList.slice(i, i + BATCH_CONCURRENCY);
      const outcomes = await Promise.all(
        chunk.map(async (to) => {
          try {
            await resendSend(env, { ...shared, to });
            return { ok: true as const };
          } catch (error) {
            const message = resendErrorMessage(error);
            console.error(`Batch send failed for ${to}:`, error);
            return { ok: false as const, message };
          }
        }),
      );
      outcomes.forEach((outcome, idx) => {
        if (outcome.ok) sent += 1;
        else failed.push(chunk[idx]);
      });
    }

    if (sent === 0) {
      return jsonResp({ success: false, sent: 0, failed, error: "All recipients failed" }, 502, origin, env);
    }

    return jsonResp({ success: true, sent, failed }, 200, origin, env);
  } catch (error) {
    console.error("Batch send error:", error);
    return jsonResp({ error: resendErrorMessage(error) }, resendErrorStatus(error), origin, env);
  }
}
