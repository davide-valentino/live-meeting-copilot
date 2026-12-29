import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

import Database from "better-sqlite3";

import type {
  ContextDocument,
  ContextSession,
  LanguageCode,
  LiveTranslation,
  MeetingSession,
  MeetingSessionSummary,
  MeetingSummary,
  ReplyLanguageCode,
  SessionTurn,
  SourceLanguageCode,
  Suggestion,
  TitleSource,
} from "@/lib/meeting";
import {
  countWords,
  DEFAULT_REPLY_LANGUAGE,
  DEFAULT_SOURCE_LANGUAGE,
  DEFAULT_USER_LANGUAGE,
} from "@/lib/meeting";

type Db = Database.Database;

const SCHEMA_VERSION = 3;
const DEFAULT_LIST_LIMIT = 100;
const PREVIEW_CHARS = 140;

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Unique, readable placeholder used until the model names the meeting. */
export function provisionalSessionTitle(timestamp = Date.now()): string {
  const date = new Date(timestamp);
  const day = String(date.getDate()).padStart(2, "0");
  const month = MONTH_NAMES[date.getMonth()] ?? "Jan";
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(
    date.getSeconds(),
  )}`;
  return `Meeting · ${day} ${month}, ${time}`;
}

type SessionRow = {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  model: string | null;
  context_json: string | null;
  documents_json: string;
  turns_json: string;
  names_json: string;
  suggestions_json: string;
  translation_json: string | null;
  summary_json: string | null;
  last_suggested_at: number | null;
  elapsed: number;
  turn_count: number;
  word_count: number;
  document_count: number;
  has_summary: number;
  preview: string | null;
  title_source: string;
  title_generated_at: number | null;
  source_language: string;
  user_language: string;
  reply_language: string;
};

type SessionSummaryRow = Pick<
  SessionRow,
  | "id"
  | "title"
  | "created_at"
  | "updated_at"
  | "model"
  | "elapsed"
  | "turn_count"
  | "word_count"
  | "document_count"
  | "has_summary"
  | "preview"
  | "title_source"
  | "title_generated_at"
>;

export type SessionPatch = {
  title?: string;
  titleSource?: TitleSource;
  titleGeneratedAt?: number | null;
  documents?: ContextDocument[];
  turns?: SessionTurn[];
  names?: Record<number, string>;
  suggestions?: Suggestion[];
  translation?: LiveTranslation | null;
  summary?: MeetingSummary | null;
  context?: ContextSession | null;
  model?: string | null;
  elapsed?: number;
  lastSuggestedAt?: number | null;
  sourceLanguage?: SourceLanguageCode;
  userLanguage?: LanguageCode;
  replyLanguage?: ReplyLanguageCode;
};

export type SessionCreateInput = SessionPatch & {
  title?: string;
};

const globalForDb = globalThis as typeof globalThis & {
  __meetingCopilotDb?: Db;
};

function databasePath(): string {
  const override = process.env.COPILOT_DB_PATH?.trim();
  if (override === ":memory:") return override;
  if (override) {
    return isAbsolute(override) ? override : resolve(override);
  }

  const xdgDataHome = process.env.XDG_DATA_HOME?.trim();
  const dataDir = xdgDataHome
    ? join(xdgDataHome, "live-meeting-copilot")
    : join(homedir(), ".local", "share", "live-meeting-copilot");
  return join(dataDir, "sessions.db");
}

// Match OpenCode's local database permissions: only the current user can read
// or write the file and its WAL sidecars.
function restrictToOwner(filename: string): void {
  if (process.platform === "win32" || filename === ":memory:") return;

  if (!existsSync(filename)) {
    closeSync(openSync(filename, "a", 0o600));
  }
  for (const file of [filename, `${filename}-wal`, `${filename}-shm`]) {
    try {
      chmodSync(file, 0o600);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") throw error;
    }
  }
}

function migrate(db: Db): void {
  const current = db.pragma("user_version", { simple: true }) as number;
  if (current >= SCHEMA_VERSION) return;

  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      model TEXT,
      context_json TEXT,
      documents_json TEXT NOT NULL,
      turns_json TEXT NOT NULL,
      names_json TEXT NOT NULL,
      suggestions_json TEXT NOT NULL,
      translation_json TEXT,
      summary_json TEXT,
      last_suggested_at INTEGER,
      elapsed REAL NOT NULL DEFAULT 0,
      turn_count INTEGER NOT NULL DEFAULT 0,
      word_count INTEGER NOT NULL DEFAULT 0,
      document_count INTEGER NOT NULL DEFAULT 0,
      has_summary INTEGER NOT NULL DEFAULT 0,
      preview TEXT,
      title_source TEXT NOT NULL DEFAULT 'auto',
      title_generated_at INTEGER,
      source_language TEXT NOT NULL DEFAULT 'multi',
      user_language TEXT NOT NULL DEFAULT 'en',
      reply_language TEXT NOT NULL DEFAULT 'auto'
    );
  `);

  const columns = db
    .prepare("PRAGMA table_info(sessions)")
    .all() as Array<{ name: string }>;
  const names = new Set(columns.map((column) => column.name));
  if (!names.has("title_source")) {
    db.exec(
      "ALTER TABLE sessions ADD COLUMN title_source TEXT NOT NULL DEFAULT 'auto'",
    );
  }
  if (!names.has("title_generated_at")) {
    db.exec("ALTER TABLE sessions ADD COLUMN title_generated_at INTEGER");
  }
  if (!names.has("translation_json")) {
    db.exec("ALTER TABLE sessions ADD COLUMN translation_json TEXT");
  }
  if (!names.has("source_language")) {
    db.exec(
      "ALTER TABLE sessions ADD COLUMN source_language TEXT NOT NULL DEFAULT 'multi'",
    );
  }
  if (!names.has("user_language")) {
    db.exec(
      "ALTER TABLE sessions ADD COLUMN user_language TEXT NOT NULL DEFAULT 'en'",
    );
  }
  if (!names.has("reply_language")) {
    db.exec(
      "ALTER TABLE sessions ADD COLUMN reply_language TEXT NOT NULL DEFAULT 'auto'",
    );
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS sessions_updated_at_idx
      ON sessions (updated_at DESC, created_at DESC);
  `);
  db.pragma(`user_version = ${SCHEMA_VERSION}`);
}

function openDatabase(): Db {
  const filename = databasePath();
  if (filename !== ":memory:") {
    mkdirSync(dirname(filename), { recursive: true });
    restrictToOwner(filename);
  }

  const db = new Database(filename);
  // Same durability/concurrency profile as OpenCode's local database.
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");
  migrate(db);

  if (filename !== ":memory:") restrictToOwner(filename);
  return db;
}

function getDb(): Db {
  if (!globalForDb.__meetingCopilotDb) {
    globalForDb.__meetingCopilotDb = openDatabase();
  }
  return globalForDb.__meetingCopilotDb;
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toTitleSource(value: string): TitleSource {
  return value === "manual" ? "manual" : "auto";
}

function toSession(row: SessionRow): MeetingSession {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    model: row.model,
    context: parseJson<ContextSession | null>(row.context_json, null),
    documents: parseJson<ContextDocument[]>(row.documents_json, []),
    turns: parseJson<SessionTurn[]>(row.turns_json, []),
    names: parseJson<Record<number, string>>(row.names_json, {}),
    suggestions: parseJson<Suggestion[]>(row.suggestions_json, []),
    translation: parseJson<LiveTranslation | null>(row.translation_json, null),
    summary: parseJson<MeetingSummary | null>(row.summary_json, null),
    lastSuggestedAt: row.last_suggested_at,
    elapsed: row.elapsed,
    titleSource: toTitleSource(row.title_source),
    titleGeneratedAt: row.title_generated_at ?? null,
    sourceLanguage:
      (row.source_language as SourceLanguageCode) || DEFAULT_SOURCE_LANGUAGE,
    userLanguage: (row.user_language as LanguageCode) || DEFAULT_USER_LANGUAGE,
    replyLanguage:
      (row.reply_language as ReplyLanguageCode) || DEFAULT_REPLY_LANGUAGE,
  };
}

function toSummary(row: SessionSummaryRow): MeetingSessionSummary {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    elapsed: row.elapsed,
    model: row.model,
    turnCount: row.turn_count,
    wordCount: row.word_count,
    documentCount: row.document_count,
    hasSummary: row.has_summary === 1,
    preview: row.preview,
    titleSource: toTitleSource(row.title_source),
    titleGeneratedAt: row.title_generated_at ?? null,
  };
}

function previewFor(
  session: Pick<MeetingSession, "turns" | "documents">,
): string | null {
  for (let index = session.turns.length - 1; index >= 0; index -= 1) {
    const text = session.turns[index]?.text.trim();
    if (!text) continue;
    return text.length > PREVIEW_CHARS
      ? `${text.slice(0, PREVIEW_CHARS - 1)}…`
      : text;
  }
  const firstDocument = session.documents[0];
  if (firstDocument) {
    return `Brief: ${firstDocument.name}`.slice(0, PREVIEW_CHARS);
  }
  return null;
}

function derive(session: MeetingSession): {
  turnCount: number;
  wordCount: number;
  documentCount: number;
  hasSummary: number;
  preview: string | null;
} {
  return {
    turnCount: session.turns.length,
    wordCount: session.turns.reduce(
      (total, turn) => total + countWords(turn.text),
      0,
    ),
    documentCount: session.documents.length,
    hasSummary:
      session.summary && session.summary.summary.trim().length > 0 ? 1 : 0,
    preview: previewFor(session),
  };
}

export function summarizeSession(session: MeetingSession): MeetingSessionSummary {
  const derived = derive(session);
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    elapsed: session.elapsed,
    model: session.model,
    turnCount: derived.turnCount,
    wordCount: derived.wordCount,
    documentCount: derived.documentCount,
    hasSummary: derived.hasSummary === 1,
    preview: derived.preview,
    titleSource: session.titleSource,
    titleGeneratedAt: session.titleGeneratedAt,
  };
}

export function listSessions(limit = DEFAULT_LIST_LIMIT): MeetingSessionSummary[] {
  const rows = getDb()
    .prepare(
      `SELECT id, title, created_at, updated_at, model, elapsed,
              turn_count, word_count, document_count, has_summary, preview,
              title_source, title_generated_at
       FROM sessions
       ORDER BY updated_at DESC, created_at DESC
       LIMIT ?`,
    )
    .all(limit) as SessionSummaryRow[];
  return rows.map(toSummary);
}

export function getSession(id: string): MeetingSession | null {
  const row = getDb()
    .prepare("SELECT * FROM sessions WHERE id = ?")
    .get(id) as SessionRow | undefined;
  return row ? toSession(row) : null;
}

export function createSession(input: SessionCreateInput): {
  session: MeetingSession;
  summary: MeetingSessionSummary;
} {
  const now = Date.now();
  const id = `ms_${randomUUID()}`;
  const explicitTitle = input.title?.trim();
  let title = explicitTitle || provisionalSessionTitle(now);
  if (!explicitTitle) {
    const baseTitle = title;
    let suffix = 2;
    while (
      getDb()
        .prepare("SELECT 1 FROM sessions WHERE title = ? LIMIT 1")
        .get(title)
    ) {
      title = `${baseTitle} (${suffix++})`;
    }
  }
  const session: MeetingSession = {
    id,
    title,
    createdAt: now,
    updatedAt: now,
    model: input.model ?? null,
    context: input.context ?? null,
    documents: input.documents ?? [],
    turns: input.turns ?? [],
    names: input.names ?? {},
    suggestions: input.suggestions ?? [],
    translation: input.translation ?? null,
    summary: input.summary ?? null,
    lastSuggestedAt: input.lastSuggestedAt ?? null,
    elapsed: input.elapsed ?? 0,
    titleSource: input.titleSource ?? "auto",
    titleGeneratedAt: input.titleGeneratedAt ?? null,
    sourceLanguage: input.sourceLanguage ?? DEFAULT_SOURCE_LANGUAGE,
    userLanguage: input.userLanguage ?? DEFAULT_USER_LANGUAGE,
    replyLanguage: input.replyLanguage ?? DEFAULT_REPLY_LANGUAGE,
  };
  const derived = derive(session);

  getDb()
    .prepare(
      `INSERT INTO sessions (
        id, title, created_at, updated_at, model, context_json,
        documents_json, turns_json, names_json, suggestions_json,
        translation_json, summary_json, last_suggested_at, elapsed,
        turn_count, word_count, document_count, has_summary, preview,
        title_source, title_generated_at,
        source_language, user_language, reply_language
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      session.id,
      session.title,
      session.createdAt,
      session.updatedAt,
      session.model,
      session.context ? JSON.stringify(session.context) : null,
      JSON.stringify(session.documents),
      JSON.stringify(session.turns),
      JSON.stringify(session.names),
      JSON.stringify(session.suggestions),
      session.translation ? JSON.stringify(session.translation) : null,
      session.summary ? JSON.stringify(session.summary) : null,
      session.lastSuggestedAt,
      session.elapsed,
      derived.turnCount,
      derived.wordCount,
      derived.documentCount,
      derived.hasSummary,
      derived.preview,
      session.titleSource,
      session.titleGeneratedAt,
      session.sourceLanguage,
      session.userLanguage,
      session.replyLanguage,
    );

  return { session, summary: summarizeSession(session) };
}

