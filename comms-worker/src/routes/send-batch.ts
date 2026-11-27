import { Env } from "../env";
import { verifyWorkerApiKey } from "../auth";
import { jsonResp } from "../cors";
import { MAX_RESEND_MESSAGE_BYTES, validateAttachments } from "../attachment-validation";
import { estimateResendPayloadBytes, resendBatch, resendErrorStatus, resendErrorMessage } from "../resend";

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
const encoder = new TextEncoder();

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

function cleanRecipients(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const recipients = value
    .filter((item): item is string => typeof item === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item.trim()))
    .map((item) => item.trim());
  return [...new Set(recipients)];
}

export async function handleSendBatch(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!verifyWorkerApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  const parsed = await parseJsonBody<SendBatchBody>(request);
  if (!parsed.ok) {
    return jsonResp({ error: parsed.error }, parsed.status, origin);
  }
  const body = parsed.body;

  const html = body.html || body.message;
  if (!body.subject || !html) {
    return jsonResp({ error: "Missing required fields: subject, html" }, 400, origin);
  }

  const attachments = validateAttachments(body.attachments);
  if (!attachments.ok) {
    return jsonResp({ error: attachments.error }, attachments.status, origin);
  }

  const shared = {
    subject: body.subject,
    html,
    from: body.from || env.EMAIL_FROM || "Techinika <no-reply@techinika.com>",
    ...(body.text ? { text: body.text } : {}),
    ...(body.replyTo ? { replyTo: body.replyTo } : {}),
    ...(attachments.attachments ? { attachments: attachments.attachments } : {}),
  };

  if (body.campaignId) {
    try {
      await env.EMAIL_QUEUE.send({
        kind: "campaign",
        ...shared,
        project: body.project || "shared",
        campaignId: body.campaignId,
      });
      return jsonResp({ success: true, queued: true }, 200, origin);
    } catch (error) {
      console.error("Batch enqueue error:", error);
      return jsonResp({ error: "Failed to queue batch" }, 500, origin);
    }
  }

  const toList = cleanRecipients(body.toList);
  if (toList.length === 0) {
    return jsonResp({ error: "Missing recipients: provide a valid toList" }, 400, origin);
  }

  const { replyTo, ...sharedWithoutReplyTo } = shared;
  const base = {
    ...sharedWithoutReplyTo,
    ...(replyTo ? { reply_to: replyTo } : {}),
  };

  try {
    if (estimateResendPayloadBytes({ ...base, to: toList[0] }) > MAX_RESEND_MESSAGE_BYTES) {
      return jsonResp(
        { error: "Email exceeds the 40MB provider size limit. Reduce attachment size or send a download link." },
        413,
        origin,
      );
    }

    const results = await resendBatch(env, toList.map((to) => ({ ...base, to })));
    const failed = results.find((result) => result.error);
    if (failed) {
      return jsonResp({ error: failed.error?.message || "Batch email send failed" }, 502, origin);
    }

    return jsonResp({ success: true, messageId: results[0]?.id || "" }, 200, origin);
  } catch (error) {
    console.error("Batch send error:", error);
    return jsonResp({ error: resendErrorMessage(error) }, resendErrorStatus(error), origin);
  }
}
