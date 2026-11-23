export interface EmailAttachment {
  filename: string;
  content: string;
  contentType?: string;
  cid?: string;
  contentId?: string;
  disposition?: "attachment" | "inline";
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
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_KEY: string;
  CMS_SUPABASE_URL: string;
  CMS_SUPABASE_ANON_KEY: string;
  CMS_SUPABASE_SERVICE_KEY: string;
  AUTH_URL: string;
  BASE_URL: string;
  WORKER_API_KEY: string;
  AWS_REGION: string;
  AWS_ACCESS_KEY_ID: string;
  AWS_SECRET_ACCESS_KEY: string;
  EMAIL_FROM?: string;
  EMAIL_QUEUE: Queue<EmailMessage>;
  ALLOWED_ORIGINS?: string;
}
