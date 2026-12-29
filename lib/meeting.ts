export type ContextDocument = {
  id: string;
  name: string;
  text: string;
};

export type TranscriptTurn = {
  speaker: number;
  text: string;
  start: number;
  end: number;
};

export type SessionTurn = TranscriptTurn & {
  id: string;
};

export type SuggestionKind =
  | "answer"
  | "question"
  | "talking_point"
  | "risk"
  | "action"
  | "fact"
  | "note";

export const SUGGESTION_KINDS: SuggestionKind[] = [
  "answer",
  "question",
  "talking_point",
  "risk",
  "action",
  "fact",
  "note",
];

export type LanguageCode =
  | "en"
  | "id"
  | "es"
  | "fr"
  | "de"
  | "it"
  | "pt"
  | "ja"
  | "ko"
  | "zh";

export type SourceLanguageCode = "multi" | LanguageCode;
export type ReplyLanguageCode = "auto" | LanguageCode;

export type LanguageOption<T extends string = string> = {
  code: T;
  label: string;
};

export const SPECIFIC_LANGUAGE_OPTIONS: LanguageOption<LanguageCode>[] = [
  { code: "en", label: "English" },
  { code: "id", label: "Bahasa Indonesia" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "it", label: "Italian" },
  { code: "pt", label: "Portuguese" },
  { code: "ja", label: "Japanese" },
  { code: "ko", label: "Korean" },
  { code: "zh", label: "Chinese" },
];

export const SOURCE_LANGUAGE_OPTIONS: LanguageOption<SourceLanguageCode>[] = [
  { code: "multi", label: "Auto-detect" },
  ...SPECIFIC_LANGUAGE_OPTIONS,
];

export const REPLY_LANGUAGE_OPTIONS: LanguageOption<ReplyLanguageCode>[] = [
  { code: "auto", label: "Match speaker" },
  ...SPECIFIC_LANGUAGE_OPTIONS,
];

export const DEFAULT_SOURCE_LANGUAGE: SourceLanguageCode = "multi";
export const DEFAULT_USER_LANGUAGE: LanguageCode = "en";
export const DEFAULT_REPLY_LANGUAGE: ReplyLanguageCode = "auto";

export function languageLabel(code: string): string {
  if (code === "multi") return "Auto-detect";
  if (code === "auto") return "Match speaker";
  return (
    SPECIFIC_LANGUAGE_OPTIONS.find((item) => item.code === code)?.label ?? code
  );
}

export function isBilingualConfig(
  sourceLanguage: SourceLanguageCode,
  userLanguage: LanguageCode,
  replyLanguage: ReplyLanguageCode,
): boolean {
  if (sourceLanguage === "multi") return true;
  if (sourceLanguage !== userLanguage) return true;
  if (replyLanguage !== "auto" && replyLanguage !== userLanguage) return true;
  return false;
}

export type LiveTranslation = {
  text: string;
  detectedLanguage?: string;
};

export type Suggestion = {
  kind: SuggestionKind;
  title: string;
  text: string;
  say?: string;
  sayTranslation?: string;
  ref?: string[];
  anchor?: string;
  source?: string;
};

export type MeetingSummary = {
  summary: string;
  decisions: string[];
  actions: string[];
  openQuestions: string[];
};

export type ContextSession = {
  sessionID: string;
  model: string;
  documents: Array<{ name: string; chars: number }>;
  chars: number;
};

export type TitleSource = "auto" | "manual";

export type MeetingSession = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  model: string | null;
  context: ContextSession | null;
  documents: ContextDocument[];
  turns: SessionTurn[];
  names: Record<number, string>;
  suggestions: Suggestion[];
  translation: LiveTranslation | null;
  summary: MeetingSummary | null;
  lastSuggestedAt: number | null;
  elapsed: number;
  titleSource: TitleSource;
  titleGeneratedAt: number | null;
  sourceLanguage: SourceLanguageCode;
  userLanguage: LanguageCode;
  replyLanguage: ReplyLanguageCode;
};

export type MeetingSessionSummary = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  elapsed: number;
  model: string | null;
  turnCount: number;
  wordCount: number;
  documentCount: number;
  hasSummary: boolean;
  preview: string | null;
  titleSource: TitleSource;
  titleGeneratedAt: number | null;
};

export const SUGGESTION_KIND_LABELS: Record<SuggestionKind, string> = {
  answer: "Answer",
  question: "Ask",
  talking_point: "Talking point",
  risk: "Risk",
  action: "Action",
  fact: "Fact",
  note: "Note",
};

export function countWords(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

export function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}
