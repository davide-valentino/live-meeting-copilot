import { mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { OpenCode } from "@opencode/client";
import {
  Service,
  fallback as serviceFile,
  headers as serviceHeaders,
  type Endpoint,
} from "@opencode/client/service";

import type {
  ContextDocument,
  LanguageCode,
  LiveTranslation,
  MeetingSummary,
  ReplyLanguageCode,
  SourceLanguageCode,
  Suggestion,
  SuggestionKind,
  TranscriptTurn,
} from "@/lib/meeting";
import {
  countWords,
  DEFAULT_REPLY_LANGUAGE,
  DEFAULT_SOURCE_LANGUAGE,
  DEFAULT_USER_LANGUAGE,
  formatClock,
  isBilingualConfig,
  languageLabel,
  SUGGESTION_KINDS,
} from "@/lib/meeting";

type Client = ReturnType<typeof OpenCode.make>;

type ModelRef = {
  id: string;
  providerID: string;
  variant?: string;
};

type ResolvedModel = {
  ref: ModelRef;
  label: string;
};

const LOCATION =
  process.env.OPENCODE_LOCATION?.trim() ||
  join(tmpdir(), "opencode-meeting-copilot");

const MAX_DOC_CHARS = 20_000;
const MAX_CONTEXT_CHARS = 60_000;
const MAX_TRANSCRIPT_CHARS = 12_000;
const SESSION_TIMEOUT_MS = 120_000;
const GENERATE_TIMEOUT_MS = 60_000;

// No tools are needed for meeting suggestions. Deny anything that could
// touch the workspace or block on an interactive form.
const SESSION_PERMISSIONS = [
  { action: "*", resource: "*", effect: "allow" as const },
  { action: "shell", resource: "*", effect: "deny" as const },
  { action: "edit", resource: "*", effect: "deny" as const },
  { action: "write", resource: "*", effect: "deny" as const },
  { action: "question", resource: "*", effect: "deny" as const },
];

let clientPromise: Promise<Client> | null = null;
let modelPromise: Promise<ResolvedModel> | null = null;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function basicAuth(password: string): string {
  return `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
}

const SERVICE_PROBE_TIMEOUT_MS = 2_000;

// Next.js patches global fetch in route handlers and can serve stale cached GET
// responses. Service health probes are GETs, so probe explicitly with no-store.
const uncachedFetch: typeof fetch = (input, init) =>
  fetch(input, { ...init, cache: "no-store" });

async function discoverRegisteredService(): Promise<Endpoint | null> {
  let raw: string;
  try {
    raw = readFileSync(serviceFile(), "utf8");
  } catch {
    return null;
  }

  try {
    const info = JSON.parse(raw) as {
      url?: unknown;
      pid?: unknown;
      version?: unknown;
      password?: unknown;
    };
    if (typeof info.url !== "string" || typeof info.pid !== "number") {
      return null;
    }
    const endpoint: Endpoint = {
      url: info.url,
      auth:
        typeof info.password === "string" && info.password
          ? { type: "basic", username: "opencode", password: info.password }
          : undefined,
    };
    const response = await uncachedFetch(new URL("/api/info", info.url), {
      headers: serviceHeaders(endpoint),
      signal: AbortSignal.timeout(SERVICE_PROBE_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json().catch(() => null)) as {
      pid?: unknown;
      version?: unknown;
    } | null;
    if (!body || body.pid !== info.pid) return null;
    if (typeof info.version === "string" && body.version !== info.version) {
      return null;
    }
    return endpoint;
  } catch {
    return null;
  }
}

async function connect(): Promise<Client> {
  let baseUrl = process.env.OPENCODE_BASE_URL?.trim();
  let headers: Record<string, string> = {};

  const explicitAuth = process.env.OPENCODE_AUTH_HEADER?.trim();
  if (explicitAuth) {
    headers.authorization = explicitAuth;
  } else if (process.env.OPENCODE_PASSWORD?.trim()) {
    headers.authorization = basicAuth(process.env.OPENCODE_PASSWORD.trim());
  }

  if (!baseUrl) {
    // Discover the registered local service first without Next's fetch cache;
    // only fall back to ensure() (which can start it) when it is not healthy.
    const registered = await discoverRegisteredService();
    if (registered) {
      baseUrl = registered.url;
      headers = serviceHeaders(registered) ?? {};
    } else {
      // Discovers (or starts) the same local service the TUI uses.
      const endpoint = await Service.ensure();
      baseUrl = endpoint.url;
      headers = serviceHeaders(endpoint) ?? {};
    }
  }

  return OpenCode.make({ baseUrl, headers, fetch: uncachedFetch });
}

async function getClient(): Promise<Client> {
  if (!clientPromise) {
    clientPromise = connect().catch((error) => {
      clientPromise = null;
      throw error;
    });
  }
  return clientPromise;
}

function parseConfiguredModel(
  value: string,
  envName = "OPENCODE_MODEL",
): ResolvedModel {
  const slash = value.indexOf("/");
  if (slash < 1 || slash === value.length - 1) {
    throw new Error(
      `${envName} must look like "provider/model" or "provider/model#variant"; got "${value}".`,
    );
  }

  const providerID = value.slice(0, slash);
  const rest = value.slice(slash + 1);
  const hash = rest.indexOf("#");
  const id = hash === -1 ? rest : rest.slice(0, hash);
  const variant = hash === -1 ? undefined : rest.slice(hash + 1);

  if (!id) {
    throw new Error(`${envName} has no model id: "${value}".`);
  }

  return {
    ref: variant ? { id, providerID, variant } : { id, providerID },
    label: value,
  };
}

async function resolveModel(client: Client): Promise<ResolvedModel> {
  if (modelPromise) return modelPromise;

  modelPromise = (async () => {
    const configured = process.env.OPENCODE_MODEL?.trim();
    if (configured) return parseConfiguredModel(configured);

    const response = await client.model.default();
    const model = response.data;
    if (!model) {
      throw new Error(
        "OpenCode did not report a default model. Set OPENCODE_MODEL=provider/model.",
      );
    }
    // Reasoning models can return no text from the transient generate
    // endpoint unless a low-effort variant is pinned. Prefer "low" when the
    // default model exposes it.
    const variant = model.variants?.find((entry) => entry.id === "low")?.id;

    return {
      ref: {
        id: model.modelID,
        providerID: model.providerID,
        ...(variant ? { variant } : {}),
      },
      label: `${model.providerID}/${model.modelID}${
        variant ? `#${variant}` : ""
      }`,
    };
  })().catch((error) => {
    modelPromise = null;
    throw error;
  });

  return modelPromise;
}

async function resolveTitleModel(client: Client): Promise<ResolvedModel> {
  const configured = process.env.OPENCODE_TITLE_MODEL?.trim();
  if (configured) return parseConfiguredModel(configured, "OPENCODE_TITLE_MODEL");
  return resolveModel(client);
}

function truncate(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, limit)}\n[truncated ${value.length - limit} characters]`;
}

function buildSeedPrompt(documents: ContextDocument[]): string {
  const sections: string[] = [];
  let budget = MAX_CONTEXT_CHARS;

  documents.forEach((document, index) => {
    if (budget <= 0) return;
    const text = truncate(document.text.trim(), Math.min(MAX_DOC_CHARS, budget));
    budget -= text.length;
    sections.push(
      [
        `=== DOCUMENT ${index + 1}/${documents.length}: ${document.name} ===`,
        text,
        `=== END DOCUMENT ${index + 1} ===`,
      ].join("\n"),
    );
  });

  const context =
    sections.length > 0
      ? sections.join("\n\n")
      : "No meeting brief was provided. Work from the live transcript only.";

  return [
    'You are "Meeting Copilot", a silent assistant for the user during a live stakeholder meeting.',
    "Your job is to help the user ask sharp questions, surface relevant facts, spot risks, and propose next actions.",
    "",
    "MEETING CONTEXT",
    context,
    "END MEETING CONTEXT",
    "",
    "RULES",
    "- Never invent numbers, names, dates, commitments, or decisions. Use only the meeting context and transcript.",
    "- If something is not covered by the context, say so instead of guessing.",
    "- The transcript comes from automatic speech recognition; expect errors and do not quote doubtful text as fact.",
    "- Never claim that an action has been taken. Suggestions are drafts for the user to say or do.",
    "- Keep output short and immediately usable during a live conversation.",
    "",
    "Reply with exactly: CONTEXT READY",
  ].join("\n");
}

type LanguageSettings = {
  sourceLanguage: SourceLanguageCode;
  userLanguage: LanguageCode;
  replyLanguage: ReplyLanguageCode;
};

function buildSuggestionPrompt(
  turns: TranscriptTurn[],
  names: Record<number, string>,
  max: number,
  languages: LanguageSettings,
): string {
  const lines: string[] = [];
  let used = 0;

  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (!turn) continue;
    const speaker = names[turn.speaker]?.trim() || `Speaker ${turn.speaker}`;
    const line = `[${formatClock(turn.start)}] ${speaker}: ${turn.text.trim()}`;
    if (used + line.length > MAX_TRANSCRIPT_CHARS && lines.length > 0) break;
    lines.unshift(line);
    used += line.length;
  }

  const bilingual = isBilingualConfig(
    languages.sourceLanguage,
    languages.userLanguage,
    languages.replyLanguage,
  );

  if (!bilingual) {
    return [
      "LIVE TRANSCRIPT (oldest first)",
      lines.join("\n"),
      "END TRANSCRIPT",
      "",
      "TASK",
      `Propose up to ${max} contributions the user could make right now in this meeting.`,
      "First, check the latest transcript turns for any unanswered or hanging question directed at the room or user. If one exists, make your first suggestion kind \"answer\" with \"anchor\" quoting the question.",
      "Otherwise, prefer concrete questions, relevant facts from the brief, risks, or next actions.",
      "Do not repeat a point that was just made. If nothing useful applies, return an empty list.",
      "",
      "Return ONLY valid JSON, with no markdown fence or commentary:",
      '{"suggestions":[{"kind":"answer|question|talking_point|risk|action|fact","title":"short title","anchor":"short trigger quote or hanging question from transcript (optional)","say":"verbatim 1-2 sentence spoken line in natural first-person speech","ref":["short reference fact, ID, date, or number"],"source":"document name or transcript"}]}',
      "",
      "RULES",
      "- Maximum 3 suggestions.",
      "- Titles: at most 8 words.",
      "- \"say\": at most 40 words. Write ONLY the exact words the user can read aloud verbatim in first-person conversational speech. Never include meta-advice (e.g. do NOT write \"Worth saying...\" or \"Before walking tickets:\").",
      "- \"ref\": 1 to 4 short scannable bullets (numbers, ticket IDs, dates, constraints) backing up \"say\". Keep each under 12 words; omit if none apply.",
      "- \"anchor\": short verbatim snippet from the latest transcript turn when replying to a hanging question or specific remark.",
      "- Use only facts present in the meeting context or transcript.",
      "- Include a source document name when the suggestion relies on the brief; otherwise use \"transcript\".",
    ].join("\n");
  }

  const userLang = `${languageLabel(languages.userLanguage)} (${languages.userLanguage})`;
  const sourceLang =
    languages.sourceLanguage === "multi"
      ? "Auto-detect from the transcript"
      : `${languageLabel(languages.sourceLanguage)} (${languages.sourceLanguage})`;
  const replyLang =
    languages.replyLanguage === "auto"
      ? languages.sourceLanguage === "multi"
        ? "the same language the speaker is using in the latest transcript turns"
        : `${languageLabel(languages.sourceLanguage)} (${languages.sourceLanguage})`
      : `${languageLabel(languages.replyLanguage)} (${languages.replyLanguage})`;

  return [
    "LIVE TRANSCRIPT (oldest first)",
    lines.join("\n"),
    "END TRANSCRIPT",
    "",
    "LANGUAGE SETTINGS",
    `- Listening / source language: ${sourceLang}`,
    `- User's preferred language (for translation, titles, glosses, and refs): ${userLang}`,
    `- Target reply language (for \"say\"): ${replyLang}`,
    "",
    "TASK",
    `1. Translate the most recent 1-4 transcript turns into ${userLang}, preserving meaning and tone.`,
    `2. Propose up to ${max} ready-to-use replies or contributions the user could say right now, phrased naturally in ${replyLang}, each with a brief translation/meaning in ${userLang}.`,
    "First, check the latest transcript turns for any unanswered or hanging question directed at the room or user. If one exists, make your first suggestion kind \"answer\" with \"anchor\" quoting the question.",
    "Otherwise, prefer concrete questions, relevant facts from the brief, risks, or next actions.",
    "Do not repeat a point that was just made. If nothing useful applies, return an empty suggestions list (still include translation).",
    "",
    "Return ONLY valid JSON, with no markdown fence or commentary:",
    `{"translation":{"detected_language":"detected language name","text":"concise translation of the most recent transcript turns in ${userLang}"},"suggestions":[{"kind":"answer|question|talking_point|risk|action|fact","title":"short title in ${userLang}","anchor":"short trigger quote or hanging question from transcript (optional)","say":"verbatim 1-2 sentence spoken line in natural first-person speech in ${replyLang}","say_translation":"brief translation or meaning of say in ${userLang}","ref":["short reference fact, ID, date, or number in ${userLang}"],"source":"document name or transcript"}]}`,
    "",
    "RULES",
    `- "translation.text": concise, natural translation of the latest turns into ${userLang}.`,
    "- Maximum 3 suggestions.",
    `- Titles: at most 8 words, in ${userLang}.`,
    `- "say": at most 40 words, written ONLY in ${replyLang}. Write ONLY the exact words the user can read aloud verbatim in first-person conversational speech. Never include meta-advice.`,
    `- "say_translation": concise translation/meaning of "say" in ${userLang} (at most 40 words) so the user knows what they are saying.`,
    `- "ref": 1 to 4 short scannable bullets in ${userLang} backing up "say". Keep each under 12 words; omit if none apply.`,
    "- \"anchor\": short verbatim snippet from the latest transcript turn when replying to a hanging question or specific remark.",
    "- Use only facts present in the meeting context or transcript.",
    "- Include a source document name when the suggestion relies on the brief; otherwise use \"transcript\".",
  ].join("\n");
}

