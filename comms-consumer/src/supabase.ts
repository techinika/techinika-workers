import { ProjectConfig } from "./env";

export interface Recipient {
  id: string;
  email: string;
}

export async function getPendingRecipients(cfg: ProjectConfig, campaignId: string, limit = 100): Promise<Recipient[]> {
  const res = await fetch(
    `${cfg.supabaseUrl}/rest/v1/campaign_recipients?campaign_id=eq.${campaignId}&status=eq.pending&order=created_at.asc&limit=${limit}&select=id,email`,
    {
      headers: {
        apikey: cfg.supabaseAnonKey,
        Authorization: `Bearer ${cfg.supabaseServiceKey}`,
      },
    },
  );
  if (!res.ok) return [];
  return res.json() as Promise<Recipient[]>;
}

async function patchRecipient(cfg: ProjectConfig, id: string, body: Record<string, unknown>): Promise<boolean> {
  const res = await fetch(`${cfg.supabaseUrl}/rest/v1/campaign_recipients?id=eq.${id}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      apikey: cfg.supabaseAnonKey,
      Authorization: `Bearer ${cfg.supabaseServiceKey}`,
      Prefer: "return=minimal",
    },
    body: JSON.stringify(body),
  });
  return res.ok;
}

export function markRecipientSent(cfg: ProjectConfig, id: string): Promise<boolean> {
  return patchRecipient(cfg, id, { status: "sent", sent_at: new Date().toISOString() });
}

export function markRecipientFailed(cfg: ProjectConfig, id: string, errorMessage: string): Promise<boolean> {
  return patchRecipient(cfg, id, { status: "failed", error_message: errorMessage });
}

export async function getRecipientCounts(
  cfg: ProjectConfig,
  campaignId: string,
): Promise<{ pending: number; sent: number; failed: number }> {
  const countFor = async (status: string): Promise<number> => {
    const res = await fetch(
      `${cfg.supabaseUrl}/rest/v1/campaign_recipients?campaign_id=eq.${campaignId}&status=eq.${status}`,
      {
        method: "HEAD",
        headers: {
          apikey: cfg.supabaseAnonKey,
          Authorization: `Bearer ${cfg.supabaseServiceKey}`,
          Range: "0-0",
          Prefer: "count=exact",
        },
      },
    );
    return parseInt(res.headers.get("content-range")?.split("/")[1] || "0", 10);
  };

  const [pending, sent, failed] = await Promise.all([
    countFor("pending"),
    countFor("sent"),
    countFor("failed"),
  ]);
  return { pending, sent, failed };
}

export async function unsubscribeSubscriber(cfg: ProjectConfig, email: string): Promise<void> {
  await fetch(`${cfg.supabaseUrl}/rest/v1/subscribers?email=eq.${email}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      apikey: cfg.supabaseAnonKey,
      Authorization: `Bearer ${cfg.supabaseServiceKey}`,
      Prefer: "return=minimal",
    },
    body: JSON.stringify({ subscribed: false }),
  });
}

export async function updateCampaignStats(
  cfg: ProjectConfig,
  campaignId: string,
  sent: number,
  failed: number,
  recipients: number,
): Promise<boolean> {
  const status = recipients > 0 && failed === recipients ? "failed" : "sent";
  const res = await fetch(`${cfg.supabaseUrl}/rest/v1/campaigns?id=eq.${campaignId}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      apikey: cfg.supabaseAnonKey,
      Authorization: `Bearer ${cfg.supabaseServiceKey}`,
      Prefer: "return=minimal",
    },
    body: JSON.stringify({
      total_sent: sent,
      total_failed: failed,
      total_recipients: recipients,
      status,
      sent_at: new Date().toISOString(),
    }),
  });
  return res.ok;
}
