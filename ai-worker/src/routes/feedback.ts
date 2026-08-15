import { Env } from "../env";
import { verifyApiKey } from "../auth";
import { jsonResp, geminiGenerate } from "../gemini";

const EDITORIAL_GUIDELINES = `
Techinika Editorial Guidelines v1.0

1. Writing Style: 
- Each paragraph ≤ 5 lines
- Use clear language, no jargon

2. Accuracy:
- Use original sources (official websites)
- Verify dates, names, URLs
- Include sources at bottom (if needed)

3. Originality:
- Do not copy other articles
- Add unique context/explanation

4. Structure:
- Use headers: Introduction, What Happened, Why It Matters, Key Details, Sources

5. Dates:
- Use exact dates: "April 8, 2026"
- No "yesterday"/"today"

6. Tech Relevance:
- Only tech-focused content
`;

export async function handleFeedback(request: Request, env: Env, origin: string | null): Promise<Response> {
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

    const prompt = `You are an expert article reviewer for Techinika, a technology media platform. 
Analyze the following article and provide exactly 5 constructive feedback points using the Techinika Editorial Guidelines.

${EDITORIAL_GUIDELINES}

Article Title: ${body.title}
Article Content: ${body.content.substring(0, 8000)}

Output ONLY the 5 feedback points as a numbered list (1. to 5.).
Do NOT include any title, introductory sentence, or closing statement — only the 5 numbered points, nothing else.
Each point must start with its number (e.g. "1. ").
Each feedback should be 1-2 sentences, specific, actionable, and reference the guidelines above.
Focus on: content quality, structure, accuracy, headers, sources, dates, readability, technology relevance.`;

    const text = await geminiGenerate(env, {
      model: body.model || "gemini-2.5-flash",
      prompt,
      temperature: 0.4,
    });

    const feedbackPoints = extractFeedbackPoints(text);

    return jsonResp({ feedback: feedbackPoints }, 200, origin);
  } catch (error) {
    console.error("AI feedback error:", error);
    return jsonResp({ error: "Failed to generate feedback" }, 500, origin);
  }
}

function extractFeedbackPoints(text: string): string[] {
  const points: string[] = [];

  const pushPoint = (raw: string) => {
    const content = raw
      .replace(/^\s*\d+[.)]\s*/, "")
      .replace(/^\s*[-•]\s*/, "")
      .replace(/^[A-Za-z][):]\s*/, "")
      .replace(/\*\*/g, "")
      .trim();
    if (content.length >= 10 && content.length < 500) {
      points.push(content);
    }
  };

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const segments = trimmed.match(/\d+[.)][\s\S]*?(?=\d+[.)]|$)/g);
    if (segments && segments.length > 0) {
      for (const segment of segments) pushPoint(segment);
    } else if (/^\d+[.)]\s/.test(trimmed) || /^[-•]\s/.test(trimmed)) {
      pushPoint(trimmed);
    }
  }

  return points.slice(0, 5);
}
