import { Env } from "./env";

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export function buildApplicantUpdateEmail(opts: {
  subject: string;
  message: string;
  applicantName?: string;
  opportunityTitle?: string;
}): { subject: string; html: string } {
  const safeTitle = escapeHtml(opts.opportunityTitle || "Application Update");
  const safeSubject = escapeHtml(opts.subject);
  const safeApplicantName = escapeHtml(opts.applicantName || "");
  const safeMessage = escapeHtml(opts.message).replace(/\n/g, "<br/>");
  const safeFrom = escapeHtml(opts.opportunityTitle || "The Team");
  const greeting = safeApplicantName ? `Dear ${safeApplicantName},<br/><br/>` : "";

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <div style="background: linear-gradient(to right, #3182ce, #63b3ed); padding: 20px; text-align: center;">
        <h1 style="color: white; margin: 0;">${safeTitle}</h1>
      </div>
      <div style="padding: 20px; border: 1px solid #e2e8f0; border-top: none;">
        <div style="color: #2d3748; margin: 20px 0;">
          <p style="margin-top: 0; font-weight: 600;">${safeSubject}</p>
          ${greeting}${safeMessage}
        </div>
        <p style="color: #718096; font-size: 14px; margin-top: 30px;">
          Best regards,<br/>
          ${safeFrom}
        </p>
      </div>
      <div style="text-align: center; padding: 15px; background: #f7fafc; font-size: 12px; color: #a0aec0;">
        This is an automated message. Please do not reply directly to this email.
      </div>
    </div>
  `;

  return { subject: `[${safeTitle}] ${opts.subject}`, html };
}
