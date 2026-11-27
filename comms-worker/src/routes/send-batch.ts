import { Env } from "../env";
import { verifyAuth } from "../auth";
import { jsonResp } from "../cors";
import { MAX_RESEND_MESSAGE_BYTES, validateAttachments } from "../attachment-validation";
import { estimateResendPayloadBytes, resendBatch, resendErrorStatus, resendErrorMessage } from "../resend";

type SendBatchBody = {
  subject?: string;
  html?: string;
  text?: string;
  toList?: unknown;
  project?: "cms" | "shared";
  campaignId?: string;
  from?: string;
  replyTo?: string;
  attachments?: unknown;
};

function cleanRecipients(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const recipients = value
    .filter((item): item is string => typeof item === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item.trim()))
    .map((item) => item.trim());
  return [...new Set(recipients)];
}

export async function handleSendBatch(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!(await verifyAuth(request, env))) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  let body: SendBatchBody;
  try {
    body = await request.json() as SendBatchBody;
  } catch {
    return jsonResp({ error: "Invalid JSON body" }, 400, origin);
  }

  if (!body.subject || !body.html) {
    return jsonResp({ error: "Missing required fields: subject, html" }, 400, origin);
  }

  const attachments = validateAttachments(body.attachments);
  if (!attachments.ok) {
    return jsonResp({ error: attachments.error }, attachments.status, origin);
  }

  const shared = {
    subject: body.subject,
    html: body.html,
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
