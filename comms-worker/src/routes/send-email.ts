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

export async function handleSendEmail(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!verifyWorkerApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin, env);
  }

  const parsed = await parseJsonBody<SendEmailBody>(request);
  if (!parsed.ok) {
    return jsonResp({ error: parsed.error }, parsed.status, origin, env);
  }
  const body = parsed.body;
  const { toEmail, subject, message, html, text, applicantName, opportunityTitle } = body;

  const normalizedToEmail = typeof toEmail === "string" ? toEmail.trim().toLowerCase() : "";
  const normalizedSubject = typeof subject === "string" ? subject.trim() : "";
  const normalizedMessage = typeof message === "string" && message.trim() ? message : null;
  const normalizedText = typeof text === "string" && text.trim() ? text : undefined;
  const normalizedHtml = typeof html === "string" && html.trim() ? html : null;

  if (!isValidEmail(normalizedToEmail)) {
    return jsonResp({ error: "Invalid toEmail address" }, 400, origin, env);
  }
  if (!normalizedSubject) {
    return jsonResp({ error: "subject is required" }, 400, origin, env);
  }
  if (!normalizedMessage && !normalizedHtml && !normalizedText) {
    return jsonResp({ error: "message or html is required" }, 400, origin, env);
  }

  const replyTo = resolveReplyTo(body.replyTo);
  if (!replyTo.ok) {
    return jsonResp({ error: replyTo.error }, 400, origin, env);
  }

  const attachments = validateAttachments(body.attachments);
  if (!attachments.ok) {
    return jsonResp({ error: attachments.error }, attachments.status, origin, env);
  }

  let finalSubject = normalizedSubject;
  let finalHtml = normalizedHtml || normalizedMessage;
  if (!finalHtml) {
    const built = buildApplicantUpdateEmail({
      subject: normalizedSubject,
      message: normalizedText || "",
      applicantName,
      opportunityTitle,
    });
    finalSubject = built.subject;
    finalHtml = built.html;
  }

  const payload = {
    from: resolveFrom(body.from, env),
    to: normalizedToEmail,
    subject: finalSubject,
    html: finalHtml,
    ...(normalizedText ? { text: normalizedText } : {}),
    ...(replyTo.replyTo ? { reply_to: replyTo.replyTo } : {}),
    ...(attachments.attachments ? { attachments: attachments.attachments } : {}),
  };

  try {
    if (estimateResendPayloadBytes(payload) > MAX_RESEND_MESSAGE_BYTES) {
      return jsonResp(
        { error: "Email exceeds the 40MB provider size limit. Reduce attachment size or send a download link." },
        413,
        origin,
        env,
      );
    }

    const messageId = await resendSend(env, payload);
    return jsonResp({ success: true, messageId }, 200, origin, env);
  } catch (error) {
    console.error("Email send error:", error);
    return jsonResp({ error: resendErrorMessage(error) }, resendErrorStatus(error), origin, env);
  }
}
