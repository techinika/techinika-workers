import { Env, EmailMessage, resolveProject } from "./env";
import { resendSend, resendBatch, ResendPayload } from "./resend";
import { wrapInEmailTemplate } from "./template";

const DEFAULT_FROM = "Techinika <no-reply@techinika.com>";
import {
  getPendingRecipients,
  markRecipientSent,
  markRecipientFailed,
  getRecipientCounts,
  updateCampaignStats,
  unsubscribeSubscriber,
} from "./supabase";

const DEFAULT_UNSUBSCRIBE_URL = "https://techinika.com/unsubscribe";

function payload(env: Env, msg: EmailMessage, to: string): ResendPayload {
  const isCampaign = msg.kind === "campaign";
  const html = isCampaign ? wrapInEmailTemplate(msg.html, DEFAULT_UNSUBSCRIBE_URL) : msg.html;

  return {
    from: msg.from || env.RESEND_FROM || DEFAULT_FROM,
    to,
    subject: msg.subject,
    html,
    ...(msg.text ? { text: msg.text } : {}),
    ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
    ...(msg.attachments ? { attachments: msg.attachments } : {}),
  };
}

async function handleSingle(env: Env, msg: EmailMessage): Promise<void> {
  if (!msg.to) throw new Error("single email missing to");
  await resendSend(env, payload(env, msg, msg.to));
}

async function handleDigest(env: Env, msg: EmailMessage): Promise<void> {
  if (!msg.toList?.length) throw new Error("digest email missing toList");
  const payloads = msg.toList.map((to) => payload(env, msg, to));
  const results = await resendBatch(env, payloads);

  const cfg = resolveProject(env, msg.project || "shared");
  const failedEmails = msg.toList.filter((_, i) => results[i]?.error);
  if (cfg && failedEmails.length > 0) {
    await Promise.all(failedEmails.map((email) => unsubscribeSubscriber(cfg, email)));
  }
}

async function handleCampaign(env: Env, msg: EmailMessage): Promise<void> {
  const cfg = resolveProject(env, msg.project || "shared");
  if (!cfg) throw new Error(`No Supabase config for project: ${msg.project}`);

  if (!msg.campaignId) {
    if (!msg.toList?.length) throw new Error("campaign email missing recipients");
    await resendBatch(env, msg.toList.map((to) => payload(env, msg, to)));
    return;
  }

  const { campaignId } = msg;

  let iterations = 0;
  while (iterations < 200) {
    iterations++;
    const recipients = await getPendingRecipients(cfg, campaignId, 100);
    if (recipients.length === 0) break;

    const results = await resendBatch(env, recipients.map((r) => payload(env, msg, r.email)));

    const failed = new Set<number>();
    results.forEach((r, idx) => {
      if (r.error) failed.add(idx);
    });

    await Promise.all(
      recipients.map((r, idx) =>
        failed.has(idx)
          ? markRecipientFailed(cfg, r.id, results[idx]?.error?.message || "Send failed")
          : markRecipientSent(cfg, r.id),
      ),
    );

    if (recipients.length === 100) {
      await new Promise((r) => setTimeout(r, 1200));
    }
  }

  const counts = await getRecipientCounts(cfg, campaignId);
  await updateCampaignStats(cfg, campaignId, counts.sent, counts.failed, counts.sent + counts.failed);
}

export default {
  async queue(batch: MessageBatch<EmailMessage>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      const msg = message.body;
      try {
        switch (msg.kind) {
          case "single":
            await handleSingle(env, msg);
            break;
          case "digest":
            await handleDigest(env, msg);
            break;
          case "campaign":
            await handleCampaign(env, msg);
            break;
          default:
            console.error(`Unknown email message kind: ${(msg as { kind?: string }).kind}`);
            break;
        }
        message.ack();
      } catch (error) {
        console.error("Queue message error:", error);
        message.retry();
      }
    }
  },
};