function extractJsonObject(value: string): unknown {
  const cleaned = value
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "");

  const start = cleaned.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < cleaned.length; index += 1) {
    const char = cleaned[index];

    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }

    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(cleaned.slice(start, index + 1));
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

function parseTranslation(data: unknown): LiveTranslation | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const raw = (data as Record<string, unknown>).translation;
  if (!raw) return null;

  if (typeof raw === "string") {
    const text = raw.trim().slice(0, 2_000);
    return text ? { text } : null;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) return null;

  const record = raw as Record<string, unknown>;
  const text =
    typeof record.text === "string" ? record.text.trim().slice(0, 2_000) : "";
  if (!text) return null;

  const detectedRaw = record.detected_language ?? record.detectedLanguage;
  const detectedLanguage =
    typeof detectedRaw === "string" && detectedRaw.trim()
      ? detectedRaw.trim().slice(0, 80)
      : undefined;

  return {
    text,
    ...(detectedLanguage ? { detectedLanguage } : {}),
  };
}

function parseSuggestionResponse(
  text: string,
  max: number,
  bilingual: boolean,
): { suggestions: Suggestion[]; translation: LiveTranslation | null } {
  const data = extractJsonObject(text);
  const translation = bilingual ? parseTranslation(data) : null;
  const items =
    data && typeof data === "object" && Array.isArray((data as { suggestions?: unknown }).suggestions)
      ? ((data as { suggestions: unknown[] }).suggestions)
      : null;

  if (items) {
    const parsed: Suggestion[] = [];
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const say =
        typeof record.say === "string" && record.say.trim()
          ? record.say.trim().slice(0, 600)
          : undefined;
      const sayTranslationRaw = record.say_translation ?? record.sayTranslation;
      const sayTranslation =
        bilingual &&
        typeof sayTranslationRaw === "string" &&
        sayTranslationRaw.trim()
          ? sayTranslationRaw.trim().slice(0, 600)
          : undefined;
      const rawText = typeof record.text === "string" ? record.text.trim() : "";
      const body = rawText || say || "";
      if (!body) continue;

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

      parsed.push({
        kind,
        title,
        text: body.slice(0, 600),
        ...(say ? { say } : {}),
        ...(sayTranslation ? { sayTranslation } : {}),
        ...(ref && ref.length > 0 ? { ref } : {}),
        ...(anchor ? { anchor } : {}),
        ...(source ? { source } : {}),
      });
      if (parsed.length >= max) break;
    }
    if (parsed.length > 0 || translation) {
      return { suggestions: parsed, translation };
    }
  }

  if (text.trim()) {
    return {
      suggestions: [
        {
          kind: "note",
          title: "Copilot note",
          text: text.trim().slice(0, 600),
          source: "model",
        },
      ],
      translation: null,
    };
  }

  return { suggestions: [], translation: null };
}

