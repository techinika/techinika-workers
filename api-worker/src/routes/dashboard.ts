import { Env } from "../env";
import { jsonResp, supabaseGet } from "../supabase";
import { canonicalApplicationStatus, emptyApplicationStatusCounts, feedbackTime } from "../statuses";

type EventRow = { id: string; title?: string | null };
type OpportunityRow = { id: string; title?: string | null };
type RegistrationRow = { event_id?: string | null; status?: string | null; checked_in?: boolean | null };
type ApplicationStageRow = {
  opportunity_id?: string | null;
  feedback?: { status?: string | null; created_at?: string | null }[] | null;
};

type EventStat = {
  id: string;
  title: string | null;
  total: number;
  confirmed: number;
  checked_in: number;
  pending_approval: number;
};

const PAGE_SIZE = 500;
const MAX_ROWS = 10000;

async function fetchAll<T>(env: Env, table: string, query: string): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE_SIZE) {
    const res = await supabaseGet(env, table, `${query}&limit=${PAGE_SIZE}&offset=${offset}`);
    if (!res.ok) throw new Error(await res.text());
    const page = await res.json() as T[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
  return rows;
}

async function fetchByColumnIn<T>(env: Env, table: string, column: string, ids: string[], query: string): Promise<T[]> {
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    rows.push(...await fetchAll<T>(env, table, `${query}&${column}=in.(${chunk.join(",")})`));
  }
  return rows;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export async function handleGetCompanyDashboardSummary(env: Env, companyId: string, origin: string | null) {
  let events: EventRow[];
  let opportunities: OpportunityRow[];

  try {
    const [eventsRes, opportunitiesRes] = await Promise.all([
      supabaseGet(env, "events", `organizer_id=eq.${companyId}&select=id,title,organizer_emails&order=start_date.desc&limit=200`),
      supabaseGet(env, "opportunities", `company_id=eq.${companyId}&select=id,title&order=created_at.desc&limit=200`),
    ]);
    if (!eventsRes.ok) throw new Error(await eventsRes.text());
    if (!opportunitiesRes.ok) throw new Error(await opportunitiesRes.text());
    events = await eventsRes.json() as EventRow[];
    opportunities = await opportunitiesRes.json() as OpportunityRow[];
  } catch (error) {
    return jsonResp({ error: errorMessage(error, "Failed to load company events") }, 400, origin);
  }

  const eventIds = events.map(event => event.id).filter(Boolean);
  const opportunityIds = opportunities.map(opportunity => opportunity.id).filter(Boolean);

  let registrations: RegistrationRow[] = [];
  let applications: ApplicationStageRow[] = [];

  try {
    [registrations, applications] = await Promise.all([
      eventIds.length
        ? fetchByColumnIn<RegistrationRow>(env, "event_registrations", "event_id", eventIds, "select=event_id,status,checked_in")
        : Promise.resolve([]),
      opportunityIds.length
        ? fetchByColumnIn<ApplicationStageRow>(
            env,
            "applications",
            "opportunity_id",
            opportunityIds,
            "select=opportunity_id,feedback:applications_feedback(status,created_at)&feedback.order=created_at.desc",
          )
        : Promise.resolve([]),
    ]);
  } catch (error) {
    return jsonResp({ error: errorMessage(error, "Failed to load registration and application data") }, 400, origin);
  }

  const eventStats = new Map<string, EventStat>();
  for (const event of events) {
    eventStats.set(event.id, {
      id: event.id,
      title: event.title || null,
      total: 0,
      confirmed: 0,
      checked_in: 0,
      pending_approval: 0,
    });
  }

  for (const registration of registrations) {
    const stat = registration.event_id ? eventStats.get(registration.event_id) : undefined;
    if (!stat) continue;
    stat.total += 1;
    if (registration.status === "confirmed") stat.confirmed += 1;
    if (registration.checked_in === true) stat.checked_in += 1;
    if (registration.status === "pending" || registration.status === "confirmation_pending") stat.pending_approval += 1;
  }

  const stageStats = new Map<string, Record<string, number>>();
  for (const opportunity of opportunities) {
    stageStats.set(opportunity.id, emptyApplicationStatusCounts(0));
  }

  for (const application of applications) {
    const counts = application.opportunity_id ? stageStats.get(application.opportunity_id) : undefined;
    if (!counts) continue;
    counts.total += 1;
    const feedback = [...(application.feedback || [])].sort((a, b) => feedbackTime(b) - feedbackTime(a));
    const status = canonicalApplicationStatus(feedback[0]?.status);
    if (status in counts) counts[status] += 1;
  }

  const eventSummaries = [...eventStats.values()];
  const opportunitySummaries = opportunities.map(opportunity => ({
    id: opportunity.id,
    title: opportunity.title || null,
    status_counts: stageStats.get(opportunity.id) || emptyApplicationStatusCounts(0),
  }));

  return jsonResp({
    totals: {
      events: eventSummaries.length,
      registrations: eventSummaries.reduce((sum, stat) => sum + stat.total, 0),
      opportunities: opportunitySummaries.length,
      applications: opportunitySummaries.reduce((sum, opportunity) => sum + opportunity.status_counts.total, 0),
    },
    events: eventSummaries,
    opportunities: opportunitySummaries,
  }, 200, origin);
}
