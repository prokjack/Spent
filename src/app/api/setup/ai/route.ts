import { NextResponse } from "next/server";
import { setSetting } from "@/server/db/queries/settings";
import { encrypt } from "@/server/lib/encryption";
import type { AIProviderId } from "@/lib/types";
import {
  clearOpenAICompatibleKey,
  storeOpenAICompatibleKey,
} from "@/server/ai/openai-compatible";

export async function POST(request: Request) {
  const body = (await request.json()) as {
    provider: AIProviderId;
    apiKey?: string;
    ollamaUrl?: string;
    ollamaModel?: string;
    openaiUrl?: string;
    openaiModel?: string;
    /** Omitted keeps the stored key; an empty string clears it. */
    openaiApiKey?: string;
  };

  setSetting("ai_provider", body.provider);

  if (body.provider === "claude" && body.apiKey) {
    const { encrypted, iv, authTag } = encrypt(body.apiKey);
    setSetting("ai_api_key_encrypted", encrypted.toString("hex"));
    setSetting("ai_api_key_iv", iv.toString("hex"));
    setSetting("ai_api_key_auth_tag", authTag.toString("hex"));
  }

  if (body.provider === "ollama") {
    if (body.ollamaUrl) setSetting("ai_ollama_url", body.ollamaUrl);
    if (body.ollamaModel) setSetting("ai_ollama_model", body.ollamaModel);
  }

  if (body.provider === "openai") {
    if (body.openaiUrl) setSetting("ai_openai_url", body.openaiUrl.trim());
    if (body.openaiModel) setSetting("ai_openai_model", body.openaiModel.trim());
    if (body.openaiApiKey !== undefined) {
      const key = body.openaiApiKey.trim();
      if (key) storeOpenAICompatibleKey(key);
      else clearOpenAICompatibleKey();
    }
  }

  return NextResponse.json({ success: true });
}