function parseSummary(text: string): MeetingSummary {
  const data = extractJsonObject(text);
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    const strings = (value: unknown): string[] =>
      Array.isArray(value)
        ? value
            .filter((entry): entry is string => typeof entry === "string")
            .map((entry) => entry.trim())
            .filter(Boolean)
            .slice(0, 8)
        : [];

    return {
      summary:
        typeof record.summary === "string" && record.summary.trim()
          ? record.summary.trim()
          : text.trim(),
      decisions: strings(record.decisions),
      actions: strings(record.actions),
      openQuestions: strings(record.open_questions ?? record.openQuestions),
    };
  }

  return {
    summary: text.trim(),
    decisions: [],
    actions: [],
    openQuestions: [],
  };
}

async function waitForIdle(
  client: Client,
  sessionID: string,
  after: number,
  timeoutMs = SESSION_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const page = await client.message.list(
      { sessionID, limit: 50, order: "desc" },
      { signal: AbortSignal.timeout(15_000) },
    );

    const idle = page.data.find(
      (message) => message.type === "idle" && message.time.created >= after,
    );

    if (idle && idle.type === "idle") {
      if (idle.outcome && idle.outcome !== "succeeded") {
        throw new Error(
          `OpenCode session ended with "${idle.outcome}": ${
            idle.error?.message ?? "no error detail"
          }`,
        );
      }
      return;
    }

    await sleep(700);
  }

  throw new Error(
    `OpenCode did not finish preparing the context within ${Math.round(
      timeoutMs / 1000,
    )}s.`,
  );
}

