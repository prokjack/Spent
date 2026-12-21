import "server-only";

import {
  deleteGlobalSetting,
  getGlobalSetting,
  setGlobalSetting,
} from "../db/queries/settings";
import { decrypt, encrypt } from "../lib/encryption";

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

const KEY_SETTINGS = {
  encrypted: "ai_openai_key_encrypted",
  iv: "ai_openai_key_iv",
  authTag: "ai_openai_key_auth_tag",
} as const;

/** Optional API key some local servers (Strata, vLLM --api-key) require. */
export function getStoredOpenAICompatibleKey(): string | null {
  const encrypted = getGlobalSetting(KEY_SETTINGS.encrypted);
  const iv = getGlobalSetting(KEY_SETTINGS.iv);
  const authTag = getGlobalSetting(KEY_SETTINGS.authTag);
  if (!encrypted || !iv || !authTag) return null;
  return decrypt({
    encrypted: Buffer.from(encrypted, "hex"),
    iv: Buffer.from(iv, "hex"),
    authTag: Buffer.from(authTag, "hex"),
  });
}

export function storeOpenAICompatibleKey(key: string): void {
  const { encrypted, iv, authTag } = encrypt(key);
  setGlobalSetting(KEY_SETTINGS.encrypted, encrypted.toString("hex"));
  setGlobalSetting(KEY_SETTINGS.iv, iv.toString("hex"));
  setGlobalSetting(KEY_SETTINGS.authTag, authTag.toString("hex"));
}

export function clearOpenAICompatibleKey(): void {
  for (const key of Object.values(KEY_SETTINGS)) deleteGlobalSetting(key);
}

export function authHeaders(apiKey: string | null | undefined): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

export async function listOpenAICompatibleModels(
  rawUrl: string,
  apiKey: string | null = getStoredOpenAICompatibleKey()
): Promise<
  | { ok: true; models: string[] }
  | { ok: false; error: string; needsKey?: boolean }
> {
  const base = normalizeOpenAICompatibleUrl(rawUrl);
  try {
    const res = await fetch(`${base}/models`, {
      headers: authHeaders(apiKey),
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        error: `The server at ${base} needs an API key. Add it in Settings → AI provider`,
        needsKey: true,
      };
    }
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
