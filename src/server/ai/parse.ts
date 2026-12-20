import "server-only";

import type { CategoryMapping } from "./types";

function parseConfidence(raw: unknown): number | undefined {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return undefined;
  const clamped = Math.round(n);
  if (clamped < 1 || clamped > 7) return undefined;
  return clamped;
}

/**
 * Pulls the JSON array of categorizations out of a model reply. Reasoning
 * models (Qwen and friends) may prefix the answer with a <think> block that
 * can itself contain brackets, so that block is dropped first.
 */
export function parseCategorizationResponse(
  text: string,
  validCategories: string[],
  allowProposals: boolean
): CategoryMapping[] {
  const answer = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const jsonMatch = answer.match(/\[[\s\S]*\]/);
  if (!jsonMatch) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const validSet = new Set(validCategories.map((c) => c.toLowerCase()));
  const results: CategoryMapping[] = [];
  for (const item of parsed) {
    if (
      typeof item !== "object" ||
      item === null ||
      typeof (item as Record<string, unknown>).index !== "number" ||
      typeof (item as Record<string, unknown>).categoryName !== "string"
    ) {
      continue;
    }
    const typed = item as {
      index: number;
      categoryName: string;
      confidence?: unknown;
    };
    const name = typed.categoryName.trim();
    const isExisting = validSet.has(name.toLowerCase());
    if (!isExisting && !allowProposals) continue;
    results.push({
      index: typed.index,
      categoryName: name,
      isNew: !isExisting,
      confidence: parseConfidence(typed.confidence),
    });
  }
  return results;
}
