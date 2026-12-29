import { NextResponse } from "next/server";

import { createSession, listSessions } from "@/lib/server/sessionStore";
import {
  BadRequestError,
  parseDocuments,
  parseElapsed,
  parseLastSuggestedAt,
  parseModelLabel,
  parseNames,
  parseReplyLanguage,
  parseSessionTitle,
  parseSourceLanguage,
  parseStoredContext,
  parseStoredSuggestions,
  parseStoredSummary,
  parseStoredTranslation,
  parseStoredTurns,
  parseUserLanguage,
} from "@/lib/server/validate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    return NextResponse.json({ sessions: listSessions() });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Could not load saved sessions.",
      },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const body: unknown = await request.json().catch(() => ({}));
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new BadRequestError("Request body must be a JSON object.");
    }
    const record = body as Record<string, unknown>;

    const documents =
      record.documents === undefined ? [] : parseDocuments(record.documents);
    const title = parseSessionTitle(record.title);

    const created = createSession({
      title,
      documents,
      turns: record.turns === undefined ? [] : parseStoredTurns(record.turns),
      names: record.names === undefined ? {} : parseNames(record.names),
      suggestions:
        record.suggestions === undefined
          ? []
          : parseStoredSuggestions(record.suggestions),
      translation:
        record.translation === undefined
          ? null
          : parseStoredTranslation(record.translation),
      summary:
        record.summary === undefined
          ? null
          : parseStoredSummary(record.summary),
      context:
        record.context === undefined
          ? null
          : parseStoredContext(record.context),
      model: record.model === undefined ? null : parseModelLabel(record.model),
      elapsed: record.elapsed === undefined ? 0 : parseElapsed(record.elapsed),
      lastSuggestedAt:
        record.lastSuggestedAt === undefined
          ? null
          : parseLastSuggestedAt(record.lastSuggestedAt),
      sourceLanguage: parseSourceLanguage(record.sourceLanguage),
      userLanguage: parseUserLanguage(record.userLanguage),
      replyLanguage: parseReplyLanguage(record.replyLanguage),
    });

    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    if (error instanceof BadRequestError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Could not create the meeting session.",
      },
      { status: 500 },
    );
  }
}
