"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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
  TranscriptTurn,
} from "@/lib/meeting";
import {
  countWords,
  DEFAULT_REPLY_LANGUAGE,
  DEFAULT_SOURCE_LANGUAGE,
  DEFAULT_USER_LANGUAGE,
  formatClock,
  REPLY_LANGUAGE_OPTIONS,
  SOURCE_LANGUAGE_OPTIONS,
  SPECIFIC_LANGUAGE_OPTIONS,
} from "@/lib/meeting";
import ContextPanel from "./components/ContextPanel";
import SessionsPanel from "./components/SessionsPanel";
import SuggestionsPanel from "./components/SuggestionsPanel";

const PALETTE = [
  "#13ef93",
  "#5b9dff",
  "#ffb454",
  "#ff6b9d",
  "#a78bfa",
  "#4dd6d6",
  "#f97316",
  "#e879f9",
];

const STORAGE_KEY = "meeting-copilot-documents";
const CURRENT_SESSION_KEY = "meeting-copilot-current-session";
const MAX_DOCUMENTS = 8;
const MAX_DOC_CHARS = 50_000;
const MAX_CONTEXT_CHARS = 120_000;
const SAVE_DEBOUNCE_MS = 600;

type Turn = SessionTurn;

type SaveSnapshot = {
  documents: ContextDocument[];
  turns: Turn[];
  names: Record<number, string>;
  suggestions: Suggestion[];
  translation: LiveTranslation | null;
  summary: MeetingSummary | null;
  context: ContextSession | null;
  model: string | null;
  lastSuggestedAt: number | null;
  elapsed: number;
  sourceLanguage: SourceLanguageCode;
  userLanguage: LanguageCode;
  replyLanguage: ReplyLanguageCode;
};

type SaveFieldKey = keyof SaveSnapshot;
type SnapshotFields = Record<SaveFieldKey, string>;

const SAVE_FIELD_KEYS: SaveFieldKey[] = [
  "documents",
  "turns",
  "names",
  "suggestions",
  "translation",
  "summary",
  "context",
  "model",
  "lastSuggestedAt",
  "elapsed",
  "sourceLanguage",
  "userLanguage",
  "replyLanguage",
];

function normalizeSnapshot(snapshot: SaveSnapshot): SaveSnapshot {
  return {
    ...snapshot,
    elapsed: Math.round(Math.max(0, snapshot.elapsed) * 10) / 10,
  };
}

function snapshotFields(snapshot: SaveSnapshot): SnapshotFields {
  const normalized = normalizeSnapshot(snapshot);
  return {
    documents: JSON.stringify(normalized.documents),
    turns: JSON.stringify(normalized.turns),
    names: JSON.stringify(normalized.names),
    suggestions: JSON.stringify(normalized.suggestions),
    translation: JSON.stringify(normalized.translation),
    summary: JSON.stringify(normalized.summary),
    context: JSON.stringify(normalized.context),
    model: JSON.stringify(normalized.model),
    lastSuggestedAt: JSON.stringify(normalized.lastSuggestedAt),
    elapsed: String(normalized.elapsed),
    sourceLanguage: normalized.sourceLanguage,
    userLanguage: normalized.userLanguage,
    replyLanguage: normalized.replyLanguage,
  };
}

type DeepgramWord = {
  word: string;
  punctuated_word?: string;
  start: number;
  end: number;
  confidence: number;
  speaker?: number;
};

type DeepgramResult = {
  type: "Results";
  is_final?: boolean;
  speech_final?: boolean;
  start: number;
  duration: number;
  channel: {
    alternatives: Array<{
      transcript: string;
      confidence: number;
      words: DeepgramWord[];
    }>;
  };
};

type Status = "idle" | "connecting" | "live" | "stopping" | "error";
type ContextStatus = "idle" | "loading" | "ready" | "error";
type SuggestStatus = "idle" | "loading" | "ready" | "error";
type SummaryStatus = "idle" | "loading" | "ready" | "error";

function runsFromWords(words: DeepgramWord[]) {
  const runs: TranscriptTurn[] = [];

  for (const word of words) {
    const speaker = typeof word.speaker === "number" ? word.speaker : 0;
    const text = word.punctuated_word || word.word;
    const last = runs[runs.length - 1];

    if (last && last.speaker === speaker) {
      last.text = `${last.text} ${text}`;
      last.end = word.end;
    } else {
      runs.push({ speaker, text, start: word.start, end: word.end });
    }
  }

  return runs;
}

function speakerColor(speaker: number): string {
  return PALETTE[speaker % PALETTE.length];
}

function docSignature(documents: ContextDocument[]): string {
  return documents.map((document) => `${document.id}:${document.text.length}`).join("|");
}

