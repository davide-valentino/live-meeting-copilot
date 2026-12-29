import type {
  ContextDocument,
  ContextSession,
  LanguageCode,
  LiveTranslation,
  MeetingSummary,
  ReplyLanguageCode,
  SessionTurn,
  SourceLanguageCode,
  Suggestion,
  SuggestionKind,
  TranscriptTurn,
} from "@/lib/meeting";
import {
  DEFAULT_REPLY_LANGUAGE,
  DEFAULT_SOURCE_LANGUAGE,
  DEFAULT_USER_LANGUAGE,
  REPLY_LANGUAGE_OPTIONS,
  SOURCE_LANGUAGE_OPTIONS,
  SPECIFIC_LANGUAGE_OPTIONS,
  SUGGESTION_KINDS,
} from "@/lib/meeting";

export class BadRequestError extends Error {}

const MAX_DOCUMENTS = 8;
const MAX_DOC_CHARS = 50_000;
const MAX_CONTEXT_CHARS = 120_000;
const MAX_TURNS = 150;
const MAX_TURN_CHARS = 2_000;
const MAX_TRANSCRIPT_CHARS = 30_000;
const MAX_STORED_TURNS = 5_000;
const MAX_STORED_TRANSCRIPT_CHARS = 1_000_000;
const MAX_STORED_SUGGESTIONS = 20;
const MAX_SUMMARY_CHARS = 8_000;
const MAX_SUMMARY_ITEMS = 20;
const MAX_SUMMARY_ITEM_CHARS = 500;
const MAX_TITLE_CHARS = 120;
const MAX_MODEL_CHARS = 200;
const MAX_ELAPSED_SECONDS = 7 * 24 * 60 * 60;
const MAX_TRANSLATION_CHARS = 2_000;
const MAX_DETECTED_LANGUAGE_CHARS = 80;

const SOURCE_LANGUAGE_SET = new Set<string>(
  SOURCE_LANGUAGE_OPTIONS.map((item) => item.code),
);
const SPECIFIC_LANGUAGE_SET = new Set<string>(
  SPECIFIC_LANGUAGE_OPTIONS.map((item) => item.code),
);
const REPLY_LANGUAGE_SET = new Set<string>(
  REPLY_LANGUAGE_OPTIONS.map((item) => item.code),
);

export function parseSourceLanguage(value: unknown): SourceLanguageCode {
  if (value === undefined || value === null) return DEFAULT_SOURCE_LANGUAGE;
  if (typeof value !== "string" || !SOURCE_LANGUAGE_SET.has(value.trim())) {
    throw new BadRequestError("sourceLanguage is invalid.");
  }
  return value.trim() as SourceLanguageCode;
}

export function parseUserLanguage(value: unknown): LanguageCode {
  if (value === undefined || value === null) return DEFAULT_USER_LANGUAGE;
  if (typeof value !== "string" || !SPECIFIC_LANGUAGE_SET.has(value.trim())) {
    throw new BadRequestError("userLanguage is invalid.");
  }
  return value.trim() as LanguageCode;
}

export function parseReplyLanguage(value: unknown): ReplyLanguageCode {
  if (value === undefined || value === null) return DEFAULT_REPLY_LANGUAGE;
  if (typeof value !== "string" || !REPLY_LANGUAGE_SET.has(value.trim())) {
    throw new BadRequestError("replyLanguage is invalid.");
  }
  return value.trim() as ReplyLanguageCode;
}

export function parseStoredTranslation(value: unknown): LiveTranslation | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new BadRequestError("translation must be an object or null.");
  }
  const record = value as Record<string, unknown>;
  const text =
    typeof record.text === "string"
      ? record.text.trim().slice(0, MAX_TRANSLATION_CHARS)
      : "";
  if (!text) return null;

  const detectedLanguage =
    typeof record.detectedLanguage === "string" && record.detectedLanguage.trim()
      ? record.detectedLanguage.trim().slice(0, MAX_DETECTED_LANGUAGE_CHARS)
      : undefined;

  return {
    text,
    ...(detectedLanguage ? { detectedLanguage } : {}),
  };
}

