import { Env } from "../env";
import { supabaseGet } from "../supabase";
import { verifyApiKey } from "../auth";
import { cleanHtml, geminiGenerate, jsonResp } from "../gemini";

interface ApplicationInput {
  id: string;
  name: string | null;
  email: string | null;
  tender_email: string | null;
  cover_letter: string | null;
  resume_url: string | null;
  company_name: string | null;
  proposal_url: string | null;
}

interface ApplicantScore {
  id: string;
  name: string | null;
  email: string | null;
  tender_email: string | null;
  cover_letter: string | null;
  resume_url: string | null;
  score: number;
  reasoning: string;
}

type ScoredRow = { id: string; score: number; reasoning: string };

const PAGE_SIZE = 200;
const MAX_APPLICATIONS = 1000;
const BATCH_SIZE = 25;

const SCORE_SCHEMA: Record<string, unknown> = {
  type: "OBJECT",
  properties: {
    scores: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          name: { type: "STRING" },
          email: { type: "STRING" },
          tender_email: { type: "STRING" },
          cover_letter: { type: "STRING" },
          resume_url: { type: "STRING" },
          score: { type: "INTEGER" },
          reasoning: { type: "STRING" },
        },
        required: [
          "id",
          "name",
          "email",
          "tender_email",
          "cover_letter",
          "resume_url",
          "score",
          "reasoning",
        ],
      },
    },
  },
  required: ["scores"],
};

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeApplications(value: unknown): ApplicationInput[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    .map((item) => ({
      id: asText(item.id) || asText(item.application_id) || "",
      name: asText(item.name),
      email: asText(item.email),
      tender_email: asText(item.tender_email),
      cover_letter: asText(item.cover_letter),
      resume_url: asText(item.resume_url),
      company_name: asText(item.company_name),
      proposal_url: asText(item.proposal_url),
    }))
    .filter((app) => !!app.id);
}

async function fetchApplications(env: Env, opportunityId: string): Promise<ApplicationInput[]> {
  const applications: ApplicationInput[] = [];
  for (let offset = 0; offset < MAX_APPLICATIONS; offset += PAGE_SIZE) {
    const res = await supabaseGet(
      env,
      "applications",
      `opportunity_id=eq.${opportunityId}&select=id,name,email,tender_email,cover_letter,resume_url&order=created_at.desc&limit=${PAGE_SIZE}&offset=${offset}`,
    );
    if (!res.ok) throw new Error(`Failed to load applications: ${res.status}`);
    const rows = await res.json() as unknown;
    applications.push(...normalizeApplications(rows));
    if (!Array.isArray(rows) || rows.length < PAGE_SIZE) break;
  }
  return applications.slice(0, MAX_APPLICATIONS);
}

async function fetchOpportunity(env: Env, opportunityId: string) {
  const res = await supabaseGet(env, "opportunities", `id=eq.${opportunityId}&select=title,description,requirements&limit=1`);
  if (!res.ok) return null;
  const rows = await res.json() as {
    title?: string | null;
    description?: string | null;
    requirements?: string | null;
  }[];
  return rows[0] || null;
}

function promptApplications(applications: ApplicationInput[]): unknown[] {
  return applications.map((app) => ({
    id: app.id,
    name: app.name,
    email: app.email,
    tender_email: app.tender_email,
    cover_letter: app.cover_letter ? app.cover_letter.substring(0, 5000) : null,
    resume_url: app.resume_url,
    company_name: app.company_name,
    proposal_url: app.proposal_url,
  }));
}

function parseScoredRows(text: string): ScoredRow[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleanHtml(text));
  } catch {
    throw new Error("Gemini returned invalid JSON");
  }
  const records = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { scores?: unknown }).scores)
      ? (parsed as { scores: unknown[] }).scores
      : null;
  if (!records) throw new Error("Gemini response is missing the scores array");

  return records
    .filter((row): row is Record<string, unknown> => !!row && typeof row === "object")
    .map((row) => {
      const rawScore = Number(row.score);
      return {
        id: asText(row.id) || "",
        score: Number.isFinite(rawScore) ? Math.min(100, Math.max(0, Math.round(rawScore))) : 0,
        reasoning: (asText(row.reasoning) || "").substring(0, 500),
      };
    })
    .filter((row) => !!row.id);
}

