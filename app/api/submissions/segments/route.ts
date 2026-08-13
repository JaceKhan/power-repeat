import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { upsertSegmentSubmission } from "@/lib/homework-data";

export const runtime = "nodejs";

const extensionForType = (contentType: string) => {
  const normalized = contentType.split(";")[0]?.trim().toLowerCase() || "audio/webm";
  if (normalized.includes("wav")) return "wav";
  if (normalized.includes("mpeg") || normalized.includes("mp3")) return "mp3";
  if (normalized.includes("mp4") || normalized.includes("m4a")) return "m4a";
  if (normalized.includes("ogg")) return "ogg";
  if (normalized.includes("aac")) return "aac";
  return "webm";
};

const fileFromBase64 = (base64: string, contentType: string, fileName?: string) => {
  const cleaned = base64.includes(",") ? base64.split(",").pop() || "" : base64;
  const buffer = Buffer.from(cleaned, "base64");
  if (!buffer.length) {
    throw new Error("audio is required");
  }
  const type = contentType.split(";")[0]?.trim() || "audio/webm";
  const name = fileName?.trim() || `segment.${extensionForType(type)}`;
  return new File([buffer], name, { type });
};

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
    let audio: File;
    let assignmentId = "";
    let sessionId = "";
    let segmentIndex = 0;
    let segmentId = "";
    let durationSec = 0;
    let totalSegments = 0;

    if (contentType.includes("application/json")) {
      const body = (await request.json()) as {
        assignmentId?: string;
        sessionId?: string;
        segmentIndex?: number;
        segmentId?: string;
        durationSec?: number;
        totalSegments?: number;
        audioBase64?: string;
        audioContentType?: string;
        fileName?: string;
      };

      if (!body.audioBase64) {
        throw new Error("audio is required");
      }

      assignmentId = String(body.assignmentId ?? "");
      sessionId = String(body.sessionId ?? "");
      segmentIndex = Number(body.segmentIndex ?? 0);
      segmentId = String(body.segmentId ?? "");
      durationSec = Number(body.durationSec ?? 0);
      totalSegments = Number(body.totalSegments ?? 0);
      audio = fileFromBase64(
        body.audioBase64,
        body.audioContentType || "audio/webm",
        body.fileName
      );
    } else {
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
      audio = new File([audioBlob], audioName, {
        type: audioBlob.type || "audio/webm"
      });
      assignmentId = String(formData.get("assignmentId") ?? "");
      sessionId = String(formData.get("sessionId") ?? "");
      segmentIndex = Number(formData.get("segmentIndex") ?? 0);
      segmentId = String(formData.get("segmentId") ?? "");
      durationSec = Number(formData.get("durationSec") ?? 0);
      totalSegments = Number(formData.get("totalSegments") ?? 0);
    }

    const submission = await upsertSegmentSubmission({
      assignmentId,
      sessionId,
      studentId: user.studentId,
      segmentIndex,
      segmentId,
      durationSec,
      totalSegments,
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
