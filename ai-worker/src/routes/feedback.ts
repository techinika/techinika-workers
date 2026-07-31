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

Provide exactly 5 feedback points as a numbered list (1. to 5.). 
Each feedback should be 1-2 sentences, specific, actionable, and reference the guidelines above.
Focus on: content quality, structure, accuracy, headers, sources, dates, readability, technology relevance.`;

    const text = await geminiGenerate(env, {
      model: body.model || "gemini-2.5-flash",
      prompt,
      temperature: 0.4,
    });

    const feedbackLines = text.split("\n").filter((line: string) => line.trim());
    const feedbackPoints = feedbackLines
      .filter((line: string) => {
        const trimmed = line.trim();
        return trimmed.match(/^\d+[.)]/) || trimmed.startsWith("-") || trimmed.length > 30;
      })
      .slice(0, 5)
      .map((line: string) => {
        let content = line.replace(/^[-.\d.]+\s*/, "").trim();
        content = content.replace(/^[A-Z]:\s*/, "").trim();
        return content;
      })
      .filter((c: string) => c.length > 10 && c.length < 500);

    return jsonResp({ feedback: feedbackPoints }, 200, origin);
  } catch (error) {
    console.error("AI feedback error:", error);
    return jsonResp({ error: "Failed to generate feedback" }, 500, origin);
  }
}
