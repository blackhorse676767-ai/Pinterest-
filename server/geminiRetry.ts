import type { GenerateContentParameters, GenerateContentResponse, GoogleGenAI } from '@google/genai';

function isTransientGeminiError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('api key not valid')
  ) {
    return false;
  }
  return (
    raw.includes('503') ||
    raw.includes('502') ||
    raw.includes('500') ||
    raw.includes('429') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('resource_exhausted') ||
    lower.includes('timeout') ||
    lower.includes('econnreset') ||
    lower.includes('fetch failed')
  );
}

export function formatReadableAiError(err: unknown, fallback = 'AI request failed. Please try again.'): string {
  const raw = err instanceof Error ? err.message : String(err);
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: { message?: string; status?: string }; message?: string };
      const msg = parsed?.error?.message || parsed?.message;
      if (msg) return msg;
    } catch {
      // ignore JSON parse failure
    }
  }
  return trimmed || fallback;
}

export async function generateGeminiWithFallback(
  ai: GoogleGenAI,
  params: Omit<GenerateContentParameters, 'model'>,
  models: string[] = ['gemini-4-hydrogen', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite']
): Promise<GenerateContentResponse> {
  const delays = [1200, 1500, 2200];
  let lastErr: unknown = null;

  for (let i = 0; i < models.length; i++) {
    try {
      return await ai.models.generateContent({
        ...params,
        model: models[i],
      });
    } catch (err) {
      lastErr = err;
      if (!isTransientGeminiError(err) || i === models.length - 1) {
        break;
      }
      const waitMs = delays[Math.min(i, delays.length - 1)];
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }

  throw new Error(formatReadableAiError(lastErr));
}
