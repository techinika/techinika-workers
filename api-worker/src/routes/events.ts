import { Env } from "../env";
import { jsonResp, supabaseHeaders, supabaseGet, supabaseInsert, supabaseUpdate, supabaseDelete, supabaseCount } from "../supabase";
import { requireCompany, requireUser, EVENT_ROLES, MembershipOutcome } from "../authz";
import {
  resolveCompanyLogo,
  resolveSpeakerAssets,
  COMPANY_WITH_LOGO_SELECT,
  SPEAKER_WITH_ASSETS_SELECT,
  EVENT_SELECT,
  CompanyWithAsset,
  SpeakerWithAsset,
} from "../hydration";
import {
  asString,
  clampInt,
  isSafeId,
  normalizeEmailList,
  normalizeTags,
  parseDateValue,
  REGISTRATION_STATUSES,
} from "../validation";

// ── Event authorization helper ──────────────────────────────

async function authorizeEvent(request: Request, env: Env, origin: string | null, eventId: string, roles = EVENT_ROLES): Promise<MembershipOutcome> {
  const eventRes = await supabaseGet(env, "events", `id=eq.${eventId}&select=organizer_id,organizer_emails&limit=1`);
  if (!eventRes.ok) return { ok: false, response: jsonResp({ error: "Event not found" }, 404, origin) };
  const events = await eventRes.json() as { organizer_id?: string }[];
  const organizerId = events[0]?.organizer_id;
  if (!organizerId) return { ok: false, response: jsonResp({ error: "Event not found" }, 404, origin) };
  return requireCompany(request, env, origin, organizerId, roles);
}

// ── Events CRUD ─────────────────────────────────────────────

function validateEventDates(
  body: Record<string, unknown>,
  existing: Record<string, unknown> | null,
  origin: string | null,
): Response | null {
  const start = parseDateValue("start_date" in body ? body.start_date : existing?.start_date);
  const end = parseDateValue("end_date" in body ? body.end_date : existing?.end_date);
  if (start !== null && end !== null && end < start) {
    return jsonResp({ error: "end_date must be on or after start_date" }, 400, origin);
  }
  return null;
}

function normalizeEventBody(body: Record<string, unknown>, origin: string | null): Response | null {
  if ("registration_type" in body) body.registration_type = asString(body.registration_type);
  if ("tags" in body) body.tags = normalizeTags(body.tags);
  if ("seo_description" in body && typeof body.seo_description === "string") {
    body.seo_description = body.seo_description.trim();
  }
  if ("organizer_emails" in body) {
    const normalized = normalizeEmailList(body.organizer_emails);
    if (!normalized.ok) return jsonResp({ error: normalized.error }, 400, origin);
    body.organizer_emails = normalized.emails;
  }
  return null;
}

async function getEventDateValues(env: Env, eventId: string): Promise<Record<string, unknown> | null> {
  const res = await supabaseGet(env, "events", `id=eq.${eventId}&select=start_date,end_date,organizer_emails&limit=1`);
  if (!res.ok) return null;
  const rows = await res.json() as Record<string, unknown>[];
  return rows[0] || null;
}

export async function handleGetEventById(env: Env, eventId: string, origin: string | null) {
  const res = await supabaseGet(env, "events", `id=eq.${eventId}&limit=1&select=${encodeURIComponent(EVENT_SELECT)}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0] || null, 200, origin);
}

export async function handleCreateEvent(request: Request, env: Env, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  const invalid = validateEventDates(body, null, origin);
  if (invalid) return invalid;
  const invalidBody = normalizeEventBody(body, origin);
  if (invalidBody) return invalidBody;
  const res = await supabaseInsert(env, "events", body);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 201, origin);
}

export async function handleUpdateEvent(request: Request, env: Env, eventId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  delete body?.organizer_id;
  const existing = "start_date" in body || "end_date" in body ? await getEventDateValues(env, eventId) : null;
  const invalid = validateEventDates(body, existing, origin);
  if (invalid) return invalid;
  const invalidBody = normalizeEventBody(body, origin);
  if (invalidBody) return invalidBody;
  const res = await supabaseUpdate(env, "events", `id=eq.${eventId}`, { ...body, updated_at: new Date().toISOString() });
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 200, origin);
}

export async function handleDeleteEvent(env: Env, eventId: string, origin: string | null) {
  const res = await supabaseDelete(env, "events", `id=eq.${eventId}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp({ success: true }, 200, origin);
}

// ── Event Schedule ──────────────────────────────────────────

export async function handleGetEventSchedules(env: Env, eventId: string, origin: string | null) {
  const res = await supabaseGet(env, "event_schedule", `event_id=eq.${eventId}&order=day_index.asc,order_index.asc`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp(await res.json(), 200, origin);
}

export async function handleCreateEventSchedule(request: Request, env: Env, eventId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  body.event_id = eventId;
  const res = await supabaseInsert(env, "event_schedule", body);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 201, origin);
}

export async function handleUpdateEventSchedule(request: Request, env: Env, scheduleId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  delete body?.event_id;
  const res = await supabaseUpdate(env, "event_schedule", `id=eq.${scheduleId}`, { ...body, updated_at: new Date().toISOString() });
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 200, origin);
}

