import { EmailAttachment } from "./env";

export interface ResendEnv {
  RESEND_API_KEY: string;
}

export interface ResendPayload {
  from: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
  reply_to?: string;
  attachments?: EmailAttachment[];
  headers?: Record<string, string>;
}

export interface ResendBatchResult {
  id?: string;
  error?: { message?: string };
}

export class ResendError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "ResendError";
    this.status = status;
    this.code = code;
  }
}

export function resendErrorStatus(error: unknown): number {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return 502;
  if (error instanceof ResendError) {
    if (error.status === 401 || error.status === 403) return 502;
    if (error.status === 429) return 429;
    if (error.status >= 500) return 502;
    if (error.status >= 400) return 400;
  }
  return 502;
}

export function resendErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Failed to send email";
}

const REQUEST_TIMEOUT_MS = 10_000;
const BATCH_CONCURRENCY = 5;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildResendBody(payload: ResendPayload): Record<string, unknown> {
  const attachments = payload.attachments?.length
    ? payload.attachments.map((attachment) => {
        const cid = attachment.cid || attachment.contentId;
        return {
          filename: attachment.filename,
          content: attachment.content,
          ...(attachment.contentType ? { content_type: attachment.contentType } : {}),
          ...(cid ? { content_id: cid } : {}),
        };
      })
    : undefined;

  return {
    from: payload.from,
    to: payload.to,
    subject: payload.subject,
    html: payload.html,
    ...(payload.text ? { text: payload.text } : {}),
    ...(payload.reply_to ? { reply_to: payload.reply_to } : {}),
    ...(attachments ? { attachments } : {}),
    ...(payload.headers && Object.keys(payload.headers).length ? { headers: payload.headers } : {}),
  };
}

export function estimateResendPayloadBytes(payload: ResendPayload): number {
  return new TextEncoder().encode(JSON.stringify(buildResendBody(payload))).length;
}

async function responseData(res: Response): Promise<Record<string, unknown> | null> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { message: text };
  }
}

function messageFromData(data: Record<string, unknown> | null, status: number): string {
  const message = data?.message;
  if (typeof message === "string" && message.trim()) return message.trim();
  return `Resend send failed (${status})`;
}

export async function resendSend(env: ResendEnv, payload: ResendPayload): Promise<string> {
  if (!env.RESEND_API_KEY) throw new ResendError("RESEND_API_KEY is not configured", 500, "MISSING_CONFIG");

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
    },
    body: JSON.stringify(buildResendBody(payload)),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const data = await responseData(res);
  if (!res.ok) {
    const code = typeof data?.name === "string" ? data.name : `HTTP_${res.status}`;
    throw new ResendError(messageFromData(data, res.status), res.status, code);
  }

  const id = data?.id;
  if (typeof id !== "string" || !id) {
    throw new ResendError("Resend response missing email id", 502, "MISSING_ID");
  }
  return id;
}

export async function resendBatch(env: ResendEnv, payloads: ResendPayload[]): Promise<ResendBatchResult[]> {
  const results: ResendBatchResult[] = Array.from({ length: payloads.length }, () => ({}));

  for (let i = 0; i < payloads.length; i += BATCH_CONCURRENCY) {
    const chunk = payloads.slice(i, i + BATCH_CONCURRENCY);
    const outcomes = await Promise.all(
      chunk.map(async (payload) => {
        try {
          const id = await resendSend(env, payload);
          return { ok: true as const, id };
        } catch (error) {
          return { ok: false as const, message: error instanceof Error ? error.message : String(error) };
        }
      }),
    );

    const failed = outcomes.filter((outcome) => !outcome.ok).length;
    if (failed === chunk.length) {
      const first = outcomes[0];
      throw new Error(!first.ok ? first.message : "Resend batch failed");
    }

    outcomes.forEach((outcome, index) => {
      results[i + index] = outcome.ok
        ? { id: outcome.id }
        : { error: { message: outcome.message } };
    });

    if (i + BATCH_CONCURRENCY < payloads.length) await sleep(200);
  }

  return results;
}
