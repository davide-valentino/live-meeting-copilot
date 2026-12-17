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

export type Suggestion = {
  kind: SuggestionKind;
  title: string;
  text: string;
  say?: string;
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
  summary: MeetingSummary | null;
  lastSuggestedAt: number | null;
  elapsed: number;
  titleSource: TitleSource;
  titleGeneratedAt: number | null;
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