export async function handleDeleteEventSchedule(env: Env, scheduleId: string, origin: string | null) {
  const res = await supabaseDelete(env, "event_schedule", `id=eq.${scheduleId}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp({ success: true }, 200, origin);
}

// ── Event Tickets ───────────────────────────────────────────

function numericValue(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return 0;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function validateTicketBody(
  body: Record<string, unknown>,
  existing: Record<string, unknown> | null,
  origin: string | null,
): Response | null {
  const start = parseDateValue("sales_start_at" in body ? body.sales_start_at : existing?.sales_start_at);
  const end = parseDateValue("sales_end_at" in body ? body.sales_end_at : existing?.sales_end_at);
  if (start !== null && end !== null && end < start) {
    return jsonResp({ error: "sales_end_at must be on or after sales_start_at" }, 400, origin);
  }
  const price = numericValue("price" in body ? body.price : existing?.price);
  if (price === null || price < 0) {
    return jsonResp({ error: "price must be a non-negative number" }, 400, origin);
  }
  const quantity = numericValue("quantity" in body ? body.quantity : existing?.quantity);
  if (quantity === null || quantity < 0) {
    return jsonResp({ error: "quantity must be a non-negative number" }, 400, origin);
  }
  return null;
}

export async function handleGetEventTickets(env: Env, eventId: string, origin: string | null) {
  const res = await supabaseGet(env, "event_tickets", `event_id=eq.${eventId}&order=created_at.asc`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp(await res.json(), 200, origin);
}

export async function handleCreateEventTicket(request: Request, env: Env, eventId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  const invalid = validateTicketBody(body, null, origin);
  if (invalid) return invalid;
  body.event_id = eventId;
  const res = await supabaseInsert(env, "event_tickets", body);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 201, origin);
}

export async function handleUpdateEventTicket(request: Request, env: Env, ticketId: string, eventId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  delete body?.event_id;
  const existingRes = await supabaseGet(
    env,
    "event_tickets",
    `id=eq.${ticketId}&event_id=eq.${eventId}&select=sales_start_at,sales_end_at,price,quantity&limit=1`,
  );
  if (!existingRes.ok) return jsonResp({ error: await existingRes.text() }, 400, origin);
  const existing = await existingRes.json() as Record<string, unknown>[];
  if (!existing[0]) return jsonResp({ error: "Ticket not found" }, 404, origin);
  const invalid = validateTicketBody(body, existing[0], origin);
  if (invalid) return invalid;
  const res = await supabaseUpdate(env, "event_tickets", `id=eq.${ticketId}&event_id=eq.${eventId}`, {
    ...body,
    updated_at: new Date().toISOString(),
  });
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 200, origin);
}

export async function handleDeleteEventTicket(env: Env, ticketId: string, eventId: string, origin: string | null) {
  const res = await supabaseDelete(env, "event_tickets", `id=eq.${ticketId}&event_id=eq.${eventId}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp({ success: true }, 200, origin);
}

// ── Event Registrations ─────────────────────────────────────

const SERVER_REGISTRATION_FIELDS = [
  "checked_in_at",
  "confirmation_email_sent_at",
  "attendee_email",
  "attendee_name",
  "ticket_name",
  "unit_price",
  "currency",
] as const;

function stripServerRegistrationFields(body: Record<string, unknown>): void {
  for (const field of SERVER_REGISTRATION_FIELDS) delete body[field];
}

export async function handleGetEventRegistrations(env: Env, eventId: string, origin: string | null) {
  const res = await supabaseGet(env, "event_registrations", `event_id=eq.${eventId}&order=created_at.desc&select=*,ticket:event_tickets(*)`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp(await res.json(), 200, origin);
}

export async function handleCreateEventRegistration(request: Request, env: Env, eventId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  stripServerRegistrationFields(body);
  body.event_id = eventId;
  const res = await supabaseInsert(env, "event_registrations", body);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 201, origin);
}

export async function handleUpdateEventRegistration(request: Request, env: Env, regId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  delete body?.event_id;
  const checkedIn = body.checked_in;
  stripServerRegistrationFields(body);
  if (checkedIn === true) body.checked_in_at = new Date().toISOString();
  else if (checkedIn === false) body.checked_in_at = null;
  const res = await supabaseUpdate(env, "event_registrations", `id=eq.${regId}`, body);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 200, origin);
}

