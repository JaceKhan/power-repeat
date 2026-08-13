import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { upsertSegmentSubmission } from "@/lib/homework-data";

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

    const contentType = request.headers.get("content-type") || "";

    if (contentType.includes("application/json")) {
      const body = (await request.json()) as {
        assignmentId?: string;
        sessionId?: string;
        segmentIndex?: number;
        segmentId?: string;
        durationSec?: number;
        totalSegments?: number;
        audioFileName?: string;
        audioContentType?: string;
        uploadTicket?: string;
      };

      const submission = await upsertSegmentSubmission({
        assignmentId: String(body.assignmentId ?? ""),
        sessionId: String(body.sessionId ?? ""),
        studentId: user.studentId,
        segmentIndex: Number(body.segmentIndex ?? 0),
        segmentId: String(body.segmentId ?? ""),
        durationSec: Number(body.durationSec ?? 0),
        totalSegments: Number(body.totalSegments ?? 0),
        audioFileName: body.audioFileName,
        audioContentType: body.audioContentType,
        uploadTicket: body.uploadTicket
      });

      return NextResponse.json(submission, { status: 201 });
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
      audioValue instanceof File && audioValue.name ? audioValue.name : "segment.webm";
    const audio = new File([audioBlob], audioName, {
      type: audioBlob.type || "audio/webm"
    });

    const submission = await upsertSegmentSubmission({
      assignmentId: String(formData.get("assignmentId") ?? ""),
      sessionId: String(formData.get("sessionId") ?? ""),
      studentId: user.studentId,
      segmentIndex: Number(formData.get("segmentIndex") ?? 0),
      segmentId: String(formData.get("segmentId") ?? ""),
      durationSec: Number(formData.get("durationSec") ?? 0),
      totalSegments: Number(formData.get("totalSegments") ?? 0),
      audio
    });

    return NextResponse.json(submission, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unable to submit segment" },
      { status: 400 }
    );
  }
}
