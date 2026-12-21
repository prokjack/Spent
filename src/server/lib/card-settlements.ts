import "server-only";

import { getDb } from "../db/index";
import { getWorkspaceSetting } from "../db/queries/settings";
import { BANK_PROVIDERS } from "@/lib/types";
import {
  buildCardStatements,
  looksLikeCardBill,
  matchCardSettlements,
  statementKey,
  type BankDebitRow,
  type CardChargeRow,
} from "@/lib/card-settlements";

export const HIDE_CARD_SETTLEMENTS_KEY = "hide_card_settlements";

export function isHideCardSettlementsEnabled(workspaceId: number): boolean {
  return getWorkspaceSetting(workspaceId, HIDE_CARD_SETTLEMENTS_KEY) !== "false";
}

export interface ReconcileResult {
  matched: number;
  suspected: number;
}

function providersOfKind(kind: "bank" | "card"): string[] {
  return BANK_PROVIDERS.filter((p) => p.kind === kind).map((p) => p.id);
}

function placeholders(values: unknown[]): string {
  return values.map(() => "?").join(", ");
}

/**
 * Links bank debits that pay a credit card bill to the card statement they
 * pay, and hides them from totals. Runs over the whole workspace, so it also
 * fixes history synced before this existed. Rows already matched are left
 * alone, which keeps a user's "Include in totals" choice.
 */
export function reconcileCardSettlements(workspaceId: number): ReconcileResult {
  if (!isHideCardSettlementsEnabled(workspaceId)) {
    return { matched: 0, suspected: 0 };
  }

  const db = getDb();
  const cardProviders = providersOfKind("card");
  const bankProviders = providersOfKind("bank");

  const cardRows = db
    .prepare(
      `SELECT provider, account_number AS accountNumber,
              processed_date AS processedDate, charged_amount AS chargedAmount
       FROM transactions
       WHERE workspace_id = ? AND status = 'completed'
         AND provider IN (${placeholders(cardProviders)})`
    )
    .all(workspaceId, ...cardProviders) as CardChargeRow[];

  const alreadyMatched = db
    .prepare(
      `SELECT settlement_card_provider AS provider,
              settlement_card_account AS accountNumber,
              settlement_statement_date AS statementDate
       FROM transactions
       WHERE workspace_id = ? AND settlement_status = 'matched'`
    )
    .all(workspaceId) as Array<{
    provider: string;
    accountNumber: string;
    statementDate: string;
  }>;
  const usedKeys = new Set(
    alreadyMatched.map((r) =>
      statementKey(r.provider, r.accountNumber, r.statementDate)
    )
  );

  const debits = db
    .prepare(
      `SELECT id, date, description, charged_amount AS chargedAmount
       FROM transactions
       WHERE workspace_id = ? AND status = 'completed' AND charged_amount < 0
         AND provider IN (${placeholders(bankProviders)})
         AND (settlement_status IS NULL OR settlement_status = 'suspected')`
    )
    .all(workspaceId, ...bankProviders) as BankDebitRow[];

  const matches = matchCardSettlements(
    debits,
    buildCardStatements(cardRows),
    usedKeys
  );
  const matchedIds = new Set(matches.map((m) => m.bankTransactionId));
  const suspects = debits.filter(
    (d) => !matchedIds.has(d.id) && looksLikeCardBill(d.description)
  );

  const markMatched = db.prepare(
    `UPDATE transactions
     SET settlement_status = 'matched',
         settlement_card_provider = ?,
         settlement_card_account = ?,
         settlement_statement_date = ?,
         settlement_charge_count = ?,
         is_excluded = 1,
         needs_review = 0,
         updated_at = datetime('now')
     WHERE workspace_id = ? AND id = ?`
  );
  const markSuspected = db.prepare(
    `UPDATE transactions
     SET settlement_status = 'suspected', updated_at = datetime('now')
     WHERE workspace_id = ? AND id = ? AND settlement_status IS NULL`
  );

  db.transaction(() => {
    for (const m of matches) {
      markMatched.run(
        m.statement.provider,
        m.statement.accountNumber,
        m.statement.statementDate,
        m.statement.chargeCount,
        workspaceId,
        m.bankTransactionId
      );
    }
    for (const s of suspects) markSuspected.run(workspaceId, s.id);
  })();

  return { matched: matches.length, suspected: suspects.length };
}

/**
 * Undoes automatic matching when the setting is turned off: shows matched
 * lines again and forgets every settlement link.
 */
export function clearCardSettlements(workspaceId: number): number {
  const db = getDb();
  return db.transaction(() => {
    const shown = db
      .prepare(
        `UPDATE transactions
         SET is_excluded = 0, updated_at = datetime('now')
         WHERE workspace_id = ? AND settlement_status = 'matched'
           AND is_excluded = 1`
      )
      .run(workspaceId).changes;
    db.prepare(
      `UPDATE transactions
       SET settlement_status = NULL,
           settlement_card_provider = NULL,
           settlement_card_account = NULL,
           settlement_statement_date = NULL,
           settlement_charge_count = NULL
       WHERE workspace_id = ? AND settlement_status IS NOT NULL`
    ).run(workspaceId);
    return shown;
  })();
}

export interface CardSettlementCounts {
  hidden: number;
  suspected: number;
}

export function countCardSettlements(workspaceId: number): CardSettlementCounts {
  const row = getDb()
    .prepare(
      `SELECT
         COALESCE(SUM(settlement_status = 'matched' AND is_excluded = 1), 0) AS hidden,
         COALESCE(SUM(settlement_status = 'suspected' AND is_excluded = 0), 0) AS suspected
       FROM transactions
       WHERE workspace_id = ? AND settlement_status IS NOT NULL`
    )
    .get(workspaceId) as CardSettlementCounts;
  return row;
}