export type ContextSessionResult = {
  sessionID: string;
  model: string;
  documents: Array<{ name: string; chars: number }>;
  chars: number;
};

export async function createContextSession(input: {
  documents: ContextDocument[];
  title?: string;
}): Promise<ContextSessionResult> {
  const client = await getClient();
  const model = await resolveModel(client);

  // The OpenCode server only accepts locations that exist. Create the scratch
  // directory at request time rather than at module load.
  mkdirSync(LOCATION, { recursive: true });

  const session = await client.session.create({
    title: input.title?.trim() || "Live meeting copilot",
    location: { directory: LOCATION },
    model: model.ref,
    permissions: SESSION_PERMISSIONS,
  });

  try {
    const admitted = await client.session.prompt(
      {
        sessionID: session.id,
        text: buildSeedPrompt(input.documents),
      },
      { signal: AbortSignal.timeout(30_000) },
    );

    await waitForIdle(client, session.id, admitted.time.created);

    return {
      sessionID: session.id,
      model: model.label,
      documents: input.documents.map((document) => ({
        name: document.name,
        chars: document.text.length,
      })),
      chars: input.documents.reduce(
        (total, document) => total + document.text.length,
        0,
      ),
    };
  } catch (error) {
    await client.session
      .remove({ sessionID: session.id })
      .catch(() => undefined);
    throw error;
  }
}

