import { Env } from "./env";

export interface ResendPayload {
  from: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
  reply_to?: string;
  attachments?: { filename: string; content: string; contentType?: string }[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function resendSend(env: Env, payload: ResendPayload): Promise<void> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Resend send failed: ${res.status} ${errText}`);
  }
}

export interface ResendBatchResult {
  id?: string;
  error?: { message?: string };
}

export async function resendBatch(env: Env, payloads: ResendPayload[]): Promise<ResendBatchResult[]> {
  const results: ResendBatchResult[] = [];
  const BATCH_SIZE = 100;
  const THROTTLE_MS = 1100;

  for (let i = 0; i < payloads.length; i += BATCH_SIZE) {
    if (i > 0) {
      await sleep(THROTTLE_MS);
    }

    const batch = payloads.slice(i, i + BATCH_SIZE);
    const res = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
      },
      body: JSON.stringify(batch),
    });

    if (!res.ok) {
      const errText = await res.text();
      if (res.status === 429) {
        await sleep(2000);
        const retry = await fetch("https://api.resend.com/emails/batch", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${env.RESEND_API_KEY}`,
          },
          body: JSON.stringify(batch),
        });
        if (!retry.ok) {
          const retryErr = await retry.text();
          throw new Error(`Resend batch failed after retry: ${retry.status} ${retryErr}`);
        }
        const retryResults = await retry.json() as ResendBatchResult[];
        results.push(...retryResults);
        continue;
      }
      throw new Error(`Resend batch failed: ${res.status} ${errText}`);
    }

    const batchResults = await res.json() as ResendBatchResult[];
    results.push(...batchResults);
  }

  return results;
}
