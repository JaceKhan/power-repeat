import { NextResponse } from "next/server";
import { authenticateTeacher, setSessionCookie } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const body = (await request.json()) as { email?: string; password?: string };
  const user = authenticateTeacher(body.email ?? "", body.password ?? "");
  if (!user) {
    return NextResponse.json({ error: "아이디 또는 비밀번호가 올바르지 않습니다." }, { status: 401 });
  }

  const response = NextResponse.json({ user });
  setSessionCookie(response, user);
  return response;
}
