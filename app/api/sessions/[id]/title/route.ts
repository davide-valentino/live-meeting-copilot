import { NextResponse } from "next/server";

import { generateSessionTitle, renameOpenCodeSession } from "@/lib/server/opencode";
import {
  getSession,
  summarizeSession,
  updateSession,
} from "@/lib/server/sessionStore";
import {
  BadRequestError,
  parseMeetingSessionID,
  parseNames,
  parseTurns,
  parseUserLanguage,
} from "@/lib/server/validate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

type RouteContext = { params: { id: string } };

function errorResponse(error: unknown) {
  if (error instanceof BadRequestError) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json(
    {
      error:
        error instanceof Error
          ? error.message
          : "Could not generate a title for the session.",
    },
    { status: 503 },
  );
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const id = parseMeetingSessionID(params.id);
    const session = getSession(id);
    if (!session) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 });
    }

    const body: unknown = await request.json().catch(() => ({}));
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new BadRequestError("Request body must be a JSON object.");
    }
    const record = body as Record<string, unknown>;
    const force = record.force === true;

    if (
      !force &&
      (session.titleSource === "manual" || session.titleGeneratedAt !== null)
    ) {
      return NextResponse.json({
        skipped: true,
        summary: summarizeSession(session),
      });
    }

    const turns =
      record.turns === undefined ? session.turns : parseTurns(record.turns);
    const names =
      record.names === undefined ? session.names : parseNames(record.names);
    const userLanguage =
      record.userLanguage === undefined
        ? session.userLanguage
        : parseUserLanguage(record.userLanguage);

    if (session.documents.length === 0 && turns.length === 0) {
      throw new BadRequestError(
        "Add a brief or start the meeting before generating a title.",
      );
    }

    const generated = await generateSessionTitle({
      documents: session.documents,
      turns,
      names,
      sessionID: session.context?.sessionID ?? null,
      userLanguage,
    });

    const updated = updateSession(id, {
      title: generated.title,
      titleSource: "auto",
      titleGeneratedAt: Date.now(),
    });
    if (!updated) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 });
    }

    if (updated.context?.sessionID) {
      void renameOpenCodeSession(updated.context.sessionID, updated.title);
    }

    return NextResponse.json({
      summary: summarizeSession(updated),
      model: generated.model,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