async function scoreBatch(
  env: Env,
  title: string,
  description: string,
  requirements: string | null,
  applications: ApplicationInput[],
): Promise<ScoredRow[]> {
  const prompt = `You are a hiring and tender review assistant. Score every applicant against the same opportunity using identical criteria.

Opportunity: ${title}
Description: ${description.substring(0, 6000)}
Requirements: ${(requirements || "Not specified").substring(0, 3000)}

Job applicants may provide name, email, cover_letter, and resume_url. Tender or grant applicants may provide company_name, tender_email, proposal_url, and cover_letter. Use whichever fields are present; do not penalize missing fields that are not relevant to that applicant type.

Applicants (JSON):
${JSON.stringify(promptApplications(applications))}

Rules:
- Return exactly one score entry for each applicant id.
- score is an integer from 0 to 100 measuring overall fit.
- reasoning is one short paragraph of at most 300 characters.
- Echo each applicant's id and contact fields unchanged.
- Return ONLY a JSON object with a scores array. No markdown.

{"scores":[{"id":"...","name":"...","email":"...","tender_email":"...","cover_letter":"...","resume_url":"...","score":0,"reasoning":"..."}]}`;

  const text = await geminiGenerate(env, {
    model: "gemini-2.5-flash",
    prompt,
    temperature: 0.2,
    json: true,
    responseSchema: SCORE_SCHEMA,
  });
  const rows = parseScoredRows(text);
  if (rows.length === 0) throw new Error("Gemini returned no scores");
  return rows;
}

export async function handleCompareApplicants(
  request: Request,
  env: Env,
  origin: string | null,
): Promise<Response> {
  if (!verifyApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  try {
    let body: Record<string, unknown>;
    try {
      const parsed = await request.json() as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return jsonResp({ error: "Invalid JSON body" }, 400, origin);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return jsonResp({ error: "Invalid JSON body" }, 400, origin);
    }

    const providedApplications = body.applications;
    if (Array.isArray(providedApplications) && providedApplications.length === 0) {
      return jsonResp({ scores: [] }, 200, origin);
    }

    const opportunityId = asText(body.opportunity_id) || asText(body.opportunityId) || "";
    if (opportunityId && !/^[A-Za-z0-9_-]+$/.test(opportunityId)) {
      return jsonResp({ error: "Invalid opportunity_id" }, 400, origin);
    }

    const opportunityValue = body.opportunity;
    const opportunityObject =
      opportunityValue && typeof opportunityValue === "object"
        ? (opportunityValue as Record<string, unknown>)
        : null;

    let title =
      asText(opportunityObject?.title) ||
      asText(opportunityObject?.name) ||
      (typeof opportunityValue === "string" ? asText(opportunityValue) : null) ||
      asText(body.opportunityTitle) ||
      "";
    let description =
      asText(opportunityObject?.description) || asText(body.opportunityDescription) || "";
    let requirements = asText(opportunityObject?.requirements) || asText(body.requirements);

    let applications = normalizeApplications(providedApplications);
    if (opportunityId) {
      const opportunity = await fetchOpportunity(env, opportunityId);
      if (!opportunity) return jsonResp({ error: "Opportunity not found" }, 404, origin);
      title = title || asText(opportunity.title) || "";
      description = description || asText(opportunity.description) || "";
      requirements = requirements || asText(opportunity.requirements);
      if (applications.length === 0) applications = await fetchApplications(env, opportunityId);
    }

    if (applications.length === 0) return jsonResp({ scores: [] }, 200, origin);
    if (!title && !description) {
      return jsonResp({ error: "Missing required fields: opportunity" }, 400, origin);
    }

    const scoredRows: ScoredRow[] = [];
    for (let i = 0; i < applications.length; i += BATCH_SIZE) {
      const batch = applications.slice(i, i + BATCH_SIZE);
      try {
        scoredRows.push(...await scoreBatch(env, title || "Opportunity", description || "Not specified", requirements, batch));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return jsonResp({ error: `Failed to score applications: ${message.substring(0, 200)}` }, 502, origin);
      }
    }

    const byId = new Map(scoredRows.map((row) => [row.id, row]));
    const scores: ApplicantScore[] = applications.map((app) => {
      const scored = byId.get(app.id);
      return {
        id: app.id,
        name: app.name,
        email: app.email,
        tender_email: app.tender_email,
        cover_letter: app.cover_letter,
        resume_url: app.resume_url,
        score: scored?.score ?? 0,
        reasoning: scored?.reasoning || "No analysis was returned for this application",
      };
    });

    scores.sort((a, b) => b.score - a.score);
    return jsonResp({ scores }, 200, origin);
  } catch (error) {
    console.error("AI compare error:", error);
    return jsonResp({ error: "Internal server error" }, 500, origin);
  }
}
