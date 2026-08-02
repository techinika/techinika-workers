import { Env, EmailMessage } from "../env";
import { verifyAuth } from "../auth";
import { jsonResp } from "../cors";
import { buildApplicantUpdateEmail } from "../email-templates";

export async function handleSendEmail(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!(await verifyAuth(request, env))) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  try {
    const body = await request.json() as {
      toEmail?: string;
      subject?: string;
      message?: string;
      applicantName?: string;
      opportunityTitle?: string;
      from?: string;
      replyTo?: string;
      html?: string;
      attachments?: { filename: string; content: string; contentType?: string }[];
    };

    const { toEmail, subject, message, applicantName, opportunityTitle } = body;

    if (!toEmail || !subject || (!message && !body.html)) {
      return jsonResp({ error: "Missing required fields" }, 400, origin);
    }

    // Callers that pass `html` (blog, pay app) send fully-formed emails and
    // must not be wrapped in the applicant-update template. Callers that only
    // pass `message` (org-cms) get the applicant-update framing.
    let finalSubject = subject;
    let html = body.html;
    if (!html) {
      const built = buildApplicantUpdateEmail({
        subject,
        message: message!,
        applicantName,
        opportunityTitle,
      });
      finalSubject = built.subject;
      html = built.html;
    }

    await env.EMAIL_QUEUE.send({
      kind: "single",
      to: toEmail,
      from: body.from,
      replyTo: body.replyTo,
      subject: finalSubject,
      html,
      ...(body.attachments ? { attachments: body.attachments } : {}),
    });

    return jsonResp({ success: true, queued: true }, 200, origin);
  } catch (error) {
    console.error("Email enqueue error:", error);
    return jsonResp({ error: "Failed to queue email" }, 500, origin);
  }
}
