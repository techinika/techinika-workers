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
  attachments?: { filename: string; content: string; contentType?: string }[];
}

export interface ProjectConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceKey: string;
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
}

export function resolveProject(env: Env, project?: "cms" | "shared"): ProjectConfig | null {
  if (project === "cms") {
    if (!env.CMS_SUPABASE_URL) return null;
    return {
      supabaseUrl: env.CMS_SUPABASE_URL,
      supabaseAnonKey: env.CMS_SUPABASE_ANON_KEY,
      supabaseServiceKey: env.CMS_SUPABASE_SERVICE_KEY,
    };
  }
  if (!env.SUPABASE_URL) return null;
  return {
    supabaseUrl: env.SUPABASE_URL,
    supabaseAnonKey: env.SUPABASE_ANON_KEY,
    supabaseServiceKey: env.SUPABASE_SERVICE_KEY,
  };
}
