import { NextResponse } from "next/server";
import {
  DEFAULT_OPENAI_COMPATIBLE_URL,
  getStoredOpenAICompatibleKey,
  listOpenAICompatibleModels,
} from "@/server/ai/openai-compatible";
import { getGlobalSetting } from "@/server/db/queries/settings";

/**
 * POST so a key typed in the form (not saved yet) travels in the body rather
 * than the URL. Without one, the stored key is used.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    url?: string;
    apiKey?: string;
  };
  const url =
    body.url?.trim() ||
    getGlobalSetting("ai_openai_url") ||
    DEFAULT_OPENAI_COMPATIBLE_URL;
  const apiKey = body.apiKey?.trim() || getStoredOpenAICompatibleKey();

  const result = await listOpenAICompatibleModels(url, apiKey);
  if (!result.ok) {
    return NextResponse.json(
      { models: [], error: result.error, needsKey: result.needsKey ?? false },
      { status: 503 }
    );
  }
  return NextResponse.json({ models: result.models });
}
