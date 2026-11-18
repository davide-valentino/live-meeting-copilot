import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";

import type {
  ContextDocument,
  MeetingSummary,
  Suggestion,
  SuggestionKind,
  TranscriptTurn,
} from "@/lib/meeting";
import { countWords, formatClock } from "@/lib/meeting";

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
    // Discovers (or starts) the same local service the TUI uses.
    const endpoint = await Service.ensure();
    baseUrl = endpoint.url;
    headers = Service.headers(endpoint) as Record<string, string>;
  }

  return OpenCode.make({ baseUrl, headers });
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

function parseConfiguredModel(value: string): ResolvedModel {
  const slash = value.indexOf("/");
  if (slash < 1 || slash === value.length - 1) {
    throw new Error(
      `OPENCODE_MODEL must look like "provider/model" or "provider/model#variant"; got "${value}".`,
    );
  }

  const providerID = value.slice(0, slash);
  const rest = value.slice(slash + 1);
  const hash = rest.indexOf("#");
  const id = hash === -1 ? rest : rest.slice(0, hash);
  const variant = hash === -1 ? undefined : rest.slice(hash + 1);

  if (!id) {
    throw new Error(`OPENCODE_MODEL has no model id: "${value}".`);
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

function buildSuggestionPrompt(
  turns: TranscriptTurn[],
  names: Record<number, string>,
  max: number,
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

  return [
    "LIVE TRANSCRIPT (oldest first)",
    lines.join("\n"),
    "END TRANSCRIPT",
    "",
    "TASK",
    `Propose up to ${max} contributions the user could make right now in this meeting.`,
    "Prefer concrete questions, relevant facts from the brief, risks, or next actions.",
    "Do not repeat a point that was just made. If nothing useful applies, return an empty list.",
    "",
    "Return ONLY valid JSON, with no markdown fence or commentary:",
    '{"suggestions":[{"kind":"question|talking_point|risk|action|fact","title":"short title","text":"what to say or do, max 2 sentences","source":"document name or transcript"}]}',
    "",
    "RULES",
    "- Maximum 3 suggestions.",
    "- Titles: at most 8 words. Text: at most 45 words.",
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

const VALID_KINDS: SuggestionKind[] = [
  "question",
  "talking_point",
  "risk",
  "action",
  "fact",
  "note",
];

function parseSuggestions(text: string, max: number): Suggestion[] {
  const data = extractJsonObject(text);
  const items =
    data && typeof data === "object" && Array.isArray((data as { suggestions?: unknown }).suggestions)
      ? ((data as { suggestions: unknown[] }).suggestions)
      : null;

  if (items) {
    const parsed: Suggestion[] = [];
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const body = typeof record.text === "string" ? record.text.trim() : "";
      if (!body) continue;

      const kind = VALID_KINDS.includes(record.kind as SuggestionKind)
        ? (record.kind as SuggestionKind)
        : "note";
      const title =
        typeof record.title === "string" && record.title.trim()
          ? record.title.trim().slice(0, 120)
          : "Suggestion";
      const source =
        typeof record.source === "string" && record.source.trim()
          ? record.source.trim().slice(0, 120)
          : undefined;

      parsed.push({ kind, title, text: body.slice(0, 600), source });
      if (parsed.length >= max) break;
    }
    if (parsed.length > 0) return parsed;
  }

  if (text.trim()) {
    return [
      {
        kind: "note",
        title: "Copilot note",
        text: text.trim().slice(0, 600),
        source: "model",
      },
    ];
  }

  return [];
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
  model: string;
  generatedAt: number;
  usage: { input: number; output: number };
};

export async function generateSuggestions(input: {
  sessionID: string;
  turns: TranscriptTurn[];
  names: Record<number, string>;
  max?: number;
}): Promise<SuggestionResult> {
  const max = Math.min(Math.max(input.max ?? 3, 1), 4);
  const client = await getClient();
  const model = await resolveModel(client);

  const result = await client.session.generate(
    {
      sessionID: input.sessionID,
      prompt: buildSuggestionPrompt(input.turns, input.names, max),
    },
    { signal: AbortSignal.timeout(GENERATE_TIMEOUT_MS) },
  );

  if (!result.text.trim()) {
    throw new Error(
      "The model returned no text. If this is a reasoning model, pin a low variant " +
        '(for example OPENCODE_MODEL="provider/model#low") or choose another model.',
    );
  }

  return {
    suggestions: parseSuggestions(result.text, max),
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
}): Promise<SummaryResult> {
  const client = await getClient();
  const model = await resolveModel(client);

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
    "Write a wrap-up for the user. Use the meeting context already in this session as the source of truth.",
    "Return ONLY valid JSON:",
    '{"summary":"3-5 sentence summary","decisions":["..."],"actions":["..."],"open_questions":["..."]}',
    "Rules: no invented facts. Use empty arrays when a category has nothing. Max 6 items per array.",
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