export type SuggestionResult = {
  suggestions: Suggestion[];
  translation: LiveTranslation | null;
  model: string;
  generatedAt: number;
  usage: { input: number; output: number };
};

export async function generateSuggestions(input: {
  sessionID: string;
  turns: TranscriptTurn[];
  names: Record<number, string>;
  max?: number;
  sourceLanguage?: SourceLanguageCode;
  userLanguage?: LanguageCode;
  replyLanguage?: ReplyLanguageCode;
}): Promise<SuggestionResult> {
  const max = Math.min(Math.max(input.max ?? 3, 1), 4);
  const languages: LanguageSettings = {
    sourceLanguage: input.sourceLanguage ?? DEFAULT_SOURCE_LANGUAGE,
    userLanguage: input.userLanguage ?? DEFAULT_USER_LANGUAGE,
    replyLanguage: input.replyLanguage ?? DEFAULT_REPLY_LANGUAGE,
  };
  const bilingual = isBilingualConfig(
    languages.sourceLanguage,
    languages.userLanguage,
    languages.replyLanguage,
  );
  const client = await getClient();
  const model = await resolveModel(client);

  const result = await client.session.generate(
    {
      sessionID: input.sessionID,
      prompt: buildSuggestionPrompt(input.turns, input.names, max, languages),
    },
    { signal: AbortSignal.timeout(GENERATE_TIMEOUT_MS) },
  );

  if (!result.text.trim()) {
    throw new Error(
      "The model returned no text. If this is a reasoning model, pin a low variant " +
        '(for example OPENCODE_MODEL="provider/model#low") or choose another model.',
    );
  }

  const parsed = parseSuggestionResponse(result.text, max, bilingual);

  return {
    suggestions: parsed.suggestions,
    translation: parsed.translation,
    model: model.label,
    generatedAt: Date.now(),
    usage: {
      input: result.tokens.input,
      output: result.tokens.output,
    },
  };
}

