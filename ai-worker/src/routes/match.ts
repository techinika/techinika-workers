import { Env } from "../env";
import { verifyApiKey } from "../auth";
import { jsonResp, geminiGenerate } from "../gemini";

interface WorkerArticle {
  id?: string;
  title?: string;
  summary?: string;
  content?: string;
}

interface WorkerCompany {
  id: string;
  name: string;
  description?: string | null;
  industry?: string | null;
  tags?: string | null;
}

export async function handleMatchCompanies(
  request: Request,
  env: Env,
  origin: string | null
): Promise<Response> {
  if (!verifyApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  try {
    const body = (await request.json()) as {
      article?: WorkerArticle;
      companies?: WorkerCompany[];
    };

    if (!body.article?.title || !Array.isArray(body.companies) || body.companies.length === 0) {
      return jsonResp({ error: "Missing required fields: article.title, companies[]" }, 400, origin);
    }

    const validIds = new Set(body.companies.map((c) => c.id));

    const companyLines = body.companies
      .map(
        (c) =>
          `- id: ${c.id} | name: ${c.name} | industry: ${c.industry || "n/a"} | tags: ${
            c.tags || "n/a"
          } | description: ${(c.description || "").substring(0, 300)}`
      )
      .join("\n");

    const prompt = `You are an editor at Techinika, a technology media platform.
Analyze the article below and determine which companies from the provided list it is substantially about or clearly relevant to.

Article Title: ${body.article.title}
${body.article.summary ? `Article Summary: ${body.article.summary}\n` : ""}Article Content:
${(body.article.content || "").substring(0, 6000)}

Companies list:
${companyLines}

Rules:
- Only include companies the article genuinely discusses or is directly relevant to (e.g. the company is a subject, participant, competitor comparison, or central example).
- Do NOT include companies that are only tangentially related to the topic.
- confidence is an integer 0-100 measuring how strongly the article relates to the company. Only include matches with confidence >= 40.
- reason is a one-sentence justification of at most 140 characters.

Return ONLY a JSON object, no markdown, in this exact shape:
{"matches": [{"company_id": "<id from list>", "confidence": <int>, "reason": "<reason>"}]}`;

    const text = await geminiGenerate(env, {
      model: "gemini-2.5-flash",
      prompt,
      temperature: 0.2,
      json: true,
    });

    const parsed = JSON.parse(text) as {
      matches?: { company_id?: unknown; confidence?: unknown; reason?: unknown }[];
    };

    const seen = new Set<string>();
    const matches = (parsed.matches || [])
      .map((m) => ({
        company_id: typeof m.company_id === "string" ? m.company_id : "",
        confidence: Math.max(0, Math.min(100, Math.round(Number(m.confidence) || 0))),
        reason: typeof m.reason === "string" ? m.reason.substring(0, 200) : "",
      }))
      .filter(
        (m) =>
          validIds.has(m.company_id) &&
          m.confidence >= 40 &&
          !seen.has(m.company_id) &&
          seen.add(m.company_id)
      );

    return jsonResp({ matches }, 200, origin);
  } catch (error) {
    console.error("AI match error:", error);
    return jsonResp({ error: "Failed to match companies" }, 500, origin);
  }
}

export async function handleMatchBatch(
  request: Request,
  env: Env,
  origin: string | null
): Promise<Response> {
  if (!verifyApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  try {
    const body = (await request.json()) as {
      articles?: WorkerArticle[];
      companies?: WorkerCompany[];
    };

    if (
      !Array.isArray(body.articles) ||
      body.articles.length === 0 ||
      !Array.isArray(body.companies) ||
      body.companies.length === 0
    ) {
      return jsonResp({ error: "Missing required fields: articles[], companies[]" }, 400, origin);
    }

    const validArticleIds = new Set(body.articles.map((a) => a.id));
    const validCompanyIds = new Set(body.companies.map((c) => c.id));

    const articleLines = body.articles
      .map(
        (a) =>
          `- id: ${a.id} | title: ${a.title} | summary: ${(a.summary || "").substring(0, 300)}`
      )
      .join("\n");

    const companyLines = body.companies
      .map(
        (c) =>
          `- id: ${c.id} | name: ${c.name} | industry: ${c.industry || "n/a"} | tags: ${
            c.tags || "n/a"
          } | description: ${(c.description || "").substring(0, 250)}`
      )
      .join("\n");

    const prompt = `You are an editor at Techinika, a technology media platform.
Below is a list of articles and a list of companies. Identify every article-company pair where the
article substantially discusses or is directly relevant to the company (subject, participant,
competitor comparison, or central example). Do NOT include tangentially related pairs.

Articles:
${articleLines}

Companies:
${companyLines}

Rules:
- confidence is an integer 0-100 measuring how strongly the article relates to the company.
  Only include pairs with confidence >= 40.
- reason is a one-sentence justification of at most 140 characters.
- At most one entry per unique article-company pair.

Return ONLY a JSON object, no markdown, in this exact shape:
{"matches": [{"article_id": "<id>", "company_id": "<id>", "confidence": <int>, "reason": "<reason>"}]}`;

    const text = await geminiGenerate(env, {
      model: "gemini-2.5-flash",
      prompt,
      temperature: 0.2,
      json: true,
    });

    const parsed = JSON.parse(text) as {
      matches?: {
        article_id?: unknown;
        company_id?: unknown;
        confidence?: unknown;
        reason?: unknown;
      }[];
    };

    const seen = new Set<string>();
    const matches = (parsed.matches || [])
      .map((m) => ({
        article_id: typeof m.article_id === "string" ? m.article_id : "",
        company_id: typeof m.company_id === "string" ? m.company_id : "",
        confidence: Math.max(0, Math.min(100, Math.round(Number(m.confidence) || 0))),
        reason: typeof m.reason === "string" ? m.reason.substring(0, 200) : "",
      }))
      .filter((m) => {
        const key = `${m.article_id}:${m.company_id}`;
        return (
          validArticleIds.has(m.article_id) &&
          validCompanyIds.has(m.company_id) &&
          m.confidence >= 40 &&
          !seen.has(key) &&
          seen.add(key)
        );
      });

    return jsonResp({ matches }, 200, origin);
  } catch (error) {
    console.error("AI match batch error:", error);
    return jsonResp({ error: "Failed to batch match companies" }, 500, origin);
  }
}
