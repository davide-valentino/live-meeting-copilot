import type { ContextDocument, TranscriptTurn } from "@/lib/meeting";

export class BadRequestError extends Error {}

const MAX_DOCUMENTS = 8;
const MAX_DOC_CHARS = 50_000;
const MAX_CONTEXT_CHARS = 120_000;
const MAX_TURNS = 150;
const MAX_TURN_CHARS = 2_000;
const MAX_TRANSCRIPT_CHARS = 30_000;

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
