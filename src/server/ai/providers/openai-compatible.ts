import "server-only";

import type {
  AIProvider,
  CategoryForCategorization,
  CategoryMapping,
  PastCorrection,
  TransactionForCategorization,
} from "../types";
import { buildCategorizationPrompt, SYSTEM_PROMPT } from "../prompts";
import { parseCategorizationResponse } from "../parse";
import {
  authHeaders,
  normalizeOpenAICompatibleUrl,
} from "../openai-compatible";

/**
 * Talks to any local server that speaks the OpenAI chat completions API:
 * Strata, LM Studio, llama.cpp server, vLLM and similar.
 */
export class OpenAICompatibleProvider implements AIProvider {
  private baseUrl: string;

  constructor(
    baseUrl: string,
    private model: string,
    private apiKey: string | null = null
  ) {
    this.baseUrl = normalizeOpenAICompatibleUrl(baseUrl);
  }

  async categorize(
    transactions: TransactionForCategorization[],
    categories: CategoryForCategorization[],
    options?: { allowProposals?: boolean; pastCorrections?: PastCorrection[] }
  ): Promise<CategoryMapping[]> {
    const allowProposals = options?.allowProposals ?? false;
    const prompt = buildCategorizationPrompt(
      transactions,
      categories,
      allowProposals,
      options?.pastCorrections ?? []
    );

    // Streaming keeps the connection alive while a large local model works
    // through a 50-transaction batch; a non-streamed reply can take longer
    // than Node's default header timeout.
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(this.apiKey),
      },
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: prompt },
        ],
        temperature: 0,
        max_tokens: 8192,
        stream: true,
      }),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(
        `Local model server request failed: ${response.status} ${detail.slice(0, 200)}`
      );
    }

    const text = await readCompletion(response);
    return parseCategorizationResponse(
      text,
      categories.map((c) => c.name),
      allowProposals
    );
  }
}

interface ChatChunk {
  choices?: Array<{
    delta?: { content?: string | null };
    message?: { content?: string | null };
  }>;
}

/** Reads either an SSE stream or a plain JSON body (some servers ignore `stream`). */
async function readCompletion(response: Response): Promise<string> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    const body = (await response.json()) as ChatChunk;
    return body.choices?.[0]?.message?.content ?? "";
  }

  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === "[DONE]") return text;
      try {
        const chunk = JSON.parse(payload) as ChatChunk;
        text += chunk.choices?.[0]?.delta?.content ?? "";
      } catch {
        // Ignore keep-alives and partial lines.
      }
    }
  }
  return text;
}
