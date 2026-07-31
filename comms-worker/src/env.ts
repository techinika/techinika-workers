export interface EmailAttachment {
  filename: string;
  content: string;
  contentType?: string;
}

export interface EmailMessage {
  kind: "single" | "campaign" | "digest";
  to?: string;
  toList?: string[];
  from?: string;
  subject: string;
  html: string;
  text?: string;
  project?: "cms" | "shared";
  campaignId?: string;
  recipientIds?: string[];
  replyTo?: string;
  attachments?: EmailAttachment[];
}

export interface Env {
  RESEND_API_KEY: string;
  RESEND_FROM: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_KEY: string;
  CMS_SUPABASE_URL: string;
  CMS_SUPABASE_ANON_KEY: string;
  CMS_SUPABASE_SERVICE_KEY: string;
  AUTH_URL: string;
  BASE_URL: string;
  WORKER_API_KEY: string;
  EMAIL_QUEUE: Queue<EmailMessage>;
  ALLOWED_ORIGINS?: string;
}
