import { NextResponse } from "next/server";

import { createContextSession } from "@/lib/server/opencode";
import { BadRequestError, parseDocuments } from "@/lib/server/validate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 180;

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      documents?: unknown;
      title?: unknown;
    };

    const documents = parseDocuments(body.documents);
    const title =
      typeof body.title === "string" ? body.title.trim().slice(0, 120) : "";

    const result = await createContextSession({
      documents,
      title: title || undefined,
    });

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof BadRequestError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Could not prepare the meeting context.",
      },
      { status: 503 },
    );
  }
}