export type SummaryResult = MeetingSummary & {
  model: string;
  generatedAt: number;
};

export async function generateSummary(input: {
  sessionID: string;
  turns: TranscriptTurn[];
  names: Record<number, string>;
  userLanguage?: LanguageCode;
}): Promise<SummaryResult> {
  const client = await getClient();
  const model = await resolveModel(client);
  const userLanguage = input.userLanguage ?? DEFAULT_USER_LANGUAGE;
  const userLangLabel = `${languageLabel(userLanguage)} (${userLanguage})`;

  const lines: string[] = [];
  for (const turn of input.turns) {
    const speaker =
      input.names[turn.speaker]?.trim() || `Speaker ${turn.speaker}`;
    lines.push(`[${formatClock(turn.start)}] ${speaker}: ${turn.text.trim()}`);
  }

  const prompt = [
    "FULL MEETING TRANSCRIPT",
    truncate(lines.join("\n"), 30_000),
    "END TRANSCRIPT",
    "",
    "TASK",
    `Write a wrap-up for the user in ${userLangLabel}. Use the meeting context already in this session as the source of truth.`,
    "Return ONLY valid JSON:",
    '{"summary":"3-5 sentence summary","decisions":["..."],"actions":["..."],"open_questions":["..."]}',
    `Rules: write all fields in ${userLangLabel}. No invented facts. Use empty arrays when a category has nothing. Max 6 items per array.`,
  ].join("\n");

  const result = await client.session.generate(
    { sessionID: input.sessionID, prompt },
    { signal: AbortSignal.timeout(GENERATE_TIMEOUT_MS) },
  );

  if (!result.text.trim()) {
    throw new Error(
      "The model returned no text for the wrap-up. On a reasoning model, pin a low variant.",
    );
  }

  return {
    ...parseSummary(result.text),
    model: model.label,
    generatedAt: Date.now(),
  };
}

const MAX_TITLE_BRIEF_CHARS = 1_500;
const MAX_TITLE_TURNS = 10;
const MAX_TITLE_TRANSCRIPT_CHARS = 2_500;
const MAX_TITLE_CHARS = 100;

function buildTitlePrompt(
  documents: ContextDocument[],
  turns: TranscriptTurn[],
  names: Record<number, string>,
  userLanguage: LanguageCode = DEFAULT_USER_LANGUAGE,
): string {
  const briefParts: string[] = [];
  let briefBudget = MAX_TITLE_BRIEF_CHARS;
  for (const [index, document] of documents.entries()) {
    if (briefBudget <= 0) break;
    const text = truncate(
      document.text.trim(),
      Math.min(750, briefBudget),
    );
    briefBudget -= text.length;
    briefParts.push(
      `Document ${index + 1}: ${document.name}\n${text}`,
    );
  }

  const transcriptLines: string[] = [];
  let transcriptChars = 0;
  for (const turn of turns.slice(0, MAX_TITLE_TURNS)) {
    const speaker = names[turn.speaker]?.trim() || `Speaker ${turn.speaker}`;
    const line = `${speaker}: ${truncate(turn.text.trim(), 400)}`;
    if (
      transcriptLines.length > 0 &&
      transcriptChars + line.length > MAX_TITLE_TRANSCRIPT_CHARS
    ) {
      break;
    }
    transcriptLines.push(line);
    transcriptChars += line.length;
  }

  const targetLang = `${languageLabel(userLanguage)} (${userLanguage})`;

  return [
    "Name this meeting so it is easy to find later in a list of saved sessions.",
    `Return ONLY the title on one line: 3 to 7 words, sentence case, in ${targetLang}, no quotes, no trailing period, no label like 'Title:'.`,
    "Base the title primarily on what is actually being discussed in the OPENING TRANSCRIPT.",
    "Use the MEETING BRIEF only as supporting context if it aligns with the transcript; if the transcript is about a different topic, ignore the brief. Do not invent facts.",
    "",
    "OPENING TRANSCRIPT",
    transcriptLines.length > 0
      ? transcriptLines.join("\n")
      : "No transcript yet.",
    "END OPENING TRANSCRIPT",
    "",
    "MEETING BRIEF",
    briefParts.length > 0 ? briefParts.join("\n\n") : "No meeting brief provided.",
    "END MEETING BRIEF",
  ].join("\n");
}

