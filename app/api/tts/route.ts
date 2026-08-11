import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { synthesizeEnglishMp3 } from "@/lib/server-tts";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = (await request.json().catch(() => null)) as
      | { text?: string; slow?: boolean }
      | null;
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text) {
      return NextResponse.json({ error: "text is required" }, { status: 400 });
    }
    if (text.length > 8000) {
      return NextResponse.json({ error: "text is too long" }, { status: 400 });
    }

    const mp3 = await synthesizeEnglishMp3(text, { slow: body?.slow !== false });
    if (!mp3.byteLength) {
      throw new Error("empty TTS audio");
    }

    return new NextResponse(new Uint8Array(mp3), {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-store",
        "Content-Length": String(mp3.byteLength)
      }
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unable to synthesize speech" },
      { status: 502 }
    );
  }
}
