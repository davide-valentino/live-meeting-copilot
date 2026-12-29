import { NextResponse } from "next/server";

import { generateSummary } from "@/lib/server/opencode";
import {
  BadRequestError,
  parseNames,
  parseSessionID,
  parseTurns,
  parseUserLanguage,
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
      userLanguage?: unknown;
    };

    const sessionID = parseSessionID(body.sessionID);
    const turns = parseTurns(body.turns);
    const names = parseNames(body.names);
    const userLanguage = parseUserLanguage(body.userLanguage);

    const result = await generateSummary({
      sessionID,
      turns,
      names,
      userLanguage,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof BadRequestError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Could not build a wrap-up.",
      },
      { status: 503 },
    );
  }
}
