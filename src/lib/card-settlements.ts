// Pure matching logic for credit card bill lines on bank accounts.
//
// In Israel a card company bills once a month on a fixed day. The bank then
// pays the whole bill as one debit ("חיוב מ-ישראכרט-דיירקט"), usually one to
// three days later. The card account already lists every purchase with its
// billing date (processed_date), so the bank debit equals the sum of that
// card's completed charges for that billing date. Matching on that sum lets
// us hide the bank line only when the card's own rows are really in Spent.
//
// Kept free of database and server imports so it can be unit tested.

export interface CardChargeRow {
  provider: string;
  accountNumber: string;
  processedDate: string;
  chargedAmount: number;
}

export interface BankDebitRow {
  id: number;
  date: string;
  description: string;
  chargedAmount: number;
}

export interface CardStatement {
  provider: string;
  accountNumber: string;
  /** Billing date, YYYY-MM-DD in Israel time. */
  statementDate: string;
  /** Signed sum of the statement's charges (negative for a normal bill). */
  total: number;
  chargeCount: number;
}

export interface SettlementMatch {
  bankTransactionId: number;
  statement: CardStatement;
}

/** Bank amounts and card sums are both in agorot precision. */
const AMOUNT_TOLERANCE = 0.05;
/** Banks post the debit on or shortly after the billing date. */
const MIN_DAYS_AFTER_STATEMENT = -2;
const MAX_DAYS_AFTER_STATEMENT = 7;

const ISRAEL_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jerusalem",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Scrapers store dates either as plain YYYY-MM-DD or as UTC timestamps of
 * Israeli midnight ("2026-11-30T22:00:00.000Z" is Dec 1 in Israel), so a
 * plain substring would land on the wrong day.
 */
export function toIsraelDate(value: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return ISRAEL_DATE.format(d);
}

function dayNumber(isoDate: string): number {
  return Math.round(Date.parse(`${isoDate}T00:00:00Z`) / 86_400_000);
}

export function statementKey(
  provider: string,
  accountNumber: string,
  statementDate: string
): string {
  return `${provider}|${accountNumber}|${statementDate}`;
}

export function buildCardStatements(rows: CardChargeRow[]): CardStatement[] {
  const byKey = new Map<string, CardStatement>();
  for (const row of rows) {
    const statementDate = toIsraelDate(row.processedDate);
    if (!statementDate) continue;
    const key = statementKey(row.provider, row.accountNumber, statementDate);
    const existing = byKey.get(key);
    if (existing) {
      existing.total += row.chargedAmount;
      existing.chargeCount += 1;
    } else {
      byKey.set(key, {
        provider: row.provider,
        accountNumber: row.accountNumber,
        statementDate,
        total: row.chargedAmount,
        chargeCount: 1,
      });
    }
  }
  return [...byKey.values()]
    .map((s) => ({ ...s, total: Math.round(s.total * 100) / 100 }))
    .filter((s) => s.total < 0);
}

/** Four-digit groups in a description, such as the card in "13009998/5538/ישראכרט". */
function fourDigitTokens(description: string): Set<string> {
  return new Set(description.match(/\d+/g)?.filter((t) => t.length === 4) ?? []);
}

/**
 * Pairs each bank debit with at most one card statement and each statement
 * with at most one debit. Exact amount is required. When several pairs are
 * possible, a description naming the card's last four digits wins, then the
 * smaller date gap.
 */
export function matchCardSettlements(
  debits: BankDebitRow[],
  statements: CardStatement[],
  usedStatementKeys: ReadonlySet<string> = new Set()
): SettlementMatch[] {
  interface Candidate {
    debit: BankDebitRow;
    statement: CardStatement;
    key: string;
    namesCard: boolean;
    gap: number;
  }

  const candidates: Candidate[] = [];
  for (const debit of debits) {
    if (debit.chargedAmount >= 0) continue;
    const debitDate = toIsraelDate(debit.date);
    if (!debitDate) continue;
    const debitDay = dayNumber(debitDate);
    const tokens = fourDigitTokens(debit.description);

    for (const statement of statements) {
      const key = statementKey(
        statement.provider,
        statement.accountNumber,
        statement.statementDate
      );
      if (usedStatementKeys.has(key)) continue;
      if (Math.abs(statement.total - debit.chargedAmount) > AMOUNT_TOLERANCE) {
        continue;
      }
      const gap = debitDay - dayNumber(statement.statementDate);
      if (gap < MIN_DAYS_AFTER_STATEMENT || gap > MAX_DAYS_AFTER_STATEMENT) {
        continue;
      }
      candidates.push({
        debit,
        statement,
        key,
        namesCard: tokens.has(statement.accountNumber),
        gap,
      });
    }
  }

  candidates.sort((a, b) => {
    if (a.namesCard !== b.namesCard) return a.namesCard ? -1 : 1;
    return Math.abs(a.gap) - Math.abs(b.gap) || a.debit.id - b.debit.id;
  });

  const usedDebits = new Set<number>();
  const usedKeys = new Set(usedStatementKeys);
  const matches: SettlementMatch[] = [];
  for (const c of candidates) {
    if (usedDebits.has(c.debit.id) || usedKeys.has(c.key)) continue;
    usedDebits.add(c.debit.id);
    usedKeys.add(c.key);
    matches.push({ bankTransactionId: c.debit.id, statement: c.statement });
  }
  return matches;
}

// Hebrew has no \b, so issuer names are bounded by "not a Hebrew letter".
// Otherwise "כאל" would match inside "מיכאל".
const NOT_HEBREW_BEFORE = "(?:^|[^\\u05D0-\\u05EA])";
const NOT_HEBREW_AFTER = "(?:[^\\u05D0-\\u05EA]|$)";

const CARD_BILL_PATTERNS: RegExp[] = [
  /ישראכרט/,
  /דיינרס/,
  /אמריקן\s*אקספרס/,
  new RegExp(`${NOT_HEBREW_BEFORE}אמקס${NOT_HEBREW_AFTER}`),
  /לאומי\s*קארד/,
  /ויזה\s*כאל/,
  /כ\.א\.ל/,
  new RegExp(`${NOT_HEBREW_BEFORE}כאל${NOT_HEBREW_AFTER}`),
  // Plain "מקס" is also the Max Stock chain, so only the issuer's forms.
  /מקס\s*-?\s*איט/,
  /חיוב\s*מ-?\s*מקס/,
  /כרטיסי?\s*אשראי/,
  /\b(isracard|diners|amex|american express|visa cal|max it|leumi card)\b/i,
];

/** True when a bank line reads like a credit card company's monthly debit. */
export function looksLikeCardBill(description: string): boolean {
  return CARD_BILL_PATTERNS.some((re) => re.test(description));
}
