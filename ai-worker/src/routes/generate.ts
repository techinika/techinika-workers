import { Env } from "../env";
import { verifyApiKey } from "../auth";
import { jsonResp, geminiGenerate, cleanHtml } from "../gemini";

export async function handleGenerate(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!verifyApiKey(request, env)) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  try {
    const body = await request.json() as {
      endpoint?: string;
      prompt?: string;
      type?: string;
      model?: string;
      system?: string;
      temperature?: number;
      json?: boolean;
    };

    if (!body.prompt) {
      return jsonResp({ error: "Missing required field: prompt" }, 400, origin);
    }

    const type = body.type || "article";
    const system = body.system || `Your name is now Techinika Assistant and you help people learn about technology and how they can use it to solve problems. You will respond in HTML format suitable for ${type} for every response you provide, but do not use h1, if you need to use heading, start from h2. Provide at least 5 ideas or examples. And make sure when you explain, you assume you are talking to a beginner, use a simple language.`;

    const text = await geminiGenerate(env, {
      model: body.model || "gemini-2.5-flash",
      system,
      prompt: body.prompt,
      temperature: body.temperature ?? 0.7,
      json: body.json,
    });

    if (body.json) {
      const cleaned = cleanHtml(text);
      try {
        return jsonResp(JSON.parse(cleaned), 200, origin);
      } catch (error) {
        console.error("AI JSON parse error:", error);
        return jsonResp({ error: "AI returned invalid JSON", raw: cleaned }, 500, origin);
      }
    }

    return jsonResp({ html: cleanHtml(text) }, 200, origin);
  } catch (error) {
    console.error("AI generate error:", error);
    return jsonResp({ error: "Failed to generate content" }, 500, origin);
  }
}
