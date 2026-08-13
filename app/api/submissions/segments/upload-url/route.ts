import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { createSegmentUploadUrl } from "@/lib/homework-data";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (user.role !== "student" || !user.studentId) {
      return NextResponse.json({ error: "Student access required" }, { status: 403 });
    }

    const body = (await request.json().catch(() => null)) as { contentType?: string } | null;
    const result = await createSegmentUploadUrl({
      studentId: user.studentId,
      contentType: body?.contentType || "audio/webm"
    });

    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unable to create upload URL" },
      { status: 400 }
    );
  }
}
