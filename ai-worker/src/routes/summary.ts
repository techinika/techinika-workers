import { Env } from "../env";
import { jsonResp, geminiGenerate, cleanHtml } from "../gemini";

const MAX_CONTENT_CHARS = 100_000;
const MODEL_INPUT_CHARS = 18_000;

function stripNoise(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<(nav|footer|header|aside|form|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h1|h2|h3|h4|h5|h6|section|article|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function truncateForModel(text: string): string {
  if (text.length <= MODEL_INPUT_CHARS) return text;
  const head = text.slice(0, Math.floor(MODEL_INPUT_CHARS * 0.75));
  const tail = text.slice(-Math.floor(MODEL_INPUT_CHARS * 0.25));
  return `${head}\n\n[Content truncated for length]\n\n${tail}`;
}

function ensureSemanticHtml(text: string): string {
  const cleaned = cleanHtml(text).replace(/<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/gi, "").trim();
  if (/<(p|ul|ol|li)\b/i.test(cleaned)) return cleaned;
  const lines = cleaned
    .split(/\n+/)
    .map((l) => l.replace(/^[-*•\d.)\s]+/, "").trim())
    .filter(Boolean)
    .slice(0, 5);
  if (lines.length > 1) return `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`;
  return `<p>${escapeHtml(cleaned || "No summary available.")}</p>`;
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

export async function handleSummary(request: Request, env: Env, origin: string | null): Promise<Response> {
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

    const plain = stripNoise(body.content);
    if (!plain) return jsonResp({ error: "Content is empty after cleaning" }, 400, origin);
    const prompt = truncateForModel(plain);
    const dateLine = body.date?.trim() ? `Publication date (context): ${body.date.trim()}\n\n` : "";

    const system = `You are Techinika Assistant. Summarize the provided article.
- Detect the article's language (e.g., English, Kinyarwanda, French) and write the summary in that same language.
- Return at most 5 key points.
- Output clean, semantic HTML only using <p>, <ul>, <li>.
- No headings, no markdown, no code fences, no introduction, no conclusion, no footer.`;

    const text = await geminiGenerate(env, {
      model: body.model?.trim() || "gemini-2.5-flash",
      system,
      prompt: `${dateLine}${prompt}`,
      temperature: 0.2,
      grounding: false,
      timeoutMs: 12_000,
    });

    return jsonResp({ html: ensureSemanticHtml(text) }, 200, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("AI summary error:", message);
    const timedOut = message.includes("timed out") || (error instanceof Error && error.name === "TimeoutError");
    return jsonResp({ error: timedOut ? "Summary generation timed out" : "Failed to generate summary" }, timedOut ? 504 : 500, origin);
  }
}