export async function handleBulkRegistrationStatus(request: Request, env: Env, eventId: string, origin: string | null) {
  let body: { registration_ids?: unknown; status?: unknown };
  try {
    body = await request.json() as typeof body;
  } catch {
    return jsonResp({ error: "Invalid JSON body" }, 400, origin);
  }

  if (!Array.isArray(body.registration_ids) || body.registration_ids.length === 0 || body.registration_ids.length > 500) {
    return jsonResp({ error: "registration_ids must contain between 1 and 500 ids" }, 400, origin);
  }
  const ids = [...new Set(body.registration_ids)];
  if (!ids.every(isSafeId)) return jsonResp({ error: "Invalid registration id" }, 400, origin);

  const status = asString(body.status);
  if (!status || !(REGISTRATION_STATUSES as readonly string[]).includes(status)) {
    return jsonResp({ error: "Invalid status" }, 400, origin);
  }

  const checkRes = await supabaseGet(
    env,
    "event_registrations",
    `id=in.(${ids.join(",")})&event_id=eq.${eventId}&select=id`,
  );
  if (!checkRes.ok) return jsonResp({ error: await checkRes.text() }, 400, origin);
  const owned = await checkRes.json() as { id: string }[];
  if (owned.length !== ids.length) {
    return jsonResp({ error: "One or more registrations do not belong to this event" }, 404, origin);
  }

  const res = await supabaseUpdate(
    env,
    "event_registrations",
    `id=in.(${ids.join(",")})&event_id=eq.${eventId}`,
    { status },
  );
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);

  return jsonResp({ updated: ids.length }, 200, origin);
}

type RegistrationRow = {
  id: string;
  status?: string | null;
  checked_in?: boolean | null;
  email?: string | null;
};

export async function handleEventCheckIn(request: Request, env: Env, eventId: string, origin: string | null) {
  let body: { code?: unknown; registration_id?: unknown; email?: unknown };
  try {
    body = await request.json() as typeof body;
  } catch {
    return jsonResp({ error: "Invalid JSON body" }, 400, origin);
  }

  let registrationId = asString(body.registration_id) || "";
  const code = asString(body.code) || "";
  if (!registrationId && code) {
    registrationId = code.replace(/^reg-/i, "");
  }
  const email = asString(body.email) || "";

  if (!registrationId && email) {
    const byEmailRes = await supabaseGet(
      env,
      "event_registrations",
      `event_id=eq.${eventId}&email=ilike.${encodeURIComponent(email)}&order=created_at.desc&limit=1&select=*`,
    );
    if (!byEmailRes.ok) return jsonResp({ error: await byEmailRes.text() }, 400, origin);
    const matches = await byEmailRes.json() as RegistrationRow[];
    registrationId = matches[0]?.id || "";
  }

  if (!isSafeId(registrationId)) {
    return jsonResp({ error: "A valid code, registration_id, or email is required" }, 400, origin);
  }

  const regRes = await supabaseGet(
    env,
    "event_registrations",
    `id=eq.${registrationId}&event_id=eq.${eventId}&select=*&limit=1`,
  );
  if (!regRes.ok) return jsonResp({ error: await regRes.text() }, 400, origin);
  const registrations = await regRes.json() as RegistrationRow[];
  const registration = registrations[0];
  if (!registration) return jsonResp({ error: "Registration not found" }, 404, origin);
  if (registration.checked_in === true) {
    return jsonResp({ error: "Already checked in", registration }, 409, origin);
  }

  const isPending = !registration.status || registration.status === "pending";
  const updateRes = await supabaseUpdate(
    env,
    "event_registrations",
    `id=eq.${registrationId}&event_id=eq.${eventId}&or=(checked_in.eq.false,checked_in.is.null)`,
    {
      checked_in: true,
      checked_in_at: new Date().toISOString(),
      ...(isPending ? { status: "confirmed" } : {}),
    },
  );
  if (!updateRes.ok) return jsonResp({ error: await updateRes.text() }, 400, origin);
  const updated = await updateRes.json() as RegistrationRow[];
  if (!updated[0]) {
    return jsonResp({ error: "Already checked in", registration }, 409, origin);
  }

  return jsonResp(updated[0], 200, origin);
}

