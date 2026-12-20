import { NextResponse } from "next/server";
import {
  DEFAULT_OPENAI_COMPATIBLE_URL,
  listOpenAICompatibleModels,
} from "@/server/ai/openai-compatible";
import { getGlobalSetting } from "@/server/db/queries/settings";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const url =
    searchParams.get("url") ??
    getGlobalSetting("ai_openai_url") ??
    DEFAULT_OPENAI_COMPATIBLE_URL;

  const result = await listOpenAICompatibleModels(url);
  if (!result.ok) {
    return NextResponse.json(
      { models: [], error: result.error },
      { status: 503 }
    );
  }
  return NextResponse.json({ models: result.models });
}