function sanitizeGeneratedTitle(raw: string): string | null {
  const firstLine =
    raw
      .trim()
      .replace(/^```[a-z]*\s*/i, "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? "";
  if (!firstLine) return null;

  let title = firstLine
    .replace(/^(?:session\s+)?title\s*[:\-–—]\s*/i, "")
    .replace(/^[-*•]\s+/, "")
    .replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, "")
    .replace(/[.;]+$/g, "")
    .replace(/^[*_]+|[*_]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!title || title.length < 2) return null;
  if (title.length > MAX_TITLE_CHARS) {
    title = title.slice(0, MAX_TITLE_CHARS).trimEnd();
  }
  // Some models return sentence case with a lowercase first letter. Capitalize
  // it, but leave camelCase brand names like "iPhone" untouched.
  if (/^[a-z]/.test(title) && !/^[a-z][A-Z]/.test(title)) {
    title = `${title.charAt(0).toUpperCase()}${title.slice(1)}`;
  }

  const lower = title.toLowerCase();
  if (
    [
      "new session",
      "untitled",
      "untitled meeting",
      "live meeting",
      "live meeting copilot",
      "meeting",
      "session",
      "context ready",
    ].includes(lower)
  ) {
    return null;
  }

  return title;
}

export type TitleResult = {
  title: string;
  model: string;
};

export async function generateSessionTitle(input: {
  documents: ContextDocument[];
  turns: TranscriptTurn[];
  names: Record<number, string>;
  sessionID?: string | null;
  userLanguage?: LanguageCode;
}): Promise<TitleResult> {
  const client = await getClient();
  const titleModel = await resolveTitleModel(client);
  const prompt = buildTitlePrompt(
    input.documents,
    input.turns,
    input.names,
    input.userLanguage ?? DEFAULT_USER_LANGUAGE,
  );

  const candidates: ResolvedModel[] = [titleModel];
  let mainModel: ResolvedModel | null = null;
  try {
    mainModel = await resolveModel(client);
    if (mainModel.label !== titleModel.label) candidates.push(mainModel);
  } catch {
    // resolveModel errors are reported below if title generation cannot run.
  }

  let text = "";
  let usedModel = titleModel;
  let lastError: unknown = null;
  for (const candidate of candidates) {
    try {
      const result = await client.experimental.generate.text(
        { prompt, model: candidate.ref },
        { signal: AbortSignal.timeout(30_000) },
      );
      const candidateText = result.text ?? "";
      if (candidateText.trim()) {
        text = candidateText;
        usedModel = candidate;
        break;
      }
    } catch (error) {
      lastError = error;
    }
  }

  if (!text.trim() && input.sessionID) {
    try {
      const result = await client.session.generate(
        { sessionID: input.sessionID, prompt },
        { signal: AbortSignal.timeout(GENERATE_TIMEOUT_MS) },
      );
      text = result.text;
      if (text.trim() && mainModel) usedModel = mainModel;
    } catch (error) {
      lastError = error;
    }
  }

  const title = sanitizeGeneratedTitle(text);
  if (!title) {
    if (lastError instanceof Error && lastError.message) {
      throw new Error(
        `Could not generate a title: ${lastError.message}`,
      );
    }
    throw new Error(
      "The model returned an unusable title. Try again or edit the title manually.",
    );
  }

  return { title, model: usedModel.label };
}

export async function renameOpenCodeSession(
  sessionID: string,
  title: string,
): Promise<void> {
  try {
    const client = await getClient();
    await client.session.update({ sessionID, title });
  } catch {
    // Best-effort sync; the saved-session title is authoritative.
  }
}

export async function openCodeHealth(): Promise<{
  ok: boolean;
  model?: string;
  error?: string;
}> {
  try {
    const client = await getClient();
    const model = await resolveModel(client);
    return { ok: true, model: model.label };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "OpenCode is unavailable.",
    };
  }
}

export function contextStats(documents: ContextDocument[]): {
  count: number;
  chars: number;
  words: number;
} {
  return {
    count: documents.length,
    chars: documents.reduce((total, document) => total + document.text.length, 0),
    words: documents.reduce(
      (total, document) => total + countWords(document.text),
      0,
    ),
  };
}
