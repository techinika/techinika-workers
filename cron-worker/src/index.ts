import { Env } from "./env";

type EventRow = {
  id: string;
  title?: string | null;
  slug?: string | null;
  status?: string | null;
  is_public?: boolean | null;
  start_date?: string | null;
  end_date?: string | null;
  location?: string | null;
  is_virtual?: boolean | null;
  meeting_url?: string | null;
  organizer_emails?: string[] | null;
  reminder_sent_at?: string | null;
};

type RegistrationRow = { email?: string | null; status?: string | null };

const CONFIRMED = new Set(["confirmed", "approved", "registered", "attending"]);
const BATCH_SIZE = 50;

function sbHeaders(env: Env): Record<string, string> {
  return {
    apikey: env.SUPABASE_ANON_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`,
    "Content-Type": "application/json",
  };
}

async function sbGet<T>(env: Env, table: string, query: string): Promise<T[]> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}?${query}`, {
    headers: sbHeaders(env),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase GET ${table} failed (${res.status}): ${text.slice(0, 300)}`);
  }
  return (await res.json()) as T[];
}

async function sbPatch(env: Env, table: string, query: string, body: Record<string, unknown>): Promise<number> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}?${query}`, {
    method: "PATCH",
    headers: { ...sbHeaders(env), Prefer: "return=representation" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase PATCH ${table} failed (${res.status}): ${text.slice(0, 300)}`);
  }
  const rows = (await res.json()) as unknown[];
  return Array.isArray(rows) ? rows.length : 0;
}

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function dayEnd(d: Date): Date {
  const end = new Date(d);
  // if date-only (midnight UTC) treat as end of that day
  if (end.getUTCHours() === 0 && end.getUTCMinutes() === 0 && end.getUTCSeconds() === 0) {
    end.setUTCHours(23, 59, 59, 999);
  }
  return end;
}

function desiredStatus(event: EventRow, now: Date): "Upcoming" | "Happening" | "Past" | null {
  const start = parseDate(event.start_date);
  if (!start) return null;
  const endRaw = parseDate(event.end_date);
  const end = endRaw ? dayEnd(endRaw) : dayEnd(start);
  if (now < start) return "Upcoming";
  if (now > end) return "Past";
  return "Happening";
}

async function transitionStatuses(env: Env, now: Date): Promise<{ scanned: number; updated: number }> {
  const events = await sbGet<EventRow>(
    env,
    "events",
    "select=id,status,start_date,end_date,is_public&is_public=eq.true&start_date=not.is.null&limit=1000",
  );
  let updated = 0;
  for (const event of events) {
    const next = desiredStatus(event, now);
    if (!next || next === event.status) continue;
    try {
      const n = await sbPatch(env, "events", `id=eq.${encodeURIComponent(event.id)}&status=neq.${encodeURIComponent(next)}`, {
        status: next,
        updated_at: now.toISOString(),
      });
      updated += n;
    } catch (err) {
      console.error(`Status transition failed for event ${event.id}:`, err instanceof Error ? err.message : String(err));
    }
  }
  return { scanned: events.length, updated };
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

function eventLink(event: EventRow): string {
  const slug = (event.slug || event.id || "").trim();
  return `https://techinika.com/events/${encodeURIComponent(slug)}`;
}

function buildReminderHtml(event: EventRow, start: Date): string {
  const title = escapeHtml(event.title || "your event");
  const when = start.toLocaleString("en-US", { dateStyle: "full", timeStyle: "short", timeZone: "UTC" }) + " UTC";
  const location = event.is_virtual ? "Online" : (event.location || "See event page");
  const safeLocation = escapeHtml(location);
  const meeting = event.is_virtual && event.meeting_url ? `<p><strong>Join link:</strong> <a href="${escapeHtml(event.meeting_url)}">${escapeHtml(event.meeting_url)}</a></p>` : "";
  const url = eventLink(event);
  return `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <div style="background: #0b5fff; padding: 20px; text-align: center;">
        <h1 style="color: #fff; margin: 0;">Event reminder</h1>
      </div>
      <div style="padding: 20px; border: 1px solid #e5e7eb; border-top: none; color: #111827;">
        <p>Hello,</p>
        <p>This is a reminder that <strong>${title}</strong> starts in the next 24 hours.</p>
        <p><strong>When:</strong> ${escapeHtml(when)}<br/><strong>Where:</strong> ${safeLocation}</p>
        ${meeting}
        <p style="margin: 24px 0;"><a href="${url}" style="background:#0b5fff;color:#fff;padding:10px 16px;text-decoration:none;border-radius:6px;">View event details</a></p>
        <p style="color:#6b7280;font-size:13px;">You’re receiving this because you registered for this event.</p>
      </div>
    </div>`;
}

async function sendBatch(env: Env, toList: string[], subject: string, html: string): Promise<{ sent: number; failed: string[]; ok: boolean }> {
  const base = (env.COMMS_API_URL || "https://comms.api.techinika.com").replace(/\/+$/, "");
  const res = await fetch(`${base}/api/send-batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": env.WORKER_API_KEY },
    body: JSON.stringify({ toList, subject, html, text: subject }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => ({})) as { sent?: number; failed?: string[]; error?: string; success?: boolean };
  if (!res.ok) {
    console.error("Comms send-batch failed:", res.status, data.error || "unknown error");
    return { sent: 0, failed: toList, ok: false };
  }
  return { sent: Number(data.sent || 0), failed: Array.isArray(data.failed) ? data.failed : [], ok: data.success !== false };
}

async function sendReminders(env: Env, now: Date): Promise<{ candidates: number; reminded: number; emailsSent: number }> {
  const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const nowIso = now.toISOString();
  const events = await sbGet<EventRow>(
    env,
    "events",
    `select=id,title,slug,start_date,end_date,location,is_virtual,meeting_url,organizer_emails,reminder_sent_at,status,is_public` +
      `&is_public=eq.true&status=eq.Upcoming&reminder_sent_at=is.null&start_date=gt.${encodeURIComponent(nowIso)}&start_date=lte.${encodeURIComponent(in24h)}&limit=200`,
  );

  let reminded = 0;
  let emailsSent = 0;
  for (const event of events) {
    const start = parseDate(event.start_date);
    if (!start) continue;
    try {
      // claim the event to avoid duplicate sends across cron runs (only if not already claimed)
      const claimed = await sbPatch(env, "events", `id=eq.${encodeURIComponent(event.id)}&reminder_sent_at=is.null`, {
        reminder_sent_at: now.toISOString(),
        updated_at: now.toISOString(),
      });
      if (claimed === 0) continue;

      const regs = await sbGet<RegistrationRow>(
        env,
        "event_registrations",
        `event_id=eq.${encodeURIComponent(event.id)}&select=email,status&limit=5000`,
      );
      const seen = new Set<string>();
      const recipients: string[] = [];
      for (const r of regs) {
        const status = (r.status || "").toLowerCase().trim();
        if (status && !CONFIRMED.has(status)) continue;
        const email = (r.email || "").trim().toLowerCase();
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || seen.has(email)) continue;
        seen.add(email);
        recipients.push(email);
      }

      if (recipients.length === 0) {
        console.log(`Event ${event.id}: no confirmed attendees to remind`);
        reminded += 1;
        continue;
      }

      const subject = `Reminder: ${event.title || "Your event"} starts soon`;
      const html = buildReminderHtml(event, start);
      let allOk = true;
      for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
        const chunk = recipients.slice(i, i + BATCH_SIZE);
        const result = await sendBatch(env, chunk, subject, html);
        emailsSent += result.sent;
        if (!result.ok || result.failed.length > 0) {
          allOk = false;
          console.error(`Event ${event.id}: reminder batch had failures`, { sent: result.sent, failed: result.failed.length });
        }
      }
      if (!allOk) {
        // allow a future retry by clearing the claim when delivery was not fully successful
        await sbPatch(env, "events", `id=eq.${encodeURIComponent(event.id)}`, { reminder_sent_at: null, updated_at: new Date().toISOString() });
      } else {
        reminded += 1;
      }
    } catch (err) {
      console.error(`Reminder processing failed for event ${event.id}:`, err instanceof Error ? err.message : String(err));
      try {
        await sbPatch(env, "events", `id=eq.${encodeURIComponent(event.id)}`, { reminder_sent_at: null, updated_at: new Date().toISOString() });
      } catch {}
    }
  }

  return { candidates: events.length, reminded, emailsSent };
}

async function publishScheduledArticles(env: Env): Promise<void> {
  try {
    const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/publish_scheduled_articles`, {
      method: "POST",
      headers: sbHeaders(env),
      body: "{}",
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error();
    const { published, failed } = await res.json<{ published: number; failed: number }>();
    if (!Number.isSafeInteger(published) || !Number.isSafeInteger(failed)) throw new Error();
    console.log(`Scheduled articles: published=${published} failed=${failed}`);
  } catch {
    console.error("Scheduled articles: failedRuns=1");
  }
}

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (controller.cron === "*/5 * * * *") {
      ctx.waitUntil(publishScheduledArticles(env));
      return;
    }

    ctx.waitUntil((async () => {
      const now = new Date();
      try {
        const statusRes = await transitionStatuses(env, now);
        console.log(`Event status transition: scanned=${statusRes.scanned} updated=${statusRes.updated}`);
      } catch (err) {
        console.error("Event status transition error:", err instanceof Error ? err.message : String(err));
      }

      try {
        const reminderRes = await sendReminders(env, now);
        console.log(`Event reminders: candidates=${reminderRes.candidates} reminded=${reminderRes.reminded} emailsSent=${reminderRes.emailsSent}`);
      } catch (err) {
        console.error("Event reminder error:", err instanceof Error ? err.message : String(err));
      }
    })());
  },

  // manual trigger for testing (protected)
  async fetch(request: Request, env: Env): Promise<Response> {
    const key = request.headers.get("X-API-Key");
    const auth = request.headers.get("Authorization") || "";
    const ok = !!env.WORKER_API_KEY && (key === env.WORKER_API_KEY || auth === `Bearer ${env.WORKER_API_KEY}`);
    if (!ok) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
    const now = new Date();
    const statusRes = await transitionStatuses(env, now).catch((e) => ({ error: String(e) }));
    const reminderRes = await sendReminders(env, now).catch((e) => ({ error: String(e) }));
    return new Response(JSON.stringify({ ok: true, now: now.toISOString(), statusRes, reminderRes }), {
      headers: { "Content-Type": "application/json" },
    });
  },
};
