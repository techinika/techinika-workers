import { Env } from "../env";
import { verifyApiKey } from "../auth";
import { jsonResp, geminiGenerate, cleanHtml } from "../gemini";

export async function handleRefine(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!verifyApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  try {
    const body = await request.json() as {
      subject?: string;
      body?: string;
    };

    if (!body.subject && !body.body) {
      return jsonResp({ error: "Provide subject and/or body to refine" }, 400, origin);
    }

    const system = `You are an expert email copywriter for Techinika, a technology education company. Your job is to refine email campaign content to be more engaging, professional, and effective.

Rules:
- Keep the core message and intent intact
- Improve clarity, tone, and persuasiveness
- Use a warm, professional tone
- For subject lines: make them compelling but not spammy, keep under 60 characters
- For body: improve flow, fix grammar, enhance readability, use HTML formatting (h2, h3, p, ul, li, strong, em, a) where appropriate
- Do NOT include <html>, <head>, or <body> wrapper tags — only inner HTML content
- Do NOT include h1 tags — start from h2
- Preserve any existing template variables like {{unsubscribe_url}}, {{site_url}}, etc.
- Return ONLY valid JSON with the refined content`;

    const prompt = `Refine the following email campaign content. Return a JSON object with "subject" and "body" keys.

${body.subject ? `Subject: ${body.subject}` : ""}
${body.body ? `Body: ${body.body}` : ""}`;

    const text = await geminiGenerate(env, {
      model: "gemini-2.5-flash",
      system,
      prompt,
      temperature: 0.7,
      json: true,
    });

    let parsed: { subject?: string; body?: string };
    try {
      const cleaned = cleanJsonResponse(text);
      parsed = JSON.parse(cleaned);
    } catch {
      return jsonResp({ error: "Failed to parse AI response" }, 500, origin);
    }

    return jsonResp({
      subject: parsed.subject || body.subject,
      body: parsed.body ? cleanHtml(parsed.body) : body.body,
    }, 200, origin);
  } catch (error) {
    console.error("AI refine error:", error);
    return jsonResp({ error: "Failed to refine content" }, 500, origin);
  }
}

function cleanJsonResponse(text: string): string {
  return text
    .replace(/^```json\s*/, "")
    .replace(/^```\s*/, "")
    .replace(/```$/, "")
    .trim();
}
