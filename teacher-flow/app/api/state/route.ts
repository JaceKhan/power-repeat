import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getFlowState } from "@/lib/data";

export const runtime = "nodejs";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const state = await getFlowState();
  return NextResponse.json({ ...state, currentUser: user });
}
