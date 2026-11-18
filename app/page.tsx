"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  ContextDocument,
  ContextSession,
  MeetingSummary,
  Suggestion,
  TranscriptTurn,
} from "@/lib/meeting";
import { countWords, formatClock } from "@/lib/meeting";
import ContextPanel from "./components/ContextPanel";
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
const MAX_DOCUMENTS = 8;
const MAX_DOC_CHARS = 50_000;
const MAX_CONTEXT_CHARS = 120_000;

type Turn = TranscriptTurn & { id: string };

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
  const [suggestStatus, setSuggestStatus] = useState<SuggestStatus>("idle");
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [suggestionNote, setSuggestionNote] = useState<string | null>(null);
  const [lastSuggestedAt, setLastSuggestedAt] = useState<number | null>(null);
  const [autoSuggest, setAutoSuggest] = useState(true);

  const [summary, setSummary] = useState<MeetingSummary | null>(null);
  const [summaryStatus, setSummaryStatus] = useState<SummaryStatus>("idle");
  const [summaryError, setSummaryError] = useState<string | null>(null);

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
        if (payload.model) setModelLabel(payload.model);
      })
      .catch(() => {
        if (!cancelled) setOpenCodeOk(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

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
          title: docs[0]?.name ? `Meeting: ${docs[0].name}` : undefined,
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
      setContext(session);
      setLoadedSignature(docSignature(docs));
      setContextStatus("ready");
      setModelLabel(session.model);
      setOpenCodeOk(true);
      setSuggestions([]);
      setSummary(null);
      setSuggestionNote(null);
      setLastSuggestedAt(null);
      lastSuggestedWordsRef.current = 0;
    } catch (cause) {
      setContext(null);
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
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        suggestions?: Suggestion[];
        error?: string;
      };

      if (!response.ok) {
        throw new Error(payload.error || "Could not generate suggestions.");
      }

      const next = Array.isArray(payload.suggestions) ? payload.suggestions : [];

      if (next.length > 0) {
        setSuggestions(next);
        setSuggestionNote(null);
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
    } catch (cause) {
      setSummaryStatus("error");
      setSummaryError(
        cause instanceof Error ? cause.message : "Could not build a wrap-up.",
      );
    }
  }, []);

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
    setInterim([]);
    setStatus("idle");
    stoppingRef.current = false;
  }, [cleanupAudio]);

  const start = useCallback(async () => {
    if (status === "connecting" || status === "live" || status === "stopping") {
      return;
    }

    setError(null);
    setTurns([]);
    setInterim([]);
    setNames({});
    setElapsed(0);
    setStatus("connecting");
    setSuggestions([]);
    setSuggestStatus("idle");
    setSuggestError(null);
    setSuggestionNote(null);
    setLastSuggestedAt(null);
    setSummary(null);
    setSummaryStatus("idle");
    setSummaryError(null);
    setContext(null);
    setLoadedSignature(null);
    setContextStatus("idle");
    setContextError(null);
    finalSignaturesRef.current = [];
    lastSuggestedWordsRef.current = 0;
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

      const sampleRate = Math.round(audioContext.sampleRate);
      const scheme = tokenPayload.scheme === "token" ? "token" : "bearer";
      const params = new URLSearchParams({
        model: "nova-3",
        language: "en",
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
        setElapsed(0);

        timerRef.current = window.setInterval(() => {
          setElapsed((Date.now() - startedAtRef.current) / 1000);
        }, 500);

        keepAliveRef.current = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "KeepAlive" }));
          }
        }, 5000);

        void prepareContext(documentsRef.current);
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
      setStatus("error");
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not start the microphone stream.",
      );
    }
  }, [cleanupAudio, handleResult, prepareContext, status]);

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
            {isLive ? "Stop" : isBusy ? "Please wait" : "Start listening"}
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

      <div className="workspace">
        <aside className="left-column">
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
                  Add a brief on the left, press <strong>Start listening</strong>
                  , and the transcript and suggestions will build in real time.
                </p>
                <p className="hint">
                  Two or more people on one microphone works. Headphones reduce
                  crosstalk and improve speaker separation.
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

        <aside className="right-column">
          <SuggestionsPanel
            suggestions={suggestions}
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
        </aside>
      </div>

      <footer className="footer">
        <span>
          Audio goes to Deepgram with a short-lived token. Briefs and
          transcripts go to your local OpenCode server and its configured model.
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
