#!/usr/bin/env node
/**
 * Smoke test for streaming diarization without a browser.
 *
 * Streams a 16-bit mono PCM WAV file to Deepgram's /v1/listen WebSocket and
 * prints finalized speaker-labelled transcript lines.
 *
 * Usage:
 *   DEEPGRAM_API_KEY=... npm run smoke -- ./sample.wav
 *
 * Convert any audio file first:
 *   ffmpeg -i input.mp3 -t 30 -ar 16000 -ac 1 -c:a pcm_s16le sample.wav
 */

import { readFileSync } from "node:fs";

const file = process.argv[2];
const apiKey = process.env.DEEPGRAM_API_KEY;

if (!file) {
  console.error("Usage: npm run smoke -- path/to/audio.wav");
  process.exit(1);
}

if (!apiKey) {
  console.error("Set DEEPGRAM_API_KEY in the environment.");
  process.exit(1);
}

const SAMPLE_RATE = 16000;
const CHUNK_MS = 100;

const buffer = readFileSync(file);
let pcm = buffer;

if (buffer.toString("ascii", 0, 4) === "RIFF") {
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === "data") {
      pcm = buffer.subarray(offset + 8, offset + 8 + size);
      break;
    }
    offset += 8 + size + (size % 2);
  }
}

if (pcm.length < 3200) {
  console.error("Audio is too short or is not a PCM WAV file.");
  process.exit(1);
}

const params = new URLSearchParams({
  model: "nova-3",
  language: "en",
  diarize_model: "latest",
  interim_results: "false",
  smart_format: "true",
  punctuate: "true",
  encoding: "linear16",
  sample_rate: String(SAMPLE_RATE),
  channels: "1",
});

const socket = new WebSocket(
  `wss://api.deepgram.com/v1/listen?${params.toString()}`,
  ["token", apiKey],
);

const bytesPerChunk = (SAMPLE_RATE * 2 * CHUNK_MS) / 1000;
let cursor = 0;
let sender = null;
let finished = false;

function printResult(message) {
  if (message.type !== "Results") return;

  const alternative = message.channel?.alternatives?.[0];
  if (!alternative || !alternative.words?.length) return;

  const runs = [];
  for (const word of alternative.words) {
    const speaker = typeof word.speaker === "number" ? word.speaker : 0;
    const text = word.punctuated_word || word.word;
    const last = runs[runs.length - 1];

    if (last && last.speaker === speaker) {
      last.text += ` ${text}`;
    } else {
      runs.push({ speaker, text });
    }
  }

  const suffix = message.is_final ? "" : "  (interim)";
  for (const run of runs) {
    console.log(`[Speaker ${run.speaker}] ${run.text}${suffix}`);
  }
}

function finish(reason) {
  if (finished) return;
  finished = true;

  if (sender) clearInterval(sender);
  console.log(`\n[${reason}] stream complete`);

  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "CloseStream" }));
    setTimeout(() => socket.close(1000, "done"), 250);
  }
}

socket.addEventListener("open", () => {
  console.log("Connected. Streaming audio...\n");

  sender = setInterval(() => {
    if (cursor >= pcm.length) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "Finalize" }));
      }
      finish("audio sent");
      return;
    }

    const end = Math.min(cursor + bytesPerChunk, pcm.length);
    socket.send(pcm.subarray(cursor, end));
    cursor = end;
  }, CHUNK_MS);
});

socket.addEventListener("message", (event) => {
  if (typeof event.data !== "string") return;

  let message;
  try {
    message = JSON.parse(event.data);
  } catch {
    return;
  }

  if (message.type === "Results") {
    printResult(message);
  } else if (message.type === "Error") {
    console.error(`Deepgram error: ${message.description || message.code}`);
  }
});

socket.addEventListener("error", () => {
  console.error("WebSocket error. Check the API key and network.");
  process.exitCode = 1;
});

socket.addEventListener("close", (event) => {
  if (sender) clearInterval(sender);
  if (event.code !== 1000 && event.code !== 1005) {
    console.error(`Connection closed: ${event.code} ${event.reason || ""}`);
    process.exitCode = 1;
  }
});

process.on("SIGINT", () => finish("interrupted"));
