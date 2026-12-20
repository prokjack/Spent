import { NextResponse } from "next/server";
import { getBankCredentials } from "@/server/db/queries/bank-credentials";
import { scrapeBank } from "@/server/scrapers";
import { BANK_PROVIDERS, type BankProvider } from "@/lib/types";
import { getWorkspaceIdFromRequest } from "@/server/lib/workspace-context";

export async function POST(request: Request) {
  const workspaceId = getWorkspaceIdFromRequest(request);
  const body = (await request.json()) as { provider: string };

  const credentials = getBankCredentials(workspaceId, body.provider);
  if (!credentials) {
    return NextResponse.json(
      { status: "failed", message: "No credentials found for this provider" },
      { status: 400 }
    );
  }

  const providerInfo = BANK_PROVIDERS.find((p) => p.id === body.provider);
  if (providerInfo?.supportsProgrammaticTwoFactor) {
    // We cannot run a deep scraper test for banks requiring an OTP bridge
    // outside of an active SSE sync run.
    return NextResponse.json({
      status: "pending",
      message:
        "Credentials saved. Authentication pending. Run Sync & Categorize from the dashboard to verify the SMS code.",
    });
  }

  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const result = await scrapeBank(
    workspaceId,
    body.provider as BankProvider,
    credentials,
    sevenDaysAgo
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