export function parseDocuments(value: unknown): ContextDocument[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new BadRequestError("documents must be an array.");
  }
  if (value.length > MAX_DOCUMENTS) {
    throw new BadRequestError(`At most ${MAX_DOCUMENTS} context documents.`);
  }

  let total = 0;
  return value.map((item, index) => {
    if (!item || typeof item !== "object") {
      throw new BadRequestError(`Document ${index + 1} is invalid.`);
    }

    const record = item as Record<string, unknown>;
    const name =
      typeof record.name === "string" ? record.name.trim().slice(0, 120) : "";
    const text = typeof record.text === "string" ? record.text : "";

    if (!name) {
      throw new BadRequestError(`Document ${index + 1} needs a name.`);
    }
    if (!text.trim()) {
      throw new BadRequestError(`Document "${name}" is empty.`);
    }
    if (text.length > MAX_DOC_CHARS) {
      throw new BadRequestError(
        `Document "${name}" is too large (${text.length} chars, max ${MAX_DOC_CHARS}).`,
      );
    }

    total += text.length;
    if (total > MAX_CONTEXT_CHARS) {
      throw new BadRequestError(
        `Context is too large (${total} chars, max ${MAX_CONTEXT_CHARS}).`,
      );
    }

    return {
      id:
        typeof record.id === "string" && record.id
          ? record.id.slice(0, 80)
          : `doc-${index + 1}`,
      name,
      text,
    };
  });
}

export function parseSessionID(value: unknown): string {
  if (typeof value !== "string" || !/^ses_[A-Za-z0-9]+$/.test(value)) {
    throw new BadRequestError("sessionID is missing or invalid.");
  }
  return value;
}

export function parseTurns(value: unknown): TranscriptTurn[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new BadRequestError("turns must be a non-empty array.");
  }

  const source = value.slice(-MAX_TURNS);
  const turns: TranscriptTurn[] = [];
  let total = 0;

  for (const [index, item] of source.entries()) {
    if (!item || typeof item !== "object") {
      throw new BadRequestError(`Turn ${index + 1} is invalid.`);
    }

    const record = item as Record<string, unknown>;
    const speaker = Number(record.speaker);
    if (!Number.isInteger(speaker) || speaker < 0 || speaker > 99) {
      throw new BadRequestError(`Turn ${index + 1} has an invalid speaker.`);
    }

    const text = typeof record.text === "string" ? record.text.trim() : "";
    if (!text) continue;

    const clipped = text.slice(0, MAX_TURN_CHARS);
    total += clipped.length;
    if (total > MAX_TRANSCRIPT_CHARS) break;

    const start = Number(record.start);
    const end = Number(record.end);

    turns.push({
      speaker,
      text: clipped,
      start: Number.isFinite(start) ? start : 0,
      end: Number.isFinite(end) ? end : Number.isFinite(start) ? start : 0,
    });
  }

  if (turns.length === 0) {
    throw new BadRequestError("No usable transcript turns were provided.");
  }

  return turns;
}

export function parseNames(value: unknown): Record<number, string> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new BadRequestError("names must be an object.");
  }

  const names: Record<number, string> = {};
  for (const [key, entry] of Object.entries(value).slice(0, 20)) {
    const speaker = Number(key);
    if (!Number.isInteger(speaker) || speaker < 0 || speaker > 99) continue;
    if (typeof entry !== "string") continue;
    const name = entry.trim().slice(0, 80);
    if (name) names[speaker] = name;
  }
  return names;
}

export function parseMeetingSessionID(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{8,80}$/.test(value)) {
    throw new BadRequestError("Session id is missing or invalid.");
  }
  return value;
}

export function parseSessionTitle(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new BadRequestError("title must be a string.");
  }
  const title = value.trim().slice(0, MAX_TITLE_CHARS);
  return title || undefined;
}

export function parseStoredTurns(value: unknown): SessionTurn[] {
  if (!Array.isArray(value)) {
    throw new BadRequestError("turns must be an array.");
  }
  if (value.length > MAX_STORED_TURNS) {
    throw new BadRequestError(
      `At most ${MAX_STORED_TURNS} transcript turns can be stored.`,
    );
  }

  const turns: SessionTurn[] = [];
  let total = 0;

  for (const [index, item] of value.entries()) {
    if (!item || typeof item !== "object") {
      throw new BadRequestError(`Turn ${index + 1} is invalid.`);
    }

    const record = item as Record<string, unknown>;
    const speaker = Number(record.speaker);
    if (!Number.isInteger(speaker) || speaker < 0 || speaker > 99) {
      throw new BadRequestError(`Turn ${index + 1} has an invalid speaker.`);
    }

    const text = typeof record.text === "string" ? record.text.trim() : "";
    if (!text) continue;

    const clipped = text.slice(0, MAX_TURN_CHARS);
    total += clipped.length;
    if (total > MAX_STORED_TRANSCRIPT_CHARS) {
      throw new BadRequestError(
        `Transcript is too large (max ${MAX_STORED_TRANSCRIPT_CHARS} characters).`,
      );
    }

    const start = Number(record.start);
    const end = Number(record.end);
    const id =
      typeof record.id === "string" && record.id.trim()
        ? record.id.trim().slice(0, 80)
        : `turn-${index}`;

    turns.push({
      id,
      speaker,
      text: clipped,
      start: Number.isFinite(start) ? start : 0,
      end: Number.isFinite(end) ? end : Number.isFinite(start) ? start : 0,
    });
  }

  return turns;
}

