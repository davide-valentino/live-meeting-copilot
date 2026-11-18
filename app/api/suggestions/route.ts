import { NextResponse } from "next/server";

import { generateSuggestions } from "@/lib/server/opencode";
import {
  BadRequestError,
  parseNames,
  parseSessionID,
  parseTurns,
} from "@/lib/server/validate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 90;

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      sessionID?: unknown;
      turns?: unknown;
      names?: unknown;
      max?: unknown;
    };

    const sessionID = parseSessionID(body.sessionID);
    const turns = parseTurns(body.turns);
    const names = parseNames(body.names);
    const max =
      typeof body.max === "number" && Number.isFinite(body.max)
        ? Math.min(Math.max(Math.floor(body.max), 1), 4)
        : 3;

    const result = await generateSuggestions({ sessionID, turns, names, max });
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
            : "Could not generate suggestions.",
      },
      { status: 503 },
    );
  }
}
