#!/usr/bin/env node
/**
 * Live check of the OpenCode 2.x session contract used by the copilot:
 *   create session -> seed brief via prompt -> wait for idle -> transient generate.
 *
 * Usage:
 *   npm run opencode:smoke
 *
 * Reads .env.local (including OPENCODE_MODEL) so it matches the web app.
 */

import { readFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";

function loadEnvLocal() {
  try {
    const raw = readFileSync(".env.local", "utf8");
    for (const line of raw.split("\n")) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      const [, key, rest] = match;
      if (!key || process.env[key]) continue;
      let value = (rest ?? "").trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
  } catch {
    // .env.local is optional when the variables are already exported.
  }
}

function parseModel(value) {
  const slash = value.indexOf("/");
  if (slash < 1 || slash === value.length - 1) {
    throw new Error(`Invalid OPENCODE_MODEL "${value}". Use provider/model#variant.`);
  }
  const providerID = value.slice(0, slash);
  const rest = value.slice(slash + 1);
  const hash = rest.indexOf("#");
  const id = hash === -1 ? rest : rest.slice(0, hash);
  const variant = hash === -1 ? undefined : rest.slice(hash + 1);
  return { providerID, id, ...(variant ? { variant } : {}) };
}

async function waitForIdle(client, sessionID, after, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const page = await client.message.list({ sessionID, limit: 50, order: "desc" });
    const idle = page.data.find(
      (message) => message.type === "idle" && message.time.created >= after,
    );
    if (idle) {
      if (idle.outcome && idle.outcome !== "succeeded") {
        throw new Error(
          `Session ended with "${idle.outcome}": ${
            idle.error?.message ?? "no detail"
          }`,
        );
      }
      return;
    }
    await delay(700);
  }
  throw new Error("Timed out waiting for the context seed to finish.");
}

loadEnvLocal();

const endpoint = await Service.ensure();
const client = OpenCode.make({
  baseUrl: endpoint.url,
  headers: Service.headers(endpoint),
});

const configured = process.env.OPENCODE_MODEL?.trim();
let model;
if (configured) {
  model = parseModel(configured);
  console.log(`Model: ${configured}`);
} else {
  const response = await client.model.default();
  const fallback = response.data;
  if (!fallback) throw new Error("No default model. Set OPENCODE_MODEL.");
  const variant = fallback.variants?.find((entry) => entry.id === "low")?.id;
  model = {
    providerID: fallback.providerID,
    id: fallback.modelID,
    ...(variant ? { variant } : {}),
  };
  console.log(`Model: ${fallback.providerID}/${fallback.modelID}${variant ? `#${variant}` : ""} (default)`);
}

const location =
  process.env.OPENCODE_LOCATION?.trim() ||
  join(tmpdir(), "opencode-meeting-copilot");
mkdirSync(location, { recursive: true });

const session = await client.session.create({
  title: "meeting copilot smoke test",
  location: { directory: location },
  model,
  permissions: [
    { action: "*", resource: "*", effect: "allow" },
    { action: "shell", resource: "*", effect: "deny" },
    { action: "edit", resource: "*", effect: "deny" },
    { action: "write", resource: "*", effect: "deny" },
    { action: "question", resource: "*", effect: "deny" },
  ],
});

console.log(`Session: ${session.id}`);

try {
  const admitted = await client.session.prompt({
    sessionID: session.id,
    text: [
      "[MEETING CONTEXT]",
      "Client: Northwind. Budget cap: 120k. Phase 2: 48k, inside the cap, no contingency.",
      "Decision: approve Phase 2 on 2026-01-12.",
      "Risk: security review not signed off. Priya needs EU data residency evidence by 2026-11-25.",
      "Reply with exactly: CONTEXT READY",
    ].join("\n"),
  });

  await waitForIdle(client, session.id, admitted.time.created);
  console.log("Context seed: OK");

  const suggestion = await client.session.generate({
    sessionID: session.id,
    prompt: [
      'Transcript: "Can we confirm the budget before we talk about rollout?"',
      'Return ONLY JSON: {"suggestions":[{"kind":"question","title":"...","text":"...","source":"..."}]}',
    ].join("\n"),
  });

  if (!suggestion.text.trim()) {
    throw new Error(
      "generate returned no text. On a reasoning model, pin a low variant (provider/model#low).",
    );
  }

  console.log("Generate text:");
  console.log(suggestion.text.trim());
  console.log(
    `Usage: input=${suggestion.tokens.input} output=${suggestion.tokens.output} cost=$${suggestion.cost}`,
  );
  console.log("\nPASS");
} finally {
  await client.session.remove({ sessionID: session.id }).catch(() => undefined);
}