export function updateSession(
  id: string,
  patch: SessionPatch,
): MeetingSession | null {
  const existing = getSession(id);
  if (!existing) return null;

  const updated: MeetingSession = {
    ...existing,
    updatedAt: Date.now(),
    title: patch.title ?? existing.title,
    titleSource: patch.titleSource ?? existing.titleSource,
    titleGeneratedAt:
      patch.titleGeneratedAt !== undefined
        ? patch.titleGeneratedAt
        : existing.titleGeneratedAt,
    documents: patch.documents ?? existing.documents,
    turns: patch.turns ?? existing.turns,
    names: patch.names ?? existing.names,
    suggestions: patch.suggestions ?? existing.suggestions,
    translation:
      patch.translation !== undefined ? patch.translation : existing.translation,
    summary: patch.summary !== undefined ? patch.summary : existing.summary,
    context: patch.context !== undefined ? patch.context : existing.context,
    model: patch.model !== undefined ? patch.model : existing.model,
    elapsed: patch.elapsed ?? existing.elapsed,
    lastSuggestedAt:
      patch.lastSuggestedAt !== undefined
        ? patch.lastSuggestedAt
        : existing.lastSuggestedAt,
    sourceLanguage: patch.sourceLanguage ?? existing.sourceLanguage,
    userLanguage: patch.userLanguage ?? existing.userLanguage,
    replyLanguage: patch.replyLanguage ?? existing.replyLanguage,
  };
  const derived = derive(updated);

  getDb()
    .prepare(
      `UPDATE sessions SET
        title = ?, updated_at = ?, model = ?, context_json = ?,
        documents_json = ?, turns_json = ?, names_json = ?,
        suggestions_json = ?, translation_json = ?, summary_json = ?,
        last_suggested_at = ?, elapsed = ?, turn_count = ?, word_count = ?,
        document_count = ?, has_summary = ?, preview = ?,
        title_source = ?, title_generated_at = ?,
        source_language = ?, user_language = ?, reply_language = ?
       WHERE id = ?`,
    )
    .run(
      updated.title,
      updated.updatedAt,
      updated.model,
      updated.context ? JSON.stringify(updated.context) : null,
      JSON.stringify(updated.documents),
      JSON.stringify(updated.turns),
      JSON.stringify(updated.names),
      JSON.stringify(updated.suggestions),
      updated.translation ? JSON.stringify(updated.translation) : null,
      updated.summary ? JSON.stringify(updated.summary) : null,
      updated.lastSuggestedAt,
      updated.elapsed,
      derived.turnCount,
      derived.wordCount,
      derived.documentCount,
      derived.hasSummary,
      derived.preview,
      updated.titleSource,
      updated.titleGeneratedAt,
      updated.sourceLanguage,
      updated.userLanguage,
      updated.replyLanguage,
      id,
    );

  return updated;
}

export function deleteSession(id: string): boolean {
  const result = getDb()
    .prepare("DELETE FROM sessions WHERE id = ?")
    .run(id);
  return result.changes > 0;
}
