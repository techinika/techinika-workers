import { Env } from "../env";
import { verifyAuth } from "../auth";
import { jsonResp } from "../cors";
import { buildApplicantUpdateEmail } from "../email-templates";
import { MAX_SES_MESSAGE_BYTES, validateAttachments } from "../attachment-validation";
import { SesError, estimateSesApiBytes, sesSend } from "../ses";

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

function providerErrorStatus(error: unknown): number {
  if (error instanceof Error && error.name === "TimeoutError") return 504;
  if (error instanceof SesError) {
    if (/MessageSize|MessageRejected|InvalidParameter|MailFrom|Sender|Address|Domain/i.test(error.code)) return 422;
    if (/Throttling|TooManyRequests|ServiceUnavailable|InternalFailure|LimitExceeded/i.test(error.code)) return 503;
  }
  return 502;
}

function providerErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Failed to send email";
}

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
  const sesPayload = {
    from,
    to: toEmail,
    subject: finalSubject,
    html: finalHtml,
    ...(text ? { text } : {}),
    ...(body.replyTo ? { reply_to: body.replyTo } : {}),
    ...(attachments.attachments ? { attachments: attachments.attachments } : {}),
  };

  try {
    if (estimateSesApiBytes(sesPayload) > MAX_SES_MESSAGE_BYTES) {
      return jsonResp(
        { error: "Email exceeds the 10MB provider size limit. Reduce attachment size or send a download link." },
        413,
        origin,
      );
    }

    const messageId = await sesSend(env, sesPayload);
    return jsonResp({ success: true, messageId }, 200, origin);
  } catch (error) {
    console.error("Email send error:", error);
    return jsonResp({ error: providerErrorMessage(error) }, providerErrorStatus(error), origin);
  }
}
