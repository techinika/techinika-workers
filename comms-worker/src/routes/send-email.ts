import { Env } from "../env";
import { verifyWorkerApiKey } from "../auth";
import { jsonResp } from "../cors";
import { buildApplicantUpdateEmail } from "../email-templates";
import { MAX_RESEND_MESSAGE_BYTES, validateAttachments } from "../attachment-validation";
import { estimateResendPayloadBytes, resendErrorStatus, resendErrorMessage, resendSend } from "../resend";

type SendEmailAttachment = {
  filename: string;
  contentType?: string;
  content: string;
};

type SendEmailBody = {
  toEmail?: string;
  subject?: string;
  message?: string;
  html?: string;
  text?: string;
  applicantName?: string;
  opportunityTitle?: string;
  from?: string;
  replyTo?: string;
  attachments?: SendEmailAttachment[];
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

export async function handleSendEmail(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!verifyWorkerApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  const parsed = await parseJsonBody<SendEmailBody>(request);
  if (!parsed.ok) {
    return jsonResp({ error: parsed.error }, parsed.status, origin);
  }
  const body = parsed.body;

  const { toEmail, subject, message, html, text, applicantName, opportunityTitle } = body;
  if (!toEmail || !subject || (!message && !html && !text)) {
    return jsonResp({ error: "Missing required fields" }, 400, origin);
  }

  const attachments = validateAttachments(body.attachments);
  if (!attachments.ok) {
    return jsonResp({ error: attachments.error }, attachments.status, origin);
  }

  let finalSubject = subject;
  let finalHtml = html;
  if (!finalHtml) {
    const built = buildApplicantUpdateEmail({
      subject,
      message: message || text || "",
      applicantName,
      opportunityTitle,
    });
    finalSubject = built.subject;
    finalHtml = built.html;
  }

  const from = body.from || env.EMAIL_FROM || "Techinika <no-reply@techinika.com>";
  const payload = {
    from,
    to: toEmail,
    subject: finalSubject,
    html: finalHtml,
    ...(text ? { text } : {}),
    ...(body.replyTo ? { reply_to: body.replyTo } : {}),
    ...(attachments.attachments ? { attachments: attachments.attachments } : {}),
  };

  try {
    if (estimateResendPayloadBytes(payload) > MAX_RESEND_MESSAGE_BYTES) {
      return jsonResp(
        { error: "Email exceeds the 40MB provider size limit. Reduce attachment size or send a download link." },
        413,
        origin,
      );
    }

    const messageId = await resendSend(env, payload);
    return jsonResp({ success: true, messageId }, 200, origin);
  } catch (error) {
    console.error("Email send error:", error);
    return jsonResp({ error: resendErrorMessage(error) }, resendErrorStatus(error), origin);
  }
}
