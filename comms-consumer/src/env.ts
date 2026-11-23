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

export interface ProjectConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceKey: string;
}

export interface Env {
  AWS_REGION: string;
  AWS_ACCESS_KEY_ID: string;
  AWS_SECRET_ACCESS_KEY: string;
  EMAIL_FROM: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_KEY: string;
  CMS_SUPABASE_URL: string;
  CMS_SUPABASE_ANON_KEY: string;
  CMS_SUPABASE_SERVICE_KEY: string;
}

export function resolveProject(env: Env, project?: "cms" | "shared"): ProjectConfig | null {
  // The CMS and blog share one Supabase project. CMS_SUPABASE_* exists for
  // deployments that use a separate database; fall back to the shared config
  // when they are not configured so campaigns still work out of the box.
  if (project === "cms") {
    const cmsCfg = {
      supabaseUrl: env.CMS_SUPABASE_URL,
      supabaseAnonKey: env.CMS_SUPABASE_ANON_KEY,
      supabaseServiceKey: env.CMS_SUPABASE_SERVICE_KEY,
    };
    if (cmsCfg.supabaseUrl && cmsCfg.supabaseServiceKey) return cmsCfg;
  }
  if (!env.SUPABASE_URL) return null;
  return {
    supabaseUrl: env.SUPABASE_URL,
    supabaseAnonKey: env.SUPABASE_ANON_KEY,
    supabaseServiceKey: env.SUPABASE_SERVICE_KEY,
  };
}
