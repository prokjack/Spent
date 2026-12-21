import { NextResponse } from "next/server";
import {
  countCardSettlements,
  reconcileCardSettlements,
} from "@/server/lib/card-settlements";
import { getWorkspaceIdFromRequest } from "@/server/lib/workspace-context";

export async function GET(request: Request) {
  const workspaceId = getWorkspaceIdFromRequest(request);
  return NextResponse.json(countCardSettlements(workspaceId));
}

/** Runs matching now, without waiting for the next sync. */
export async function POST(request: Request) {
  const workspaceId = getWorkspaceIdFromRequest(request);
  const result = reconcileCardSettlements(workspaceId);
  return NextResponse.json({ ...result, ...countCardSettlements(workspaceId) });
}
