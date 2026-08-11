import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { createSubmission } from "@/lib/homework-data";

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

    const formData = await request.formData();
    const audioValue = formData.get("audio");

    const isBlobLike =
      !!audioValue &&
      typeof audioValue === "object" &&
      "size" in audioValue &&
      "arrayBuffer" in audioValue &&
      typeof (audioValue as Blob).arrayBuffer === "function";

    if (!isBlobLike || !(audioValue as Blob).size) {
      throw new Error("audio is required");
    }

    const audioBlob = audioValue as Blob;
    const audioName =
      audioValue instanceof File && audioValue.name ? audioValue.name : "recording.webm";
    const audio = new File([audioBlob], audioName, {
      type: audioBlob.type || "audio/webm"
    });

    const submission = await createSubmission({
      assignmentId: String(formData.get("assignmentId") ?? ""),
      sessionId: String(formData.get("sessionId") ?? ""),
      studentId: user.studentId,
      durationSec: Number(formData.get("durationSec") ?? 0),
      prepCompleted: String(formData.get("prepCompleted") ?? "") === "true",
      completedPrepSegments: Number(formData.get("completedPrepSegments") ?? 0),
      totalPrepSegments: Number(formData.get("totalPrepSegments") ?? 0),
      audio
    });

    return NextResponse.json(submission, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unable to create submission" },
      { status: 400 }
    );
  }
}
