import "server-only";

import { CompanyTypes, OneZeroScraper, type ScraperScrapingResult } from "israeli-bank-scrapers";
import type { ScrapeResult, ScrapedTransaction } from "./types";

// OTP is used only for the immediate login. The scraper publishes a reusable
// sign-in identity after session creation, including if later data retrieval fails.

export interface OneZeroFirstSyncOptions {
  email: string;
  password: string;
  phoneNumber: string;
  startDate: Date;
  /** Awaits the user-supplied OTP. Rejects on cancel/timeout. */
  awaitOtp: () => Promise<string>;
  /** Called when the OTP is collected so the UI can switch from "awaiting OTP" to "logging in". */
  onOtpSubmitted?: () => void;
}

export interface OneZeroIdTokenSyncOptions {
  email: string;
  password: string;
  idToken: string;
  startDate: Date;
}

export interface OneZeroScrapeResult extends ScrapeResult {
  idToken?: string;
  errorCode?: "SESSION_REJECTED" | "REQUEST_FAILED";
}

const SCRAPER_TIMEOUT_MS = 60000;


function requestFailure(
  scraper: OneZeroScraper,
  savedIdentity = false
): OneZeroScrapeResult {
  const failure = scraper.lastRequestError;
  const mediaType = failure?.contentType?.split(";")[0].trim().toLowerCase();
  const jsonResponse =
    mediaType === "application/json" || Boolean(mediaType?.endsWith("+json"));
  const rejected =
    savedIdentity &&
    failure?.endpoint === "/v1/sessions/token" &&
    failure.kind === "http" &&
    failure.status === 401 &&
    jsonResponse;
  const credentialsRejected =
    failure?.endpoint === "/v1/getIdToken" &&
    failure.kind === "http" &&
    failure.status === 401 &&
    jsonResponse;
  const bankCode = failure?.bankCode ? `, ${failure.bankCode}` : "";
  return {
    success: false,
    accounts: [],
    idToken: scraper.idToken,
    errorCode: rejected ? "SESSION_REJECTED" : "REQUEST_FAILED",
    errorMessage: rejected
      ? "One Zero rejected the saved session identity. SMS verification is required."
      : credentialsRejected
        ? `One Zero accepted the SMS code, then rejected the saved email and password${bankCode}.`
        : failure?.kind === "blocked"
          ? `One Zero's firewall blocked the request at ${failure.endpoint} (HTTP ${failure.status ?? "unknown"}). The scraper no longer matches the One Zero app and needs an update.`
          : failure
          ? `One Zero request failed at ${failure.endpoint} (HTTP ${failure.status ?? "unknown"}, ${failure.contentType ?? "unknown"}${bankCode}).`
          : "One Zero could not complete authentication or retrieve account data.",
  };
}

function mapAccounts(scrapeResult: ScraperScrapingResult): ScrapeResult["accounts"] {
  return (scrapeResult.accounts ?? []).map((account) => ({
    accountNumber: account.accountNumber,
    transactions: account.txns.map(
      (txn): ScrapedTransaction => ({
        type: txn.type === "installments" ? "installments" : "normal",
        identifier: txn.identifier ?? undefined,
        date: txn.date,
        processedDate: txn.processedDate,
        originalAmount: txn.originalAmount,
        originalCurrency: txn.originalCurrency,
        chargedAmount: txn.chargedAmount,
        chargedCurrency: txn.chargedCurrency ?? undefined,
        description: txn.description,
        memo: txn.memo ?? undefined,
        installments: txn.installments
          ? { number: txn.installments.number, total: txn.installments.total }
          : undefined,
        status: txn.status === "completed" ? "completed" : "pending",
      })
    ),
  }));
}

export async function scrapeOneZeroFirstTime(
  opts: OneZeroFirstSyncOptions
): Promise<OneZeroScrapeResult> {
  const scraper = new OneZeroScraper({
    companyId: CompanyTypes.oneZero,
    startDate: opts.startDate,
    combineInstallments: false,
    showBrowser: false,
    timeout: SCRAPER_TIMEOUT_MS,
  });
  try {
    const trigger = await scraper.triggerTwoFactorAuth(opts.phoneNumber);
    if (!trigger.success) return requestFailure(scraper);
  } catch {
    return requestFailure(scraper);
  }

  let otpCode: string;
  try {
    otpCode = await opts.awaitOtp();
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    const bridgeMessages = [
      "Timed out waiting for the one-time code. Try syncing again.",
      "OTP request cancelled.",
      "OTP request superseded",
      "Sync stream closed by client.",
    ];
    return {
      success: false,
      accounts: [],
      errorCode: "REQUEST_FAILED",
      errorMessage: bridgeMessages.includes(message) ? message : "OTP entry was cancelled.",
    };
  }
  opts.onOtpSubmitted?.();

  try {
    const token = await scraper.getLongTermTwoFactorToken(otpCode);
    if (!token.success) return requestFailure(scraper);
    const result = await scraper.scrape({
      email: opts.email,
      password: opts.password,
      otpLongTermToken: token.longTermTwoFactorAuthToken,
    });
    if (!result.success) return requestFailure(scraper);
    return { success: true, accounts: mapAccounts(result), idToken: scraper.idToken };
  } catch {
    return requestFailure(scraper);
  }
}

export async function scrapeOneZeroWithIdToken(
  opts: OneZeroIdTokenSyncOptions
): Promise<OneZeroScrapeResult> {
  const scraper = new OneZeroScraper({
    companyId: CompanyTypes.oneZero,
    startDate: opts.startDate,
    combineInstallments: false,
    showBrowser: false,
    timeout: SCRAPER_TIMEOUT_MS,
  });
  try {
    const result = await scraper.scrape({
      email: opts.email,
      password: opts.password,
      idToken: opts.idToken,
    });
    if (!result.success) return requestFailure(scraper, true);
    return { success: true, accounts: mapAccounts(result), idToken: scraper.idToken };
  } catch {
    return requestFailure(scraper, true);
  }
}
