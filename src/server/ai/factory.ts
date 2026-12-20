import "server-only";

import type { AIProvider } from "./types";
import { ClaudeProvider } from "./providers/claude";
import { OllamaProvider } from "./providers/ollama";
import { OpenAICompatibleProvider } from "./providers/openai-compatible";
import {
  DEFAULT_OPENAI_COMPATIBLE_URL,
  getStoredOpenAICompatibleKey,
} from "./openai-compatible";
import { getSetting } from "../db/queries/settings";
import { decrypt } from "../lib/encryption";

export function createAIProvider(): AIProvider | null {
  const provider = getSetting("ai_provider");

  if (provider === "claude") {
    const encryptedKey = getSetting("ai_api_key_encrypted");
    const iv = getSetting("ai_api_key_iv");
    const authTag = getSetting("ai_api_key_auth_tag");

    if (!encryptedKey || !iv || !authTag) return null;

    const apiKey = decrypt({
      encrypted: Buffer.from(encryptedKey, "hex"),
      iv: Buffer.from(iv, "hex"),
      authTag: Buffer.from(authTag, "hex"),
    });

    return new ClaudeProvider(apiKey);
  }

  if (provider === "ollama") {
    const url = getSetting("ai_ollama_url") ?? "http://localhost:11434";
    const model = getSetting("ai_ollama_model") ?? "llama3.1";
    return new OllamaProvider(url, model);
  }

  if (provider === "openai") {
    const url = getSetting("ai_openai_url") ?? DEFAULT_OPENAI_COMPATIBLE_URL;
    const model = getSetting("ai_openai_model");
    if (!model) return null;
    return new OpenAICompatibleProvider(
      url,
      model,
      getStoredOpenAICompatibleKey()
    );
  }

  return null;
}
