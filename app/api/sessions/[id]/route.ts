import { NextResponse } from "next/server";

import { renameOpenCodeSession } from "@/lib/server/opencode";
import {
  deleteSession,
  getSession,
  summarizeSession,
  updateSession,
  type SessionPatch,
} from "@/lib/server/sessionStore";
import {
  BadRequestError,
  parseDocuments,
  parseElapsed,
  parseLastSuggestedAt,
  parseMeetingSessionID,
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
          : "Could not update the meeting session.",
    },
    { status: 500 },
  );
}

export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const id = parseMeetingSessionID(params.id);
    const session = getSession(id);
    if (!session) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 });
    }
    return NextResponse.json({ session });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request, { params }: RouteContext) {
  try {
    const id = parseMeetingSessionID(params.id);
    const body: unknown = await request.json().catch(() => ({}));
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new BadRequestError("Request body must be a JSON object.");
    }
    const record = body as Record<string, unknown>;
    const patch: SessionPatch = {};

    if (record.title !== undefined) {
      const title = parseSessionTitle(record.title);
      if (!title) {
        throw new BadRequestError("title cannot be empty.");
      }
      patch.title = title;
      patch.titleSource = "manual";
    }
    if (record.documents !== undefined) {
      patch.documents = parseDocuments(record.documents);
    }
    if (record.turns !== undefined) {
      patch.turns = parseStoredTurns(record.turns);
    }
    if (record.names !== undefined) {
      patch.names = parseNames(record.names);
    }
    if (record.suggestions !== undefined) {
      patch.suggestions = parseStoredSuggestions(record.suggestions);
    }
    if (record.translation !== undefined) {
      patch.translation = parseStoredTranslation(record.translation);
    }
    if (record.summary !== undefined) {
      patch.summary = parseStoredSummary(record.summary);
    }
    if (record.context !== undefined) {
      patch.context = parseStoredContext(record.context);
    }
    if (record.model !== undefined) {
      patch.model = parseModelLabel(record.model);
    }
    if (record.elapsed !== undefined) {
      patch.elapsed = parseElapsed(record.elapsed);
    }
    if (record.lastSuggestedAt !== undefined) {
      patch.lastSuggestedAt = parseLastSuggestedAt(record.lastSuggestedAt);
    }
    if (record.sourceLanguage !== undefined) {
      patch.sourceLanguage = parseSourceLanguage(record.sourceLanguage);
    }
    if (record.userLanguage !== undefined) {
      patch.userLanguage = parseUserLanguage(record.userLanguage);
    }
    if (record.replyLanguage !== undefined) {
      patch.replyLanguage = parseReplyLanguage(record.replyLanguage);
    }

    const updated = updateSession(id, patch);
    if (!updated) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 });
    }

    if (patch.title && updated.context?.sessionID) {
      void renameOpenCodeSession(updated.context.sessionID, updated.title);
    }

    return NextResponse.json({ summary: summarizeSession(updated) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: RouteContext) {
  try {
    const id = parseMeetingSessionID(params.id);
    const deleted = deleteSession(id);
    if (!deleted) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
