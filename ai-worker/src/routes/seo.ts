import { Env } from "../env";
import { verifyApiKey } from "../auth";
import { jsonResp, geminiGenerate } from "../gemini";

export async function handleSEO(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!verifyApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  try {
    const body = await request.json() as {
      title?: string;
      content?: string;
      model?: string;
    };

    if (!body.title || !body.content) {
      return jsonResp({ error: "Missing required fields: title, content" }, 400, origin);
    }

    const prompt = `You are an SEO expert for Techinika, a technology media platform.
Analyze the following article and generate SEO metadata.

Article Title: ${body.title}
Article Content: ${body.content.substring(0, 8000)}

Generate:
1. "tags": 5-8 relevant SEO keywords separated by commas.
2. "description": a meta description of at most 160 characters that entices clicks.

Return ONLY a JSON object with these two keys. No title, no intro, no markdown:
{"tags": "keyword1, keyword2, keyword3", "description": "meta description"}`;

    const text = await geminiGenerate(env, {
      model: body.model || "gemini-2.5-flash",
      prompt,
      temperature: 0.4,
      json: true,
    });

    const parsed = JSON.parse(text) as { tags?: unknown; description?: unknown };

    const tags = typeof parsed.tags === "string"
      ? parsed.tags
      : Array.isArray(parsed.tags)
        ? parsed.tags.map(String).join(", ")
        : "";

    const description = typeof parsed.description === "string"
      ? parsed.description.trim().substring(0, 160)
      : "";

    if (!tags || !description) {
      return jsonResp({ error: "Failed to parse SEO metadata" }, 500, origin);
    }

    return jsonResp({ tags, description }, 200, origin);
  } catch (error) {
    console.error("AI SEO error:", error);
    return jsonResp({ error: "Failed to generate SEO metadata" }, 500, origin);
  }
}
