import { Env } from "../env";
import { jsonResp, geminiGenerate, cleanHtml } from "../gemini";

const MAX_PROMPT_CHARS = 50_000;
const MAX_SYSTEM_CHARS = 20_000;

export async function handleGenerate(request: Request, env: Env, origin: string | null): Promise<Response> {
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

    if (body.endpoint !== undefined && body.endpoint !== "generate") {
      return jsonResp({ error: "Invalid endpoint" }, 400, origin);
    }
    if (typeof body.prompt !== "string" || !body.prompt.trim()) {
      return jsonResp({ error: "Missing required field: prompt" }, 400, origin);
    }
    if (body.prompt.length > MAX_PROMPT_CHARS) {
      return jsonResp({ error: "Prompt is too long" }, 400, origin);
    }
    if (body.type !== undefined && typeof body.type !== "string") {
      return jsonResp({ error: "Invalid type" }, 400, origin);
    }
    if (body.model !== undefined && typeof body.model !== "string") {
      return jsonResp({ error: "Invalid model" }, 400, origin);
    }
    if (body.system !== undefined && typeof body.system !== "string") {
      return jsonResp({ error: "Invalid system" }, 400, origin);
    }
    if (body.temperature !== undefined && (typeof body.temperature !== "number" || !Number.isFinite(body.temperature) || body.temperature < 0 || body.temperature > 2)) {
      return jsonResp({ error: "Invalid temperature" }, 400, origin);
    }
    if (body.json !== undefined && typeof body.json !== "boolean") {
      return jsonResp({ error: "Invalid json flag" }, 400, origin);
    }

    const type = body.type?.trim() || "article";
    const system = body.system?.trim()
      ? body.system.trim().slice(0, MAX_SYSTEM_CHARS)
      : `You are Techinika Assistant. Help people learn about technology and solve problems.
Return clean HTML suitable for ${type}. Do not use h1 (start headings at h2). Provide at least 5 ideas or examples. Use simple beginner-friendly language. No markdown, no code fences.`;

    const text = await geminiGenerate(env, {
      model: body.model?.trim() || "gemini-2.5-flash",
      system,
      prompt: body.prompt,
      temperature: body.temperature ?? 0.7,
      json: body.json,
      timeoutMs: 12_000,
    });

    if (body.json) {
      const cleaned = cleanHtml(text);
      try {
        return jsonResp(JSON.parse(cleaned), 200, origin);
      } catch {
        return jsonResp({ error: "AI returned invalid JSON" }, 502, origin);
      }
    }

    const html = cleanHtml(text);
    return jsonResp({ html, text: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() }, 200, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("AI generate error:", message);
    const timedOut = message.includes("timed out") || (error instanceof Error && error.name === "TimeoutError");
    return jsonResp({ error: timedOut ? "Generation timed out" : "Failed to generate content" }, timedOut ? 504 : 500, origin);
  }
}