export default function Home() {
  const [status, setStatus] = useState<Status>("idle");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [interim, setInterim] = useState<TranscriptTurn[]>([]);
  const [names, setNames] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);

  const [documents, setDocuments] = useState<ContextDocument[]>([]);
  const [context, setContext] = useState<ContextSession | null>(null);
  const [contextStatus, setContextStatus] = useState<ContextStatus>("idle");
  const [contextError, setContextError] = useState<string | null>(null);
  const [loadedSignature, setLoadedSignature] = useState<string | null>(null);
  const [modelLabel, setModelLabel] = useState<string | null>(null);
  const [openCodeOk, setOpenCodeOk] = useState<boolean | null>(null);

  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [translation, setTranslation] = useState<LiveTranslation | null>(null);
  const [sourceLanguage, setSourceLanguage] = useState<SourceLanguageCode>(
    DEFAULT_SOURCE_LANGUAGE,
  );
  const [userLanguage, setUserLanguage] = useState<LanguageCode>(
    DEFAULT_USER_LANGUAGE,
  );
  const [replyLanguage, setReplyLanguage] = useState<ReplyLanguageCode>(
    DEFAULT_REPLY_LANGUAGE,
  );
  const [suggestStatus, setSuggestStatus] = useState<SuggestStatus>("idle");
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [suggestionNote, setSuggestionNote] = useState<string | null>(null);
  const [lastSuggestedAt, setLastSuggestedAt] = useState<number | null>(null);
  const [autoSuggest, setAutoSuggest] = useState(true);

  const [summary, setSummary] = useState<MeetingSummary | null>(null);
  const [summaryStatus, setSummaryStatus] = useState<SummaryStatus>("idle");
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<MeetingSessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [openingSessionId, setOpeningSessionId] = useState<string | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const workletRef = useRef<AudioWorkletNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);
  const keepAliveRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef(0);
  const turnIdRef = useRef(0);
  const stoppingRef = useRef(false);
  const finalSignaturesRef = useRef<string[]>([]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  const turnsRef = useRef<Turn[]>([]);
  const namesRef = useRef<Record<number, string>>({});
  const documentsRef = useRef<ContextDocument[]>([]);
  const contextRef = useRef<ContextSession | null>(null);
  const suggestionsRef = useRef<Suggestion[]>([]);
  const translationRef = useRef<LiveTranslation | null>(null);
  const sourceLanguageRef = useRef<SourceLanguageCode>(DEFAULT_SOURCE_LANGUAGE);
  const userLanguageRef = useRef<LanguageCode>(DEFAULT_USER_LANGUAGE);
  const replyLanguageRef = useRef<ReplyLanguageCode>(DEFAULT_REPLY_LANGUAGE);
  const summaryRef = useRef<MeetingSummary | null>(null);
  const lastSuggestedAtRef = useRef<number | null>(null);
  const modelLabelRef = useRef<string | null>(null);
  const loadedSignatureRef = useRef<string | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const sessionTitleRef = useRef<string | null>(null);
  const titleSourceRef = useRef<TitleSource>("auto");
  const autoTitleEligibleRef = useRef(false);
  const autoTitleAttemptedRef = useRef<string | null>(null);
  const autoTitleInFlightRef = useRef<string | null>(null);
  const baseElapsedRef = useRef(0);
  const savedFieldsRef = useRef<Partial<SnapshotFields>>({});
  const saveTimerRef = useRef<number | null>(null);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const suggestingRef = useRef(false);
  const lastSuggestedWordsRef = useRef(0);

  useEffect(() => {
    turnsRef.current = turns;
  }, [turns]);

  useEffect(() => {
    namesRef.current = names;
  }, [names]);

  useEffect(() => {
    documentsRef.current = documents;
  }, [documents]);

  useEffect(() => {
    contextRef.current = context;
  }, [context]);

  useEffect(() => {
    suggestionsRef.current = suggestions;
  }, [suggestions]);

  useEffect(() => {
    translationRef.current = translation;
  }, [translation]);

  useEffect(() => {
    sourceLanguageRef.current = sourceLanguage;
  }, [sourceLanguage]);

  useEffect(() => {
    userLanguageRef.current = userLanguage;
  }, [userLanguage]);

  useEffect(() => {
    replyLanguageRef.current = replyLanguage;
  }, [replyLanguage]);

  useEffect(() => {
    summaryRef.current = summary;
  }, [summary]);

  useEffect(() => {
    lastSuggestedAtRef.current = lastSuggestedAt;
  }, [lastSuggestedAt]);

  useEffect(() => {
    modelLabelRef.current = modelLabel;
  }, [modelLabel]);

  useEffect(() => {
    loadedSignatureRef.current = loadedSignature;
  }, [loadedSignature]);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const restored = parsed
        .filter(
          (item): item is ContextDocument =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as ContextDocument).id === "string" &&
            typeof (item as ContextDocument).name === "string" &&
            typeof (item as ContextDocument).text === "string",
        )
        .slice(0, MAX_DOCUMENTS);
      if (restored.length > 0) setDocuments(restored);
    } catch {
      // Ignore malformed local state.
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(documents));
    } catch {
      // Storage can be full; the app still works for this session.
    }
  }, [documents]);

  useEffect(() => {
    let cancelled = false;

    fetch("/api/opencode")
      .then(async (response) => {
        const payload = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          model?: string;
        };
        if (cancelled) return;
        setOpenCodeOk(payload.ok === true);
        if (payload.model) {
          setModelLabel((previous) => previous ?? payload.model ?? null);
        }
      })
      .catch(() => {
        if (!cancelled) setOpenCodeOk(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const currentElapsed = useCallback((): number => {
    if (startedAtRef.current > 0) {
      return (
        baseElapsedRef.current +
        Math.max(0, (Date.now() - startedAtRef.current) / 1000)
      );
    }
    return baseElapsedRef.current;
  }, []);

  const upsertSessionSummary = useCallback(
    (summary: MeetingSessionSummary) => {
      setSessions((previousList) => {
        const existing = previousList.find((item) => item.id === summary.id);
        const incoming =
          existing && existing.updatedAt > summary.updatedAt
            ? {
                ...summary,
                title: existing.title,
                titleSource: existing.titleSource,
                titleGeneratedAt: existing.titleGeneratedAt,
              }
            : summary;
        const next = previousList.filter((item) => item.id !== incoming.id);
        next.push(incoming);
        next.sort(
          (a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt,
        );
        return next;
      });
    },
    [],
  );

  const persistSnapshot = useCallback(
    async (overrides?: { elapsed?: number }): Promise<void> => {
      const id = sessionIdRef.current;
      if (!id) return;

      const snapshot = normalizeSnapshot({
        documents: documentsRef.current,
        turns: turnsRef.current,
        names: namesRef.current,
        suggestions: suggestionsRef.current,
        translation: translationRef.current,
        summary: summaryRef.current,
        context: contextRef.current,
        model: modelLabelRef.current,
        lastSuggestedAt: lastSuggestedAtRef.current,
        elapsed: overrides?.elapsed ?? currentElapsed(),
        sourceLanguage: sourceLanguageRef.current,
        userLanguage: userLanguageRef.current,
        replyLanguage: replyLanguageRef.current,
      });
      const fields = snapshotFields(snapshot);
      const previous = savedFieldsRef.current;
      const patch: Partial<Record<SaveFieldKey, unknown>> = {};
      const nextSaved: Partial<SnapshotFields> = { ...previous };

      for (const key of SAVE_FIELD_KEYS) {
        if (previous[key] !== fields[key]) {
          patch[key] = snapshot[key];
          nextSaved[key] = fields[key];
        }
      }
      if (Object.keys(patch).length === 0) return;

      try {
        const response = await fetch(
          `/api/sessions/${encodeURIComponent(id)}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
          },
        );
        const payload = (await response.json().catch(() => ({}))) as {
          summary?: MeetingSessionSummary;
          error?: string;
        };

        if (!response.ok) {
          throw new Error(
            payload.error || "Could not save the meeting session.",
          );
        }
        if (sessionIdRef.current !== id) return;

        savedFieldsRef.current = nextSaved;
        setSaveError(null);

        if (payload.summary) {
          upsertSessionSummary(payload.summary);
        }
      } catch (cause) {
        if (sessionIdRef.current === id) {
          setSaveError(
            cause instanceof Error
              ? cause.message
              : "Could not save the meeting session.",
          );
        }
      }
    },
    [currentElapsed, upsertSessionSummary],
  );

  const enqueueSave = useCallback(
    (overrides?: { elapsed?: number }): Promise<void> => {
      saveChainRef.current = saveChainRef.current
        .then(() => persistSnapshot(overrides))
        .catch(() => undefined);
      return saveChainRef.current;
    },
    [persistSnapshot],
  );

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const scheduleSave = useCallback(() => {
    clearSaveTimer();
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void enqueueSave();
    }, SAVE_DEBOUNCE_MS);
  }, [clearSaveTimer, enqueueSave]);

  const flushSave = useCallback(
    async (overrides?: { elapsed?: number }): Promise<void> => {
      clearSaveTimer();
      await enqueueSave(overrides);
    },
    [clearSaveTimer, enqueueSave],
  );

  const resetWorkspace = useCallback(() => {
    clearSaveTimer();
    sessionIdRef.current = null;
    setSessionId(null);
    sessionTitleRef.current = null;
    titleSourceRef.current = "auto";
    autoTitleEligibleRef.current = false;
    autoTitleAttemptedRef.current = null;
    autoTitleInFlightRef.current = null;
    try {
      window.localStorage.setItem(CURRENT_SESSION_KEY, "");
    } catch {
      // Ignore local storage failures.
    }

    turnsRef.current = [];
    setTurns([]);
    namesRef.current = {};
    setNames({});
    contextRef.current = null;
    setContext(null);
    loadedSignatureRef.current = null;
    setLoadedSignature(null);
    setContextStatus("idle");
    setContextError(null);
    suggestionsRef.current = [];
    setSuggestions([]);
    translationRef.current = null;
    setTranslation(null);
    setSuggestStatus("idle");
    setSuggestError(null);
    setSuggestionNote(null);
    lastSuggestedAtRef.current = null;
    setLastSuggestedAt(null);
    summaryRef.current = null;
    setSummary(null);
    setSummaryStatus("idle");
    setSummaryError(null);
    setError(null);
    setInterim([]);
    baseElapsedRef.current = 0;
    startedAtRef.current = 0;
    setElapsed(0);
    turnIdRef.current = 0;
    finalSignaturesRef.current = [];
    lastSuggestedWordsRef.current = 0;
    stoppingRef.current = false;
    savedFieldsRef.current = {};
    setSaveError(null);
    setStatus("idle");
  }, [clearSaveTimer]);

  const openSession = useCallback(
    async (id: string): Promise<void> => {
      setOpeningSessionId(id);
      setSessionsError(null);

      try {
        if (sessionIdRef.current) {
          await flushSave();
        }
        clearSaveTimer();

        const response = await fetch(
          `/api/sessions/${encodeURIComponent(id)}`,
          { cache: "no-store" },
        );
        const payload = (await response.json().catch(() => ({}))) as {
          session?: MeetingSession;
          error?: string;
        };

        if (!response.ok) {
          if (response.status === 404) {
            setSessions((previous) =>
              previous.filter((item) => item.id !== id),
            );
          }
          throw new Error(payload.error || "Could not open the saved session.");
        }
        const session = payload.session;
        if (!session) {
          throw new Error("The saved session is missing data.");
        }

        clearSaveTimer();
        sessionIdRef.current = session.id;
        setSessionId(session.id);
        sessionTitleRef.current = session.title;
        titleSourceRef.current = session.titleSource;
        autoTitleEligibleRef.current =
          session.titleSource === "auto" && session.titleGeneratedAt === null;
        autoTitleAttemptedRef.current = null;
        autoTitleInFlightRef.current = null;
        try {
          window.localStorage.setItem(CURRENT_SESSION_KEY, session.id);
        } catch {
          // Ignore local storage failures.
        }

        documentsRef.current = session.documents;
        setDocuments(session.documents);
        turnsRef.current = session.turns;
        setTurns(session.turns);
        let nextTurnId = 0;
        for (const turn of session.turns) {
          const match = /^turn-(\d+)$/.exec(turn.id);
          if (match) nextTurnId = Math.max(nextTurnId, Number(match[1]) + 1);
        }
        turnIdRef.current = Math.max(turnIdRef.current, nextTurnId);

        namesRef.current = session.names;
        setNames(session.names);
        contextRef.current = session.context;
        setContext(session.context);
        const signature = session.context
          ? docSignature(session.documents)
          : null;
        loadedSignatureRef.current = signature;
        setLoadedSignature(signature);
        setContextStatus(session.context ? "ready" : "idle");
        setContextError(null);

        const model = session.model ?? session.context?.model ?? null;
        modelLabelRef.current = model;
        setModelLabel(model);

        suggestionsRef.current = session.suggestions;
        setSuggestions(session.suggestions);
        translationRef.current = session.translation ?? null;
        setTranslation(session.translation ?? null);
        sourceLanguageRef.current = session.sourceLanguage;
        setSourceLanguage(session.sourceLanguage);
        userLanguageRef.current = session.userLanguage;
        setUserLanguage(session.userLanguage);
        replyLanguageRef.current = session.replyLanguage;
        setReplyLanguage(session.replyLanguage);
        setSuggestStatus(
          session.suggestions.length > 0 || session.translation
            ? "ready"
            : "idle",
        );
        setSuggestError(null);
        setSuggestionNote(null);
        lastSuggestedAtRef.current = session.lastSuggestedAt;
        setLastSuggestedAt(session.lastSuggestedAt);

        summaryRef.current = session.summary;
        setSummary(session.summary);
        setSummaryStatus(session.summary ? "ready" : "idle");
        setSummaryError(null);

        baseElapsedRef.current = session.elapsed;
        startedAtRef.current = 0;
        setElapsed(session.elapsed);
        setError(null);
        setInterim([]);
        setSaveError(null);
        lastSuggestedWordsRef.current = session.turns.reduce(
          (total, turn) => total + countWords(turn.text),
          0,
        );
        finalSignaturesRef.current = [];
        stoppingRef.current = false;
        setStatus("idle");

        savedFieldsRef.current = snapshotFields({
          documents: session.documents,
          turns: session.turns,
          names: session.names,
          suggestions: session.suggestions,
          translation: session.translation ?? null,
          summary: session.summary,
          context: session.context,
          model,
          lastSuggestedAt: session.lastSuggestedAt,
          elapsed: session.elapsed,
          sourceLanguage: session.sourceLanguage,
          userLanguage: session.userLanguage,
          replyLanguage: session.replyLanguage,
        });
      } catch (cause) {
        setSessionsError(
          cause instanceof Error
            ? cause.message
            : "Could not open the saved session.",
        );
      } finally {
        setOpeningSessionId(null);
      }
    },
    [clearSaveTimer, flushSave],
  );

  const startNewSession = useCallback(async () => {
    if (sessionIdRef.current) {
      await flushSave();
    }
    resetWorkspace();
    setSessionsError(null);
  }, [flushSave, resetWorkspace]);

  const handleDeleteSession = useCallback(
    async (id: string) => {
      const confirmed = window.confirm(
        "Delete this saved session? Its transcript and notes are removed from this app; the OpenCode session stays in OpenCode history.",
      );
      if (!confirmed) return;

      setSessionsError(null);
      try {
        const response = await fetch(
          `/api/sessions/${encodeURIComponent(id)}`,
          { method: "DELETE" },
        );
        const payload = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        if (!response.ok) {
          throw new Error(
            payload.error || "Could not delete the saved session.",
          );
        }

        setSessions((previous) => previous.filter((item) => item.id !== id));
        if (sessionIdRef.current === id) {
          resetWorkspace();
        } else {
          try {
            if (window.localStorage.getItem(CURRENT_SESSION_KEY) === id) {
              window.localStorage.removeItem(CURRENT_SESSION_KEY);
            }
          } catch {
            // Ignore local storage failures.
          }
        }
      } catch (cause) {
        setSessionsError(
          cause instanceof Error
            ? cause.message
            : "Could not delete the saved session.",
        );
      }
    },
    [resetWorkspace],
  );

  const requestSessionTitle = useCallback(
    async (
      id: string,
      options: {
        turns?: Turn[];
        names?: Record<number, string>;
        userLanguage?: LanguageCode;
        force?: boolean;
        silent?: boolean;
      } = {},
    ): Promise<boolean> => {
      if (!options.silent) setSessionsError(null);
      try {
        const body: Record<string, unknown> = {};
        if (options.turns && options.turns.length > 0) {
          body.turns = options.turns;
          if (options.names) body.names = options.names;
        }
        if (options.userLanguage) body.userLanguage = options.userLanguage;
        if (options.force) body.force = true;

        const response = await fetch(
          `/api/sessions/${encodeURIComponent(id)}/title`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
        );
        const payload = (await response.json().catch(() => ({}))) as {
          summary?: MeetingSessionSummary;
          skipped?: boolean;
          error?: string;
        };
        if (!response.ok) {
          throw new Error(
            payload.error || "Could not generate a session title.",
          );
        }

        if (id === sessionIdRef.current && payload.skipped) {
          autoTitleEligibleRef.current = false;
        }
        if (payload.summary) {
          const summaryRow = payload.summary;
          upsertSessionSummary(summaryRow);
          if (sessionIdRef.current === summaryRow.id) {
            sessionTitleRef.current = summaryRow.title;
            titleSourceRef.current = summaryRow.titleSource;
            autoTitleEligibleRef.current =
              summaryRow.titleSource === "auto" &&
              summaryRow.titleGeneratedAt === null;
          }
        }
        return true;
      } catch (cause) {
        if (!options.silent) {
          setSessionsError(
            cause instanceof Error
              ? cause.message
              : "Could not generate a session title.",
          );
        }
        return false;
      }
    },
    [upsertSessionSummary],
  );

  const triggerAutoTitle = useCallback(
    (requireSignal: boolean): void => {
      const id = sessionIdRef.current;
      if (!id || !autoTitleEligibleRef.current) return;
      if (
        autoTitleAttemptedRef.current === id ||
        autoTitleInFlightRef.current === id
      ) {
        return;
      }

      const currentTurns = turnsRef.current;
      if (currentTurns.length === 0) return;
      if (requireSignal) {
        const words = currentTurns.reduce(
          (total, turn) => total + countWords(turn.text),
          0,
        );
        if (words < 25) return;
      }

      autoTitleAttemptedRef.current = id;
      autoTitleInFlightRef.current = id;
      void requestSessionTitle(id, {
        turns: currentTurns.slice(0, 20),
        names: namesRef.current,
        userLanguage: userLanguageRef.current,
        silent: true,
      }).finally(() => {
        if (autoTitleInFlightRef.current === id) {
          autoTitleInFlightRef.current = null;
        }
      });
    },
    [requestSessionTitle],
  );

  const handleRenameSession = useCallback(
    async (id: string, title: string): Promise<boolean> => {
      const clean = title.trim();
      if (!clean) return false;
      setSessionsError(null);
      try {
        const response = await fetch(
          `/api/sessions/${encodeURIComponent(id)}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: clean }),
          },
        );
        const payload = (await response.json().catch(() => ({}))) as {
          summary?: MeetingSessionSummary;
          error?: string;
        };
        if (!response.ok) {
          throw new Error(payload.error || "Could not rename the session.");
        }
        if (payload.summary) {
          const summaryRow = payload.summary;
          upsertSessionSummary(summaryRow);
          if (sessionIdRef.current === id) {
            sessionTitleRef.current = summaryRow.title;
            titleSourceRef.current = summaryRow.titleSource;
            autoTitleEligibleRef.current =
              summaryRow.titleSource === "auto" &&
              summaryRow.titleGeneratedAt === null;
          }
        }
        return true;
      } catch (cause) {
        setSessionsError(
          cause instanceof Error
            ? cause.message
            : "Could not rename the session.",
        );
        return false;
      }
    },
    [upsertSessionSummary],
  );

  const handleAutoNameSession = useCallback(
    async (id: string): Promise<boolean> => {
      const options: {
        turns?: Turn[];
        names?: Record<number, string>;
        userLanguage?: LanguageCode;
        force: boolean;
      } = { force: true };
      if (id === sessionIdRef.current) {
        options.userLanguage = userLanguageRef.current;
        if (turnsRef.current.length > 0) {
          options.turns = turnsRef.current.slice(0, 20);
          options.names = namesRef.current;
        }
      }
      return requestSessionTitle(id, options);
    },
    [requestSessionTitle],
  );

  useEffect(() => {
    let cancelled = false;
    setSessionsLoading(true);

    fetch("/api/sessions", { cache: "no-store" })
      .then(async (response) => {
        const payload = (await response.json().catch(() => ({}))) as {
          sessions?: MeetingSessionSummary[];
          error?: string;
        };
        if (!response.ok) {
          throw new Error(
            payload.error || "Could not load saved sessions.",
          );
        }
        return Array.isArray(payload.sessions) ? payload.sessions : [];
      })
      .then(async (list) => {
        if (cancelled) return;
        setSessions(list);

        let stored: string | null = null;
        try {
          stored = window.localStorage.getItem(CURRENT_SESSION_KEY);
        } catch {
          // Ignore local storage failures.
        }
        if (stored === "") return;

        const target = stored
          ? list.find((item) => item.id === stored) ?? list[0]
          : list[0];
        if (target && !cancelled) {
          await openSession(target.id);
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setSessionsError(
            cause instanceof Error
              ? cause.message
              : "Could not load saved sessions.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setSessionsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [openSession]);

  useEffect(() => {
    if (!sessionId || openingSessionId) return;

    const fields = snapshotFields({
      documents,
      turns,
      names,
      suggestions,
      translation,
      summary,
      context,
      model: modelLabel,
      lastSuggestedAt,
      elapsed: currentElapsed(),
      sourceLanguage,
      userLanguage,
      replyLanguage,
    });
    const previous = savedFieldsRef.current;
    const changed = SAVE_FIELD_KEYS.some((key) => previous[key] !== fields[key]);
    if (changed) scheduleSave();
  }, [
    sessionId,
    openingSessionId,
    documents,
    turns,
    names,
    suggestions,
    translation,
    summary,
    context,
    modelLabel,
    lastSuggestedAt,
    sourceLanguage,
    userLanguage,
    replyLanguage,
    currentElapsed,
    scheduleSave,
  ]);

  useEffect(() => {
    return () => {
      clearSaveTimer();
    };
  }, [clearSaveTimer]);

  const speakers = useMemo(() => {
    const seen = new Set<number>();
    for (const turn of turns) seen.add(turn.speaker);
    for (const run of interim) seen.add(run.speaker);
    return Array.from(seen).sort((a, b) => a - b);
  }, [turns, interim]);

  const wordCount = useMemo(
    () => turns.reduce((total, turn) => total + countWords(turn.text), 0),
    [turns],
  );

  const displayName = useCallback(
    (speaker: number) => names[speaker]?.trim() || `Speaker ${speaker}`,
    [names],
  );

  const contextDirty =
    context !== null && loadedSignature !== docSignature(documents);
  const canSuggest = contextStatus === "ready" && turns.length > 0;
  const canWrapUp = contextStatus === "ready" && turns.length >= 2;

  const cleanupAudio = useCallback(async () => {
    if (keepAliveRef.current !== null) {
      window.clearInterval(keepAliveRef.current);
      keepAliveRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }

    workletRef.current?.port.close();
    workletRef.current?.disconnect();
    workletRef.current = null;

    sourceRef.current?.disconnect();
    sourceRef.current = null;

    silentGainRef.current?.disconnect();
    silentGainRef.current = null;

    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;

    if (audioContextRef.current && audioContextRef.current.state !== "closed") {
      await audioContextRef.current.close().catch(() => undefined);
    }
    audioContextRef.current = null;
  }, []);

  const appendFinalRuns = useCallback((runs: TranscriptTurn[]) => {
    setTurns((previous) => {
      const next = [...previous];

      for (const run of runs) {
        const last = next[next.length - 1];

        if (last && last.speaker === run.speaker && run.start - last.end < 1.5) {
          next[next.length - 1] = {
            ...last,
            text: `${last.text} ${run.text}`.replace(/\s+/g, " ").trim(),
            end: run.end,
          };
        } else {
          next.push({ ...run, id: `turn-${turnIdRef.current++}` });
        }
      }

      return next;
    });
  }, []);

  const handleResult = useCallback(
    (message: DeepgramResult) => {
      const alternative = message.channel?.alternatives?.[0];
      if (!alternative || alternative.words.length === 0) return;

      const runs = runsFromWords(alternative.words);
      if (runs.length === 0) return;

      if (!message.is_final) {
        setInterim(runs);
        return;
      }

      const signature = `${message.start.toFixed(2)}:${alternative.transcript}`;
      if (finalSignaturesRef.current.includes(signature)) return;
      finalSignaturesRef.current.push(signature);
      if (finalSignaturesRef.current.length > 20) {
        finalSignaturesRef.current.shift();
      }

      appendFinalRuns(runs);
      setInterim([]);
    },
    [appendFinalRuns],
  );

  const prepareContext = useCallback(async (docs: ContextDocument[]) => {
    setContextStatus("loading");
    setContextError(null);
    setSuggestError(null);

    try {
      const response = await fetch("/api/context", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          documents: docs,
          title: sessionTitleRef.current ?? undefined,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as
        | ContextSession
        | { error?: string };

      if (!response.ok) {
        throw new Error(
          "error" in payload && payload.error
            ? payload.error
            : "Could not prepare the meeting context.",
        );
      }

      const session = payload as ContextSession;
      contextRef.current = session;
      setContext(session);
      const signature = docSignature(docs);
      loadedSignatureRef.current = signature;
      setLoadedSignature(signature);
      setContextStatus("ready");
      modelLabelRef.current = session.model;
      setModelLabel(session.model);
      setOpenCodeOk(true);
      suggestionsRef.current = [];
      setSuggestions([]);
      translationRef.current = null;
      setTranslation(null);
      setSuggestStatus("idle");
      summaryRef.current = null;
      setSummary(null);
      setSummaryStatus("idle");
      setSummaryError(null);
      setSuggestionNote(null);
      lastSuggestedAtRef.current = null;
      setLastSuggestedAt(null);
      lastSuggestedWordsRef.current = 0;
    } catch (cause) {
      contextRef.current = null;
      setContext(null);
      loadedSignatureRef.current = null;
      setLoadedSignature(null);
      setContextStatus("error");
      setContextError(
        cause instanceof Error ? cause.message : "Could not prepare context.",
      );
      setOpenCodeOk(false);
    }
  }, []);

  const requestSuggestions = useCallback(async (force = false) => {
    const session = contextRef.current;
    const currentTurns = turnsRef.current;

    if (!session) {
      if (force) setSuggestError("Prepare the meeting context first.");
      return;
    }
    if (currentTurns.length === 0) {
      if (force) setSuggestionNote("No transcript yet. Start listening first.");
      return;
    }
    if (suggestingRef.current) return;

    const currentWords = currentTurns.reduce(
      (total, turn) => total + countWords(turn.text),
      0,
    );

    if (!force && currentWords - lastSuggestedWordsRef.current < 20) return;

    suggestingRef.current = true;
    setSuggestStatus("loading");
    setSuggestError(null);

    try {
      const response = await fetch("/api/suggestions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionID: session.sessionID,
          turns: currentTurns,
          names: namesRef.current,
          max: 3,
          sourceLanguage: sourceLanguageRef.current,
          userLanguage: userLanguageRef.current,
          replyLanguage: replyLanguageRef.current,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        suggestions?: Suggestion[];
        translation?: LiveTranslation | null;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(payload.error || "Could not generate suggestions.");
      }

      const next = Array.isArray(payload.suggestions) ? payload.suggestions : [];
      const nextTranslation = payload.translation ?? null;

      if (nextTranslation !== null) {
        setTranslation(nextTranslation);
      } else {
        setTranslation(null);
      }

      if (next.length > 0) {
        setSuggestions(next);
        setSuggestionNote(null);
        lastSuggestedWordsRef.current = currentWords;
        setLastSuggestedAt(Date.now());
      } else if (nextTranslation) {
        setSuggestions([]);
        setSuggestionNote("No reply suggestions needed right now.");
        lastSuggestedWordsRef.current = currentWords;
        setLastSuggestedAt(Date.now());
      } else {
        setSuggestionNote(
          "No useful suggestion right now. Keep talking or ask again.",
        );
      }
      setSuggestStatus("ready");
    } catch (cause) {
      setSuggestStatus("error");
      setSuggestError(
        cause instanceof Error ? cause.message : "Could not generate suggestions.",
      );
    } finally {
      suggestingRef.current = false;
    }
  }, []);

  const requestSummary = useCallback(async () => {
    const session = contextRef.current;
    const currentTurns = turnsRef.current;

    if (!session || currentTurns.length < 2) return;

    setSummaryStatus("loading");
    setSummaryError(null);

    try {
      const response = await fetch("/api/summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionID: session.sessionID,
          turns: currentTurns,
          names: namesRef.current,
          userLanguage: userLanguageRef.current,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as
        | (MeetingSummary & { error?: string })
        | { error?: string };

      if (!response.ok) {
        throw new Error(
          "error" in payload && payload.error
            ? payload.error
            : "Could not build a wrap-up.",
        );
      }

      setSummary(payload as MeetingSummary);
      setSummaryStatus("ready");

      const activeId = sessionIdRef.current;
      if (
        activeId &&
        titleSourceRef.current === "auto" &&
        currentTurns.length > 0 &&
        autoTitleInFlightRef.current !== activeId
      ) {
        autoTitleInFlightRef.current = activeId;
        void requestSessionTitle(activeId, {
          turns: currentTurns.slice(0, 20),
          names: namesRef.current,
          userLanguage: userLanguageRef.current,
          force: true,
          silent: true,
        }).finally(() => {
          if (autoTitleInFlightRef.current === activeId) {
            autoTitleInFlightRef.current = null;
          }
        });
      }
    } catch (cause) {
      setSummaryStatus("error");
      setSummaryError(
        cause instanceof Error ? cause.message : "Could not build a wrap-up.",
      );
    }
  }, [requestSessionTitle]);

  const freezeElapsed = useCallback((): number => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (startedAtRef.current > 0) {
      const finalElapsed =
        baseElapsedRef.current +
        Math.max(0, (Date.now() - startedAtRef.current) / 1000);
      baseElapsedRef.current = finalElapsed;
      startedAtRef.current = 0;
      setElapsed(finalElapsed);
      return finalElapsed;
    }
    return baseElapsedRef.current;
  }, []);

  const ensureSession = useCallback(async (): Promise<string> => {
    if (sessionIdRef.current) return sessionIdRef.current;

    const docs = documentsRef.current;
    const context = contextRef.current;
    const model = modelLabelRef.current ?? context?.model ?? null;
    const elapsed = Math.round(Math.max(0, currentElapsed()) * 10) / 10;
    const snapshot = {
      documents: docs,
      turns: turnsRef.current,
      names: namesRef.current,
      suggestions: suggestionsRef.current,
      translation: translationRef.current,
      summary: summaryRef.current,
      context,
      model,
      lastSuggestedAt: lastSuggestedAtRef.current,
      elapsed,
      sourceLanguage: sourceLanguageRef.current,
      userLanguage: userLanguageRef.current,
      replyLanguage: replyLanguageRef.current,
    };

    const response = await fetch("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(snapshot),
    });
    const payload = (await response.json().catch(() => ({}))) as {
      session?: MeetingSession;
      summary?: MeetingSessionSummary;
      error?: string;
    };
    if (!response.ok) {
      throw new Error(payload.error || "Could not create the meeting session.");
    }
    const created = payload.session;
    const summaryRow = payload.summary;
    if (!created || !summaryRow) {
      throw new Error("The session store returned an incomplete response.");
    }

    sessionIdRef.current = created.id;
    setSessionId(created.id);
    sessionTitleRef.current = created.title;
    titleSourceRef.current = created.titleSource;
    autoTitleEligibleRef.current =
      created.titleSource === "auto" && created.titleGeneratedAt === null;
    autoTitleAttemptedRef.current = null;
    autoTitleInFlightRef.current = null;
    upsertSessionSummary(summaryRow);
    try {
      window.localStorage.setItem(CURRENT_SESSION_KEY, created.id);
    } catch {
      // Ignore local storage failures.
    }
    savedFieldsRef.current = snapshotFields(snapshot);
    setSaveError(null);
    return created.id;
  }, [currentElapsed, upsertSessionSummary]);

  const stop = useCallback(async () => {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    setStatus("stopping");

    const socket = wsRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "Finalize" }));
      await new Promise((resolve) => window.setTimeout(resolve, 450));
      socket.send(JSON.stringify({ type: "CloseStream" }));
      await new Promise((resolve) => window.setTimeout(resolve, 200));
      socket.close(1000, "client stop");
    }

    wsRef.current = null;
    await cleanupAudio();
    const finalElapsed = freezeElapsed();
    await flushSave({ elapsed: finalElapsed });
    triggerAutoTitle(false);
    setInterim([]);
    setStatus("idle");
    stoppingRef.current = false;
  }, [cleanupAudio, flushSave, freezeElapsed, triggerAutoTitle]);

  const start = useCallback(async () => {
    if (status === "connecting" || status === "live" || status === "stopping") {
      return;
    }

    setError(null);
    setInterim([]);
    setStatus("connecting");
    setSuggestError(null);
    setSummaryError(null);
    setContextError(null);
    finalSignaturesRef.current = [];
    stoppingRef.current = false;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      const audioContext = new AudioContext();
      audioContextRef.current = audioContext;
      await audioContext.resume();
      await audioContext.audioWorklet.addModule("/pcm-worklet.js");

      const source = audioContext.createMediaStreamSource(stream);
      sourceRef.current = source;

      const worklet = new AudioWorkletNode(audioContext, "pcm-processor");
      workletRef.current = worklet;

      const silentGain = audioContext.createGain();
      silentGain.gain.value = 0;
      silentGainRef.current = silentGain;

      source.connect(worklet);
      worklet.connect(silentGain);
      silentGain.connect(audioContext.destination);

      const tokenResponse = await fetch("/api/token", {
        method: "POST",
        cache: "no-store",
      });
      const tokenPayload = await tokenResponse.json().catch(() => ({}));

      if (!tokenResponse.ok || !tokenPayload.access_token) {
        throw new Error(
          tokenPayload.error || "Could not obtain a Deepgram token.",
        );
      }

      await ensureSession();

      const sampleRate = Math.round(audioContext.sampleRate);
      const scheme = tokenPayload.scheme === "token" ? "token" : "bearer";
      const params = new URLSearchParams({
        model: "nova-3",
        language: sourceLanguageRef.current,
        diarize_model: "latest",
        interim_results: "true",
        utterance_end_ms: "1000",
        vad_events: "true",
        endpointing: "300",
        smart_format: "true",
        punctuate: "true",
        encoding: "linear16",
        sample_rate: String(sampleRate),
        channels: "1",
      });

      const socket = new WebSocket(
        `wss://api.deepgram.com/v1/listen?${params.toString()}`,
        [scheme, tokenPayload.access_token],
      );
      socket.binaryType = "arraybuffer";
      wsRef.current = socket;

      socket.onopen = () => {
        startedAtRef.current = Date.now();
        setStatus("live");
        setElapsed(baseElapsedRef.current);

        timerRef.current = window.setInterval(() => {
          setElapsed(
            baseElapsedRef.current +
              (Date.now() - startedAtRef.current) / 1000,
          );
        }, 500);

        keepAliveRef.current = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "KeepAlive" }));
          }
        }, 5000);

        const docs = documentsRef.current;
        const existingContext = contextRef.current;
        if (
          !existingContext ||
          loadedSignatureRef.current !== docSignature(docs)
        ) {
          void prepareContext(docs);
        }
      };

      socket.onmessage = (event) => {
        if (typeof event.data !== "string") return;

        let message: Record<string, unknown>;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }

        if (message.type === "Results") {
          handleResult(message as unknown as DeepgramResult);
        } else if (message.type === "UtteranceEnd") {
          setInterim([]);
        } else if (message.type === "Error") {
          setError(
            typeof message.description === "string"
              ? message.description
              : "Deepgram returned an error.",
          );
        }
      };

      socket.onerror = () => {
        setError(
          "WebSocket error. Check the token permissions, network, and browser console.",
        );
      };

      socket.onclose = (event) => {
        wsRef.current = null;
        void cleanupAudio();
        const finalElapsed = freezeElapsed();
        void flushSave({ elapsed: finalElapsed });
        triggerAutoTitle(false);
        setInterim([]);

        if (stoppingRef.current) {
          setStatus("idle");
          return;
        }

        if (event.code === 1000) {
          setStatus("idle");
        } else {
          setStatus("error");
          setError(
            `Connection closed (${event.code})${
              event.reason ? `: ${event.reason}` : ""
            }`,
          );
        }
      };

      worklet.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (socket.readyState !== WebSocket.OPEN) return;
        if (socket.bufferedAmount > 1_000_000) return;
        socket.send(event.data);
      };
    } catch (cause) {
      await cleanupAudio();
      const finalElapsed = freezeElapsed();
      if (sessionIdRef.current) {
        await flushSave({ elapsed: finalElapsed });
      }
      setStatus("error");
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not start the microphone stream.",
      );
    }
  }, [
    cleanupAudio,
    ensureSession,
    flushSave,
    freezeElapsed,
    handleResult,
    prepareContext,
    status,
    triggerAutoTitle,
  ]);

  useEffect(() => {
    return () => {
      stoppingRef.current = true;
      wsRef.current?.close();
      void cleanupAudio();
    };
  }, [cleanupAudio]);

  useEffect(() => {
    if (!status || status !== "live" || !autoSuggest) return;
    if (contextStatus !== "ready") return;

    const timer = window.setInterval(() => {
      if (suggestingRef.current) return;
      const words = turnsRef.current.reduce(
        (total, turn) => total + countWords(turn.text),
        0,
      );
      if (words - lastSuggestedWordsRef.current < 25) return;
      void requestSuggestions();
    }, 10_000);

    return () => window.clearInterval(timer);
  }, [status, autoSuggest, contextStatus, requestSuggestions]);

  useEffect(() => {
    if (status !== "live" || !sessionId || turns.length === 0) return;
    triggerAutoTitle(true);
  }, [status, sessionId, turns, triggerAutoTitle]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;

    if (stickToBottomRef.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [turns, interim]);

  const onTranscriptScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    stickToBottomRef.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < 160;
  };

  const copyTranscript = async () => {
    const lines = turns.map(
      (turn) =>
        `[${formatClock(turn.start)}] ${displayName(turn.speaker)}: ${turn.text}`,
    );
    await navigator.clipboard.writeText(lines.join("\n"));
  };

  const addFiles = useCallback(async (files: File[]) => {
    const next = [...documentsRef.current];
    let added = 0;
    let notice: string | null = null;

    for (const file of files) {
      if (next.length >= MAX_DOCUMENTS) {
        notice = `At most ${MAX_DOCUMENTS} context documents.`;
        break;
      }
      if (!/\.(txt|md|markdown|csv|json)$/i.test(file.name)) {
        notice = `Unsupported file: ${file.name}. Use .txt, .md, .csv, or .json.`;
        continue;
      }
      if (file.size > 1_000_000) {
        notice = `${file.name} is too large. Keep files under 1 MB.`;
        continue;
      }

      const text = (await file.text()).replace(/^\uFEFF/, "");
      if (!text.trim()) {
        notice = `${file.name} is empty.`;
        continue;
      }
      if (text.length > MAX_DOC_CHARS) {
        notice = `${file.name} has ${text.length.toLocaleString()} chars; the limit is ${MAX_DOC_CHARS.toLocaleString()}.`;
        continue;
      }

      const total =
        next.reduce((sum, document) => sum + document.text.length, 0) +
        text.length;
      if (total > MAX_CONTEXT_CHARS) {
        notice = `Context would exceed ${MAX_CONTEXT_CHARS.toLocaleString()} characters.`;
        break;
      }

      let name = file.name;
      let suffix = 2;
      while (next.some((document) => document.name === name)) {
        name = `${file.name} (${suffix++})`;
      }

      next.push({
        id: crypto.randomUUID(),
        name,
        text,
      });
      added += 1;
    }

    if (added > 0) {
      setDocuments(next);
      setContextError(notice);
    } else if (notice) {
      setContextError(notice);
    }
  }, []);

  const addPaste = useCallback((name: string, text: string) => {
    const clean = text.replace(/^\uFEFF/, "");
    if (!clean.trim()) return;

    if (documentsRef.current.length >= MAX_DOCUMENTS) {
      setContextError(`At most ${MAX_DOCUMENTS} context documents.`);
      return;
    }
    if (clean.length > MAX_DOC_CHARS) {
      setContextError(
        `That note has ${clean.length.toLocaleString()} chars; the limit is ${MAX_DOC_CHARS.toLocaleString()}.`,
      );
      return;
    }

    const total =
      documentsRef.current.reduce(
        (sum, document) => sum + document.text.length,
        0,
      ) + clean.length;
    if (total > MAX_CONTEXT_CHARS) {
      setContextError(
        `Context would exceed ${MAX_CONTEXT_CHARS.toLocaleString()} characters.`,
      );
      return;
    }

    let finalName = name.trim() || `Pasted note ${documentsRef.current.length + 1}`;
    let suffix = 2;
    while (
      documentsRef.current.some((document) => document.name === finalName)
    ) {
      finalName = `${name.trim() || "Pasted note"} (${suffix++})`;
    }

    setDocuments((previous) => [
      ...previous,
      { id: crypto.randomUUID(), name: finalName, text: clean },
    ]);
    setContextError(null);
  }, []);

  const removeDocument = useCallback((id: string) => {
    setDocuments((previous) =>
      previous.filter((document) => document.id !== id),
    );
  }, []);

  const clearDocuments = useCallback(() => {
    setDocuments([]);
    setContextError(null);
  }, []);

  const isBusy = status === "connecting" || status === "stopping";
  const isLive = status === "live";

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            MC
          </div>
          <div>
            <h1>Live Meeting Copilot</h1>
            <p>Speaker-labelled transcript + OpenCode meeting suggestions</p>
          </div>
        </div>

        <div className="topbar-actions">
          <div className={`status status-${status}`}>
            <span className="dot" />
            {status === "idle" && "Idle"}
            {status === "connecting" && "Connecting"}
            {status === "live" && "Live"}
            {status === "stopping" && "Finishing"}
            {status === "error" && "Error"}
          </div>
          <div className="timer">{formatClock(elapsed)}</div>
          <button
            type="button"
            className={isLive ? "button button-stop" : "button"}
            onClick={isLive ? stop : start}
            disabled={isBusy}
          >
            {isLive
              ? "Stop"
              : isBusy
                ? "Please wait"
                : turns.length > 0
                  ? "Resume listening"
                  : "Start listening"}
          </button>
        </div>
      </header>

      {error && (
        <div className="error-banner" role="alert">
          <strong>Something went wrong.</strong>
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}

      <section className="panel language-bar" aria-label="Language settings">
        <div className="language-control">
          <label htmlFor="source-language">Listening</label>
          <select
            id="source-language"
            value={sourceLanguage}
            onChange={(event) =>
              setSourceLanguage(event.target.value as SourceLanguageCode)
            }
            disabled={isLive || isBusy}
            title="Applies when starting the audio stream"
          >
            {SOURCE_LANGUAGE_OPTIONS.map((option) => (
              <option key={option.code} value={option.code}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className="language-control">
          <label htmlFor="user-language">Your language</label>
          <select
            id="user-language"
            value={userLanguage}
            onChange={(event) =>
              setUserLanguage(event.target.value as LanguageCode)
            }
          >
            {SPECIFIC_LANGUAGE_OPTIONS.map((option) => (
              <option key={option.code} value={option.code}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className="language-control">
          <label htmlFor="reply-language">Reply in</label>
          <select
            id="reply-language"
            value={replyLanguage}
            onChange={(event) =>
              setReplyLanguage(event.target.value as ReplyLanguageCode)
            }
          >
            {REPLY_LANGUAGE_OPTIONS.map((option) => (
              <option key={option.code} value={option.code}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </section>

      <div className="workspace">
        <aside className="left-column">
          <SessionsPanel
            sessions={sessions}
            activeId={sessionId}
            activeOpenCodeId={context?.sessionID ?? null}
            loading={sessionsLoading}
            openingId={openingSessionId}
            error={sessionsError}
            saveError={saveError}
            disabled={
              status === "connecting" ||
              status === "live" ||
              status === "stopping" ||
              sessionsLoading ||
              openingSessionId !== null
            }
            onOpen={(id) => void openSession(id)}
            onNew={() => void startNewSession()}
            onDelete={(id) => void handleDeleteSession(id)}
            onRename={handleRenameSession}
            onAutoName={handleAutoNameSession}
          />

          <ContextPanel
            documents={documents}
            onAddFiles={(files) => void addFiles(files)}
            onAddPaste={addPaste}
            onRemove={removeDocument}
            onClear={clearDocuments}
            context={context}
            status={contextStatus}
            error={contextError}
            dirty={contextDirty}
            onReload={() => void prepareContext(documentsRef.current)}
            disabled={isBusy || contextStatus === "loading"}
            model={modelLabel}
            openCodeOk={openCodeOk}
          />

          <section className="panel speakers-panel">
            <div className="panel-head">
              <h2>Speakers</h2>
              <span className="muted">Rename to identify</span>
            </div>

            <div className="speaker-list">
              {speakers.length === 0 && (
                <p className="muted small">
                  Deepgram assigns anonymous speaker IDs starting at 0. They are
                  stable only for this connection.
                </p>
              )}

              {speakers.map((speaker) => {
                const color = speakerColor(speaker);
                const count = turns.filter(
                  (turn) => turn.speaker === speaker,
                ).length;

                return (
                  <div
                    key={speaker}
                    className="speaker-row"
                    style={{ "--speaker": color } as React.CSSProperties}
                  >
                    <span className="speaker-dot" />
                    <div className="speaker-edit">
                      <input
                        value={names[speaker] ?? ""}
                        placeholder={`Speaker ${speaker}`}
                        onChange={(event) =>
                          setNames((previous) => ({
                            ...previous,
                            [speaker]: event.target.value,
                          }))
                        }
                        aria-label={`Name for speaker ${speaker}`}
                      />
                      <span>
                        id {speaker} / {count}{" "}
                        {count === 1 ? "segment" : "segments"}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </aside>

        <SuggestionsPanel
          suggestions={suggestions}
          translation={translation}
          sourceLanguage={sourceLanguage}
          userLanguage={userLanguage}
          replyLanguage={replyLanguage}
          status={suggestStatus}
          error={suggestError}
          note={suggestionNote}
          lastSuggestedAt={lastSuggestedAt}
          autoSuggest={autoSuggest}
          onToggleAuto={() => setAutoSuggest((value) => !value)}
          onSuggest={() => void requestSuggestions(true)}
          disabled={!canSuggest || suggestStatus === "loading"}
          summary={summary}
          summaryStatus={summaryStatus}
          summaryError={summaryError}
          onWrapUp={() => void requestSummary()}
          canWrapUp={canWrapUp}
        />

        <aside className="right-column">
          <section className="panel transcript-panel">
            <div className="panel-head">
              <div>
                <h2>Transcript</h2>
                <span className="muted">
                  {turns.length === 0 && !isLive
                    ? "Results appear here"
                    : `${turns.length} ${turns.length === 1 ? "turn" : "turns"}`}
                </span>
              </div>
              <button
                type="button"
                className="ghost-button"
                onClick={copyTranscript}
                disabled={turns.length === 0}
              >
                Copy
              </button>
            </div>

            <div
              className="transcript"
              ref={scrollRef}
              onScroll={onTranscriptScroll}
            >
              {turns.length === 0 && interim.length === 0 && (
                <div className="empty-state">
                  <div className="empty-icon" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </div>
                  <h3>Ready when the meeting starts</h3>
                  <p>
                    Add a brief on the left, press{" "}
                    <strong>Start listening</strong>, and the transcript and
                    suggestions will build in real time.
                  </p>
                  <p className="hint">
                    Two or more people on one microphone works. Headphones
                    reduce crosstalk and improve speaker separation.
                  </p>
                </div>
              )}

              {turns.map((turn) => (
                <article
                  key={turn.id}
                  className="turn"
                  style={
                    {
                      "--speaker": speakerColor(turn.speaker),
                    } as React.CSSProperties
                  }
                >
                  <div className="turn-meta">
                    <span className="speaker-pill">
                      {displayName(turn.speaker)}
                    </span>
                    <span className="timestamp">{formatClock(turn.start)}</span>
                  </div>
                  <p className="turn-text">{turn.text}</p>
                </article>
              ))}

              {interim.length > 0 && (
                <div className="interim">
                  {interim.map((run, index) => (
                    <p
                      key={`${run.speaker}-${index}`}
                      style={
                        {
                          "--speaker": speakerColor(run.speaker),
                        } as React.CSSProperties
                      }
                    >
                      <span className="speaker-pill">
                        {displayName(run.speaker)}
                      </span>
                      <span className="interim-text">{run.text}</span>
                      <span className="caret" aria-hidden="true" />
                    </p>
                  ))}
                </div>
              )}
            </div>

            <div className="panel-foot">
              <span>
                {wordCount} {wordCount === 1 ? "word" : "words"}
              </span>
              <span>
                {speakers.length}{" "}
                {speakers.length === 1 ? "speaker" : "speakers"}
              </span>
              <span>
                {contextStatus === "ready"
                  ? "context ready"
                  : contextStatus === "loading"
                    ? "preparing context"
                    : contextStatus === "error"
                      ? "context error"
                      : "no context"}
              </span>
            </div>
          </section>
        </aside>
      </div>

      <footer className="footer">
        <span>
          Audio goes to Deepgram with a short-lived token. Briefs and
          transcripts go to your local OpenCode server and its configured model.
          Sessions are saved locally in SQLite on this machine.
        </span>
        <a
          href="https://developers.deepgram.com/docs/diarization"
          target="_blank"
          rel="noreferrer"
        >
          Diarization docs
        </a>
      </footer>
    </main>
  );
}
