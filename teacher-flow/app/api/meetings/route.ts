import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { createMeeting } from "@/lib/data";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const meeting = await createMeeting(body);
    return NextResponse.json(meeting, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unable to create meeting" },
      { status: 400 }
    );
  }
}
