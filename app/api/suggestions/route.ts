import { NextResponse } from "next/server";

import { generateSuggestions } from "@/lib/server/opencode";
import {
  BadRequestError,
  parseNames,
  parseReplyLanguage,
  parseSessionID,
  parseSourceLanguage,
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
      max?: unknown;
      sourceLanguage?: unknown;
      userLanguage?: unknown;
      replyLanguage?: unknown;
    };

    const sessionID = parseSessionID(body.sessionID);
    const turns = parseTurns(body.turns);
    const names = parseNames(body.names);
    const max =
      typeof body.max === "number" && Number.isFinite(body.max)
        ? Math.min(Math.max(Math.floor(body.max), 1), 4)
        : 3;
    const sourceLanguage = parseSourceLanguage(body.sourceLanguage);
    const userLanguage = parseUserLanguage(body.userLanguage);
    const replyLanguage = parseReplyLanguage(body.replyLanguage);

    const result = await generateSuggestions({
      sessionID,
      turns,
      names,
      max,
      sourceLanguage,
      userLanguage,
      replyLanguage,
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
            : "Could not generate suggestions.",
      },
      { status: 503 },
    );
  }
}
