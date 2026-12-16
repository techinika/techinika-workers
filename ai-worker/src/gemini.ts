import { Env } from "./env";
import { corsHeaders } from "./cors";

export function jsonResp(data: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders(undefined, origin),
    },
  });
}

export interface GeminiRequest {
  model?: string;
  system?: string;
  prompt: string;
  temperature?: number;
  grounding?: boolean;
  json?: boolean;
  responseSchema?: Record<string, unknown>;
  timeoutMs?: number;
}

interface GeminiResponse {
  candidates?: {
    content?: {
      parts?: { text?: string }[];
    };
  }[];
  error?: { message?: string };
}

export async function geminiGenerate(env: Env, req: GeminiRequest): Promise<string> {
  const model = req.model || "gemini-2.5-flash";
  const body: Record<string, unknown> = {
    contents: [{ parts: [{ text: req.prompt }] }],
    generationConfig: {
      temperature: req.temperature ?? 0.7,
    },
  };

  if (req.system) {
    body.systemInstruction = { parts: [{ text: req.system }] };
  }
  if (req.grounding) {
    body.tools = [{ google_search: {} }];
  }
  if (req.json) {
    (body.generationConfig as Record<string, unknown>).responseMimeType =
      "application/json";
    if (req.responseSchema) {
      (body.generationConfig as Record<string, unknown>).responseSchema = req.responseSchema;
    }
  }

  const controller = new AbortController();
  const timeoutMs = Math.max(1000, Math.min(req.timeoutMs ?? 12_000, 15_000));
  const timer = setTimeout(() => controller.abort("timeout"), timeoutMs);
  let res: Response;
  try {
    res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      },
    );
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("Gemini request timed out");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const errText = (await res.text()).slice(0, 500);
    throw new Error(`Gemini API error: ${res.status} ${errText}`);
  }

  const data = await res.json() as GeminiResponse;
  if (data.error?.message) {
    throw new Error(`Gemini API error: ${data.error.message}`);
  }

  return data.candidates?.[0]?.content?.parts?.[0]?.text || "";
}

export function cleanHtml(text: string): string {
  return text
    .replace(/^```(?:html|json)\s*/i, "")
    .replace(/^```\s*/, "")
    .replace(/```$/, "")
    .trim();
}