// ── Event Meta Details ──────────────────────────────────────

export async function handleGetEventMetaDetails(env: Env, eventId: string, origin: string | null) {
  const res = await supabaseGet(env, "event_meta_details", `event_id=eq.${eventId}&limit=1`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0] || null, 200, origin);
}

export async function handleUpsertEventMetaDetails(request: Request, env: Env, eventId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  body.event_id = eventId;
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/event_meta_details`, {
    method: "POST",
    headers: { ...supabaseHeaders(env), Prefer: "return=representation,resolution=merge-duplicates" },
    body: JSON.stringify({ ...body, updated_at: new Date().toISOString() }),
  });
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 200, origin);
}

// ── Event Speakers ──────────────────────────────────────────

export async function handleGetEventSpeakers(env: Env, eventId: string, origin: string | null) {
  const select = `*, speaker:speakers(${SPEAKER_WITH_ASSETS_SELECT})`;
  const res = await supabaseGet(env, "event_speakers", `event_id=eq.${eventId}&order=speaking_order.asc&select=${encodeURIComponent(select)}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const rows = await res.json() as { speaker?: unknown | null }[];
  return jsonResp(
    rows.map(row => ({
      ...row,
      speaker: row.speaker ? resolveSpeakerAssets(row.speaker as SpeakerWithAsset) : row.speaker,
    })),
    200,
    origin,
  );
}

export async function handleAddEventSpeaker(request: Request, env: Env, eventId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  body.event_id = eventId;
  const res = await supabaseInsert(env, "event_speakers", body);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 201, origin);
}

export async function handleGetAllSpeakers(env: Env, url: URL, origin: string | null) {
  const q = asString(url.searchParams.get("q")) || "";
  const limit = clampInt(url.searchParams.get("limit"), 50, 1, 50);
  let query = `order=name&limit=${limit}&select=${encodeURIComponent(SPEAKER_WITH_ASSETS_SELECT)}`;
  if (q) query = `name=ilike.%25${encodeURIComponent(q)}%25&${query}`;
  const res = await supabaseGet(env, "speakers", query);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as SpeakerWithAsset[];
  return jsonResp(data.map(resolveSpeakerAssets), 200, origin);
}

export async function handleCreateSpeaker(request: Request, env: Env, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  const res = await supabaseInsert(env, "speakers", body);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 201, origin);
}

export async function handleUpdateSpeaker(request: Request, env: Env, speakerId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  const res = await supabaseUpdate(env, "speakers", `id=eq.${speakerId}`, body);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 200, origin);
}

export async function handleRemoveEventSpeaker(env: Env, eventId: string, speakerId: string, origin: string | null) {
  const res = await supabaseDelete(env, "event_speakers", `event_id=eq.${eventId}&speaker_id=eq.${speakerId}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp({ success: true }, 200, origin);
}

// ── Event Partners (event_companies) ────────────────────────

export async function handleGetEventPartners(env: Env, eventId: string, origin: string | null) {
  const select = `*, company:featured_startups(${COMPANY_WITH_LOGO_SELECT})`;
  const res = await supabaseGet(env, "event_companies", `event_id=eq.${eventId}&select=${encodeURIComponent(select)}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const rows = await res.json() as { company?: unknown | null }[];
  return jsonResp(
    rows.map(row => ({
      ...row,
      company: row.company ? resolveCompanyLogo(row.company as CompanyWithAsset) : row.company,
    })),
    200,
    origin,
  );
}

export async function handleAddEventPartner(request: Request, env: Env, eventId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  body.event_id = eventId;
  const res = await supabaseInsert(env, "event_companies", body);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 201, origin);
}