export function parseStoredSuggestions(value: unknown): Suggestion[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new BadRequestError("suggestions must be an array.");
  }
  if (value.length > MAX_STORED_SUGGESTIONS) {
    throw new BadRequestError(
      `At most ${MAX_STORED_SUGGESTIONS} suggestions can be stored.`,
    );
  }

  const suggestions: Suggestion[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const say =
      typeof record.say === "string" && record.say.trim()
        ? record.say.trim().slice(0, 600)
        : undefined;
    const sayTranslation =
      typeof record.sayTranslation === "string" && record.sayTranslation.trim()
        ? record.sayTranslation.trim().slice(0, 600)
        : undefined;
    const rawText =
      typeof record.text === "string" ? record.text.trim().slice(0, 600) : "";
    const text = rawText || say || "";
    if (!text) continue;

    const kind = SUGGESTION_KINDS.includes(record.kind as SuggestionKind)
      ? (record.kind as SuggestionKind)
      : "note";
    const title =
      typeof record.title === "string" && record.title.trim()
        ? record.title.trim().slice(0, 120)
        : "Suggestion";
    const anchor =
      typeof record.anchor === "string" && record.anchor.trim()
        ? record.anchor.trim().slice(0, 200)
        : undefined;
    const ref = Array.isArray(record.ref)
      ? record.ref
          .filter((entry): entry is string => typeof entry === "string")
          .map((entry) => entry.trim().slice(0, 160))
          .filter(Boolean)
          .slice(0, 5)
      : undefined;
    const source =
      typeof record.source === "string" && record.source.trim()
        ? record.source.trim().slice(0, 120)
        : undefined;

    suggestions.push({
      kind,
      title,
      text,
      ...(say ? { say } : {}),
      ...(sayTranslation ? { sayTranslation } : {}),
      ...(ref && ref.length > 0 ? { ref } : {}),
      ...(anchor ? { anchor } : {}),
      ...(source ? { source } : {}),
    });
  }
  return suggestions;
}

export function parseStoredSummary(value: unknown): MeetingSummary | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new BadRequestError("summary must be an object or null.");
  }

  const record = value as Record<string, unknown>;
  const list = (input: unknown): string[] =>
    Array.isArray(input)
      ? input
          .filter((entry): entry is string => typeof entry === "string")
          .map((entry) => entry.trim().slice(0, MAX_SUMMARY_ITEM_CHARS))
          .filter(Boolean)
          .slice(0, MAX_SUMMARY_ITEMS)
      : [];

  return {
    summary:
      typeof record.summary === "string"
        ? record.summary.trim().slice(0, MAX_SUMMARY_CHARS)
        : "",
    decisions: list(record.decisions),
    actions: list(record.actions),
    openQuestions: list(record.openQuestions ?? record.open_questions),
  };
}

export function parseStoredContext(value: unknown): ContextSession | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new BadRequestError("context must be an object or null.");
  }

  const record = value as Record<string, unknown>;
  const sessionID = parseSessionID(record.sessionID);
  const model = typeof record.model === "string" ? record.model.trim().slice(0, MAX_MODEL_CHARS) : "";
  if (!model) {
    throw new BadRequestError("context.model is missing or invalid.");
  }

  const rawDocuments = Array.isArray(record.documents)
    ? record.documents.slice(0, MAX_DOCUMENTS)
    : [];
  const documents: Array<{ name: string; chars: number }> = [];
  for (const entry of rawDocuments) {
    if (!entry || typeof entry !== "object") continue;
    const doc = entry as Record<string, unknown>;
    const name = typeof doc.name === "string" ? doc.name.trim().slice(0, 120) : "";
    if (!name) continue;
    const chars = Number(doc.chars);
    documents.push({
      name,
      chars: Number.isFinite(chars) && chars >= 0 ? Math.floor(chars) : 0,
    });
  }

  const rawChars = Number(record.chars);
  const chars =
    Number.isFinite(rawChars) && rawChars >= 0
      ? Math.floor(rawChars)
      : documents.reduce((total, document) => total + document.chars, 0);

  return { sessionID, model, documents, chars };
}

export function parseModelLabel(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new BadRequestError("model must be a string or null.");
  }
  const model = value.trim().slice(0, MAX_MODEL_CHARS);
  return model || null;
}

export function parseElapsed(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new BadRequestError("elapsed must be a non-negative number.");
  }
  return Math.min(value, MAX_ELAPSED_SECONDS);
}

export function parseLastSuggestedAt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new BadRequestError("lastSuggestedAt must be a timestamp or null.");
  }
  return Math.floor(value);
}
