import { Env } from "../env";
import { verifyAuth } from "../auth";
import { jsonResp } from "../cors";
import { buildApplicantUpdateEmail } from "../email-templates";
import { MAX_RESEND_MESSAGE_BYTES, validateAttachments } from "../attachment-validation";
import { estimateResendPayloadBytes, resendErrorStatus, resendErrorMessage, resendSend } from "../resend";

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
  attachments?: unknown;
};

export async function handleSendEmail(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!(await verifyAuth(request, env))) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  let body: SendEmailBody;
  try {
    body = await request.json() as SendEmailBody;
  } catch {
    return jsonResp({ error: "Invalid JSON body" }, 400, origin);
  }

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