export async function handleUpdateEventPartner(request: Request, env: Env, partnerId: string, origin: string | null) {
  const body = await request.json() as Record<string, unknown>;
  delete body?.id;
  delete body?.event_id;
  const res = await supabaseUpdate(env, "event_companies", `id=eq.${partnerId}`, body);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const data = await res.json() as Record<string, unknown>[];
  return jsonResp(data[0], 200, origin);
}

export async function handleDeleteEventPartner(env: Env, partnerId: string, origin: string | null) {
  const res = await supabaseDelete(env, "event_companies", `id=eq.${partnerId}`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp({ success: true }, 200, origin);
}

// ── Event Invoices / Financials ─────────────────────────────

export async function handleGetEventInvoices(env: Env, eventId: string, origin: string | null) {
  const regRes = await supabaseGet(env, "event_registrations", `event_id=eq.${eventId}&select=id`);
  if (!regRes.ok) return jsonResp({ error: await regRes.text() }, 400, origin);
  const regs = await regRes.json() as { id: string }[];
  const regIds = regs.map(r => r.id);
  if (regIds.length === 0) return jsonResp([], 200, origin);

  const res = await supabaseGet(env, "event_invoices", `registration_id=in.(${regIds.join(",")})&order=created_at.desc&select=*,registration:event_registrations(*)`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  return jsonResp(await res.json(), 200, origin);
}

export async function handleGetEventFinancials(env: Env, eventId: string, origin: string | null) {
  const regRes = await supabaseGet(env, "event_registrations", `event_id=eq.${eventId}&select=id`);
  if (!regRes.ok) return jsonResp({ error: await regRes.text() }, 400, origin);
  const regs = await regRes.json() as { id: string }[];
  const regIds = regs.map(r => r.id);
  if (regIds.length === 0) return jsonResp({ total_revenue: 0, pending: 0, paid: 0, refunded: 0, invoice_count: 0 }, 200, origin);

  const res = await supabaseGet(env, "event_invoices", `registration_id=in.(${regIds.join(",")})&select=amount,currency,status`);
  if (!res.ok) return jsonResp({ error: await res.text() }, 400, origin);
  const invoices = await res.json() as { amount: number; currency: string; status: string }[];

  return jsonResp({
    total_revenue: invoices.filter(i => i.status === "paid").reduce((s, i) => s + Number(i.amount), 0),
    pending: invoices.filter(i => i.status === "pending").reduce((s, i) => s + Number(i.amount), 0),
    paid: invoices.filter(i => i.status === "paid").reduce((s, i) => s + Number(i.amount), 0),
    refunded: invoices.filter(i => i.status === "refunded").reduce((s, i) => s + Number(i.amount), 0),
    invoice_count: invoices.length,
  }, 200, origin);
}

// ── Event Stats ─────────────────────────────────────────────

export async function handleGetEventStats(env: Env, eventId: string, origin: string | null) {
  const eventRes = await supabaseGet(env, "events", `id=eq.${eventId}&select=views,organizer_emails`);
  if (!eventRes.ok) return jsonResp({ error: await eventRes.text() }, 400, origin);
  const events = await eventRes.json() as { views: number }[];

  const totalRegistrations = await supabaseCount(env, "event_registrations", `event_id=eq.${eventId}`);

  return jsonResp({ views: events[0]?.views || 0, total_registrations: totalRegistrations }, 200, origin);
}

// ── Router ──────────────────────────────────────────────────

export async function routeEvents(request: Request, env: Env, url: URL, origin: string | null): Promise<Response | null> {
  const method = request.method;
  const path = url.pathname;

  // Event CRUD
  if (path === "/api/events" && method === "POST") {
    let organizerId: string | null = null;
    try {
      const body = await request.clone().json() as { organizer_id?: string };
      organizerId = body.organizer_id || null;
    } catch {
      return jsonResp({ error: "Invalid JSON body" }, 400, origin);
    }
    if (!organizerId) return jsonResp({ error: "organizer_id is required" }, 400, origin);
    const auth = await requireCompany(request, env, origin, organizerId, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleCreateEvent(request, env, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+$/) && method === "GET") {
    const id = path.split("/")[3];
    return handleGetEventById(env, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+$/) && method === "PATCH") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleUpdateEvent(request, env, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+$/) && method === "DELETE") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleDeleteEvent(env, id, origin);
  }

  // Event schedules
  if (path.match(/^\/api\/events\/[^/]+\/schedules$/) && method === "GET") {
    const id = path.split("/")[3];
    return handleGetEventSchedules(env, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/schedules$/) && method === "POST") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleCreateEventSchedule(request, env, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/schedules\/[^/]+$/) && method === "PATCH") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    const scheduleId = path.split("/")[5];
    return handleUpdateEventSchedule(request, env, scheduleId, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/schedules\/[^/]+$/) && method === "DELETE") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    const scheduleId = path.split("/")[5];
    return handleDeleteEventSchedule(env, scheduleId, origin);
  }

  // Event tickets
  if (path.match(/^\/api\/events\/[^/]+\/tickets$/) && method === "GET") {
    const id = path.split("/")[3];
    return handleGetEventTickets(env, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/tickets$/) && method === "POST") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleCreateEventTicket(request, env, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/tickets\/[^/]+$/) && method === "PATCH") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    const ticketId = path.split("/")[5];
    return handleUpdateEventTicket(request, env, ticketId, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/tickets\/[^/]+$/) && method === "DELETE") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    const ticketId = path.split("/")[5];
    return handleDeleteEventTicket(env, ticketId, id, origin);
  }

  // Event registrations
  if (path.match(/^\/api\/events\/[^/]+\/registrations$/) && method === "GET") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleGetEventRegistrations(env, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/registrations$/) && method === "POST") {
    const body = await request.clone().json().catch(() => null) as { event_id?: string } | null;
    const eventId = body?.event_id || path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, eventId, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleCreateEventRegistration(request, env, eventId, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/registrations\/bulk$/) && method === "PATCH") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleBulkRegistrationStatus(request, env, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/registrations\/[^/]+$/) && method === "PATCH") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    const regId = path.split("/")[5];
    return handleUpdateEventRegistration(request, env, regId, origin);
  }

  // Atomic QR / email check-in
  if (path.match(/^\/api\/events\/[^/]+\/check-in$/) && method === "POST") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleEventCheckIn(request, env, id, origin);
  }

  // Event meta details
  if (path.match(/^\/api\/events\/[^/]+\/meta$/) && method === "POST") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleUpsertEventMetaDetails(request, env, id, origin);
  }

  // Event speakers
  if (path.match(/^\/api\/events\/[^/]+\/speakers$/) && method === "GET") {
    const id = path.split("/")[3];
    return handleGetEventSpeakers(env, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/speakers$/) && method === "POST") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleAddEventSpeaker(request, env, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/speakers\/[^/]+$/) && method === "DELETE") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    const parts = path.split("/");
    return handleRemoveEventSpeaker(env, parts[3], parts[5], origin);
  }

  // Speaker CRUD
  if (path === "/api/speakers" && method === "POST") {
    const user = await requireUser(request, env, origin);
    if (!user.ok) return user.response;
    return handleCreateSpeaker(request, env, origin);
  }
  if (path.match(/^\/api\/speakers\/[^/]+$/) && method === "PATCH") {
    const user = await requireUser(request, env, origin);
    if (!user.ok) return user.response;
    const speakerId = path.split("/")[3];
    return handleUpdateSpeaker(request, env, speakerId, origin);
  }
  if (path === "/api/speakers" && method === "GET") return handleGetAllSpeakers(env, url, origin);

  // Event partners
  if (path.match(/^\/api\/events\/[^/]+\/partners$/) && method === "GET") {
    const id = path.split("/")[3];
    return handleGetEventPartners(env, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/partners$/) && method === "POST") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleAddEventPartner(request, env, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/partners\/[^/]+$/) && method === "PATCH") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    const partnerId = path.split("/")[5];
    return handleUpdateEventPartner(request, env, partnerId, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/partners\/[^/]+$/) && method === "DELETE") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    const partnerId = path.split("/")[5];
    return handleDeleteEventPartner(env, partnerId, origin);
  }

  // Event invoices/financials
  if (path.match(/^\/api\/events\/[^/]+\/invoices$/) && method === "GET") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleGetEventInvoices(env, id, origin);
  }
  if (path.match(/^\/api\/events\/[^/]+\/financials$/) && method === "GET") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleGetEventFinancials(env, id, origin);
  }

  // Event stats
  if (path.match(/^\/api\/events\/[^/]+\/stats$/) && method === "GET") {
    const id = path.split("/")[3];
    const auth = await authorizeEvent(request, env, origin, id, EVENT_ROLES);
    if (!auth.ok) return auth.response;
    return handleGetEventStats(env, id, origin);
  }

  return null;
}