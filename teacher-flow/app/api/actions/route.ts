import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { createAction, updateAction } from "@/lib/data";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const action = await createAction({
      ...body,
      createdBy: user.name
    });
    return NextResponse.json(action, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unable to create action" },
      { status: 400 }
    );
  }
}

export async function PATCH(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { id, ...input } = body as { id?: string } & Record<string, unknown>;
    if (!id || typeof id !== "string") {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }
    const action = await updateAction(id, input);
    return NextResponse.json(action);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unable to update action" },
      { status: 400 }
    );
  }
}
