export const OPPORTUNITY_STATUSES = ["Open", "Closed", "Draft"] as const;

export const REGISTRATION_STATUSES = ["confirmed", "pending", "cancelled"] as const;

export function isSafeId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value);
}

export function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function normalizeOpportunityStatus(value: unknown): string | null {
  const normalized = asString(value)?.toLowerCase();
  if (!normalized) return null;
  if (normalized === "published" || normalized === "open") return "Open";
  if (normalized === "closed") return "Closed";
  if (normalized === "draft") return "Draft";
  return null;
}

export function isValidApplicationLink(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (value === "apply") return true;
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function parseDateValue(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const timestamp = typeof value === "number" ? value : Date.parse(String(value));
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function normalizeEmailList(value: unknown): { ok: true; emails: string[] } | { ok: false; error: string } {
  const values = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : null;
  if (!values) return { ok: false, error: "organizer_emails must be an array of email addresses" };

  const emails: string[] = [];
  for (const entry of values) {
    if (typeof entry !== "string") return { ok: false, error: "organizer_emails must contain only email addresses" };
    const email = entry.trim().toLowerCase();
    if (!email) continue;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: `Invalid email address: ${email}` };
    if (!emails.includes(email)) emails.push(email);
  }
  return { ok: true, emails };
}

function normalizeOptionalText(value: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === null || value === undefined || value === "") return { ok: true, value: null };
  const text = asString(value);
  if (!text) return { ok: false, error: "Invalid text value" };
  return { ok: true, value: text };
}

export function normalizeCompanyContactFields(body: Record<string, unknown>): string | null {
  for (const field of ["momo_pay_code", "momo_pay_name"] as const) {
    if (!(field in body)) continue;
    const normalized = normalizeOptionalText(body[field]);
    if (!normalized.ok) return `Invalid ${field}`;
    body[field] = normalized.value;
  }

  if ("organizer_emails" in body) {
    const normalized = normalizeEmailList(body.organizer_emails);
    if (!normalized.ok) return normalized.error;
    body.organizer_emails = normalized.emails;
  }

  return null;
}

export function normalizeTags(value: unknown): string[] | string | null {
  if (Array.isArray(value)) {
    return value.filter((tag): tag is string => typeof tag === "string").map(tag => tag.trim()).filter(Boolean);
  }
  if (typeof value === "string") return value;
  return null;
}

export function clampInt(value: string | null, fallback: number, min: number, max: number): number {
  const parsed = parseInt(value || "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
