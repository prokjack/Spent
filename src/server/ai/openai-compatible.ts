import "server-only";

export const DEFAULT_OPENAI_COMPATIBLE_URL = "http://localhost:8080/v1";

/**
 * Normalizes what the user typed into a base URL ending in the API root.
 * "http://localhost:8080" and "http://localhost:8080/v1/" both become
 * "http://localhost:8080/v1", which is where Strata, LM Studio, llama.cpp
 * and vLLM serve their OpenAI-style routes.
 */
export function normalizeOpenAICompatibleUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  try {
    const url = new URL(trimmed);
    if (url.pathname === "" || url.pathname === "/") {
      return `${trimmed}/v1`;
    }
  } catch {
    // Not a valid URL; let the fetch fail with a clear error instead.
  }
  return trimmed;
}

export async function listOpenAICompatibleModels(
  rawUrl: string
): Promise<{ ok: true; models: string[] } | { ok: false; error: string }> {
  const base = normalizeOpenAICompatibleUrl(rawUrl);
  try {
    const res = await fetch(`${base}/models`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return { ok: false, error: `Server answered ${res.status} at ${base}/models` };
    }
    const body = (await res.json()) as { data?: Array<{ id?: unknown }> };
    const models = (body.data ?? [])
      .map((m) => m.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    return { ok: true, models };
  } catch {
    return { ok: false, error: `Couldn't reach a local model server at ${base}` };
  }
}
