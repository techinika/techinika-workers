import { Env } from "../env";
import { verifyApiKey } from "../auth";
import { jsonResp, geminiGenerate, cleanHtml } from "../gemini";

const MAX_CONTENT_CHARS = 100_000;

export async function handleSummary(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!verifyApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  try {
    const body = await request.json() as {
      endpoint?: string;
      content?: string;
      date?: string;
      model?: string;
    };

    if (body.endpoint !== undefined && body.endpoint !== "summary") {
      return jsonResp({ error: "Invalid endpoint" }, 400, origin);
    }
    if (typeof body.content !== "string" || !body.content.trim()) {
      return jsonResp({ error: "Missing required field: content" }, 400, origin);
    }
    if (body.content.length > MAX_CONTENT_CHARS) {
      return jsonResp({ error: "Content is too long" }, 400, origin);
    }
    if (body.date !== undefined && typeof body.date !== "string") {
      return jsonResp({ error: "Invalid date" }, 400, origin);
    }
    if (body.model !== undefined && typeof body.model !== "string") {
      return jsonResp({ error: "Invalid model" }, 400, origin);
    }

    const system = `Your name is now Techinika Assistant and you will help me summarize articles. I will be providing full articles, and you help me return 5 key points or less from the article to summarize it so that everyone understand what the article is talking about. Only return summarized article, and nothing else. no introduction, no footer or conclusion, just key points. Your responses will be HTML formatted and these points will be an unordered list.`;

    const text = await geminiGenerate(env, {
      model: body.model?.trim() || "gemini-2.5-flash",
      system,
      prompt: body.content,
      temperature: 0.3,
      grounding: true,
    });

    return jsonResp({ html: cleanHtml(text) }, 200, origin);
  } catch (error) {
    console.error("AI summary error:", error);
    return jsonResp({ error: "Failed to generate content" }, 500, origin);
  }
}
