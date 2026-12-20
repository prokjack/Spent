import { NextResponse } from "next/server";
import {
  getBankCredentials,
  getRequiresManualTwoFactor,
} from "@/server/db/queries/bank-credentials";
import { scrapeBank } from "@/server/scrapers";
import { BANK_PROVIDERS, type BankProvider } from "@/lib/types";
import { getWorkspaceIdFromRequest } from "@/server/lib/workspace-context";

export async function POST(request: Request) {
  const workspaceId = getWorkspaceIdFromRequest(request);
  const body = (await request.json()) as {
    provider: string;
    credentialId?: number;
    credentials?: Record<string, string>;
  };

  const credentials =
    body.credentials ??
    (body.credentialId != null
      ? getBankCredentials(workspaceId, body.credentialId)
      : null);

  if (!credentials) {
    return NextResponse.json(
      { status: "failed", message: "No credentials found for this account" },
      { status: 400 }
    );
  }

  const providerInfo = BANK_PROVIDERS.find((p) => p.id === body.provider);
  if (providerInfo?.supportsProgrammaticTwoFactor) {
    // A deep test would need the OTP bridge, which only exists inside an
    // active SSE sync run.
    return NextResponse.json({
      status: "pending",
      message:
        "Authentication pending. Save, then run Sync & Categorize from the dashboard to verify the SMS code.",
    });
  }

  const manualTwoFactor =
    body.credentialId != null
      ? getRequiresManualTwoFactor(workspaceId, body.credentialId)
      : false;

  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const result = await scrapeBank(
    workspaceId,
    body.provider as BankProvider,
    credentials,
    sevenDaysAgo,
    { manualTwoFactor }
  );

  if (!result.success) {
    return NextResponse.json({
      status: "failed",
      message: result.errorMessage ?? "Connection test failed",
    });
  }

  return NextResponse.json({
    status: "verified",
    message: "Connection successful",
    accountsFound: result.accounts.length,
  });
}
