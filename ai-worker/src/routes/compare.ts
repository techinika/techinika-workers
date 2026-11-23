import { Env } from "../env";
import { supabaseGet } from "../supabase";
import { verifyAuth } from "../auth";
import { cleanHtml, geminiGenerate, jsonResp } from "../gemini";

interface ApplicationInput {
  id: string;
  name: string | null;
  email: string | null;
  tender_email: string | null;
  cover_letter: string | null;
  resume_url: string | null;
}

interface ApplicantScore {
  application_id: string;
  score: number;
  summary: string;
  strengths: string[];
  gaps: string[];
}

const PAGE_SIZE = 200;
const MAX_APPLICATIONS = 1000;
const CONCURRENCY_LIMIT = 5;

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asTextArray(value: unknown): string[] {
  const items = Array.isArray(value)
    ? value
    : typeof value === "string" && value.trim()
      ? [value]
      : [];
  return items
    .filter((item): item is string => typeof item === "string")
    .map(item => item.trim())
    .filter(Boolean)
    .slice(0, 5)
    .map(item => item.substring(0, 200));
}

function normalizeApplications(value: unknown): ApplicationInput[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    .map(item => ({
      id: asText(item.id) || asText(item.application_id) || "",
      name: asText(item.name),
      email: asText(item.email),
      tender_email: asText(item.tender_email),
      cover_letter: asText(item.cover_letter),
      resume_url: asText(item.resume_url),
    }))
    .filter(app => !!app.id);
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
    const page = normalizeApplications(rows);
    applications.push(...page);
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

function parseScore(text: string): Omit<ApplicantScore, "application_id"> {
  let parsed: Record<string, unknown> = {};
  try {
    const value = JSON.parse(cleanHtml(text)) as unknown;
    if (value && typeof value === "object") parsed = value as Record<string, unknown>;
  } catch {
    const scoreMatch = text.match(/"score"\s*:\s*(\d+)/);
    if (scoreMatch) parsed.score = Number(scoreMatch[1]);
    const summaryMatch = text.match(/"summary"\s*:\s*"([^"]+)"/) || text.match(/"reasoning"\s*:\s*"([^"]+)"/);
    if (summaryMatch) parsed.summary = summaryMatch[1];
  }

  const rawScore = Number(parsed.score ?? 50);
  const score = Number.isFinite(rawScore) ? Math.min(100, Math.max(0, Math.round(rawScore))) : 50;
  return {
    score,
    summary: (asText(parsed.summary) || asText(parsed.reasoning) || "Unable to analyze applicant").substring(0, 300),
    strengths: asTextArray(parsed.strengths),
    gaps: asTextArray(parsed.gaps),
  };
}

async function scoreApplicant(
  env: Env,
  title: string,
  description: string,
  requirements: string | null,
  app: ApplicationInput,
): Promise<ApplicantScore> {
  const prompt = `You are a hiring assistant. Score one applicant against the opportunity below using the same criteria for every applicant.

Opportunity: ${title}
Description: ${description.substring(0, 6000)}
Requirements: ${(requirements || "Not specified").substring(0, 3000)}

Applicant:
Name: ${app.name || "Unknown"}
Email: ${app.email || app.tender_email || "Not provided"}
Cover letter: ${(app.cover_letter || "Not provided").substring(0, 6000)}

Rules:
- score is an integer from 0 to 100 measuring overall fit with the opportunity.
- summary is one short paragraph of at most 300 characters.
- strengths is an array of 1-5 short strings describing relevant fit.
- gaps is an array of 1-5 short strings describing missing evidence or mismatches.

Return ONLY a JSON object, no markdown:
{"score": <integer 0-100>, "summary": "<brief explanation>", "strengths": ["..."], "gaps": ["..."]}`;

  try {
    const text = await geminiGenerate(env, {
      model: "gemini-2.5-flash",
      prompt,
      temperature: 0.2,
      json: true,
    });
    return { application_id: app.id, ...parseScore(text) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      application_id: app.id,
      score: 50,
      summary: `Analysis failed: ${message.substring(0, 180)}`,
      strengths: [],
      gaps: [],
    };
  }
}

export async function handleCompareApplicants(
  request: Request,
  env: Env,
  origin: string | null,
): Promise<Response> {
  if (!(await verifyAuth(request, env))) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;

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

    if (opportunityId) {
      const opportunity = await fetchOpportunity(env, opportunityId);
      if (!opportunity) {
        return jsonResp({ error: "Opportunity not found" }, 404, origin);
      }
      title = title || asText(opportunity.title) || "";
      description = description || asText(opportunity.description) || "";
      requirements = requirements || asText(opportunity.requirements);
    }

    if (!title && !description) {
      return jsonResp({ error: "Missing required fields: opportunity" }, 400, origin);
    }

    let applications = normalizeApplications(body.applications);
    if (opportunityId && applications.length === 0) {
      applications = await fetchApplications(env, opportunityId);
    }

    if (applications.length === 0) {
      return jsonResp({ error: "No applications to compare" }, 400, origin);
    }

    const scores: ApplicantScore[] = [];
    for (let i = 0; i < applications.length; i += CONCURRENCY_LIMIT) {
      const batch = applications.slice(i, i + CONCURRENCY_LIMIT);
      const results = await Promise.all(
        batch.map(app =>
          scoreApplicant(env, title || "Opportunity", description || "Not specified", requirements, app),
        ),
      );
      scores.push(...results);
    }

    scores.sort((a, b) => b.score - a.score);

    return jsonResp({ scores }, 200, origin);
  } catch (error) {
    console.error("AI compare error:", error);
    return jsonResp({ error: "Internal server error" }, 500, origin);
  }
}
