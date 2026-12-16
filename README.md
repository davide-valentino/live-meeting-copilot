# Live Meeting Copilot

Real-time speaker-labelled transcription plus an OpenCode meeting copilot.

- **Deepgram Nova-3** streaming diarization over WebSocket from the browser mic
- **OpenCode** session seeded with your meeting brief (`.txt` / `.md` / pasted text)
- Live suggestion cards derived from the brief and the recent transcript
- Wrap-up with summary, decisions, actions, and open questions
- Editable speaker names, live interim text, copy transcript
- Saved meeting sessions in local SQLite: reopen transcripts, suggestions, wrap-ups, and context after a browser or server restart
- Auto-generated session names (using the configured Ollama model), inline rename, and copyable session IDs for debugging
- Temporary Deepgram tokens minted server-side
- Next.js 14 App Router, React 18, TypeScript

## Requirements

- Node 20 or newer
- A [Deepgram API key](https://console.deepgram.com/signup?jump=keys) with at
  least **Member** permissions (for `/v1/auth/grant`)
- OpenCode V2 installed and running (`opencode serve`, or the normal background
  service). The app discovers the local service with
  `@opencode/client/service`.
- An OpenCode model with available credit. Pin one with `OPENCODE_MODEL`.

## Setup

```sh
cd live-meeting-copilot
npm install
cp .env.local.example .env.local
# edit .env.local:
#   DEEPGRAM_API_KEY=...
#   OPENCODE_MODEL="ollama-cloud/deepseek-v4.1-flash#low"
#   # optional: COPILOT_DB_PATH=/path/to/sessions.db
#   # optional cheap auto-naming model: OPENCODE_TITLE_MODEL="ollama-cloud/gpt-oss:20b#low"
npm run dev
```

Open http://localhost:3000.

> Quote `OPENCODE_MODEL` when it contains `#variant`. In an unquoted dotenv
> value, `#` starts a comment and the variant is silently dropped.

If your OpenCode server is not the auto-discovered local service, set
`OPENCODE_BASE_URL` plus either `OPENCODE_PASSWORD` (Basic auth) or
`OPENCODE_AUTH_HEADER`.

## How it works

### Audio path

1. `app/api/token/route.ts` calls `POST /v1/auth/grant` with a 60 second TTL.
2. The browser opens:
   `wss://api.deepgram.com/v1/listen?model=nova-3&diarize_model=latest&...`
   authenticating with `Sec-WebSocket-Protocol: bearer, <jwt>`. JWTs use
   `bearer`; raw API keys use `token`.
3. `public/pcm-worklet.js` turns mic audio into Int16 PCM chunks (~43 ms).
4. `words[].speaker` is grouped into turns. Interim results are shown
   separately and discarded when the segment is finalized.

### Copilot path

1. On **Start listening**, the client posts the loaded documents to
   `/api/context`.
2. `lib/server/opencode.ts` creates an OpenCode session at a scratch directory
   and seeds it with the brief via a real `session.prompt` ("Reply with exactly:
   CONTEXT READY").
3. It waits for the session to go idle by polling `message.list` for an `idle`
   marker created after the prompt.
4. Every ~10 seconds (and on **Suggest now**), the client posts the recent
   transcript to `/api/suggestions`.
5. The server calls `session.generate`, which answers from the seeded context
   **without mutating session history**. The result is parsed as JSON and
   rendered as cards.
6. **Wrap up** uses the same mechanism with a summary prompt.

The brief is only seeded once per context load. Suggestion calls are transient;
history does not grow with every refresh.

### Session storage

Saved meetings use a local SQLite database (via `better-sqlite3`), matching the
local SQLite persistence OpenCode uses for its own service:

- Default file:
  `~/.local/share/live-meeting-copilot/sessions.db`
  (or `$XDG_DATA_HOME/live-meeting-copilot/sessions.db`).
  Override with `COPILOT_DB_PATH`; `:memory:` is supported for throwaway runs.
- Same local tuning as OpenCode: WAL journal, `synchronous=NORMAL`,
  `busy_timeout=5000`, foreign keys on, and owner-only (`0600`) file
  permissions on the database and its WAL/SHM sidecars.
- Each session stores its title, timestamps, model, brief documents, transcript
  turns, speaker names, latest suggestions, wrap-up, elapsed duration, title
  source, and the associated OpenCode `sessionID`.
- Fresh sessions get a unique provisional title (`Meeting · 16 Dec, 22:46:12`)
  until the opening transcript is available. The app then generates a short
  title once from the brief and first transcript turns using the configured
  Ollama model (override with `OPENCODE_TITLE_MODEL`; default
  `OPENCODE_MODEL`). Titles are kept in sync with the OpenCode session title.
- Titles are editable inline from the **Saved sessions** panel; manual edits
  set `title_source = manual` and are never overwritten by auto-naming. The
  edit form also has **Auto-name** to regenerate from the saved brief/transcript.
  Each row shows a short saved-session ID; the active session details show the
  full `ms_...` ID and OpenCode `ses_...` ID with copy buttons.
- The client autosaves changed fields (debounced) while the meeting runs and
  flushes on stop. On page load it restores the last opened session; the
  **Saved sessions** panel lets you open, rename, auto-name or delete past
  sessions or start a new one.
- Reopening a session reuses its OpenCode `sessionID`, so OpenCode keeps serving
  suggestions from the seeded context after a server restart. Use **Reload
  context** to seed a fresh OpenCode session if it was removed outside the app.

## Pinned OpenCode wiring (tested)

Verified against `opencode 2.3.2` with `@opencode/client 2.3.2`.

| Operation | Endpoint / client | Behaviour |
| --- | --- | --- |
| Discover | `Service.ensure()` + `Service.headers()` | Finds the local service and auth |
| Create | `session.create` | `model: {providerID, id, variant?}`, `location: {directory}` |
| Seed | `session.prompt` | Enqueues a real user message; returns an inbox item |
| Wait | `message.list` `limit:50 order:desc` | Poll for `type:"idle"` with `time.created >= prompt.time.created` |
| Suggest | `session.generate` | Transient answer from session context; no history mutation |
| Cleanup | `session.remove` | Used when seeding fails |

Findings that shaped this implementation:

- **`session.synthetic` is inbox-only.** It stores context in
  `GET /session/{id}/inbox`, not in `GET /session/{id}/context`. `generate`
  did not answer from it.
- **`resume:false` queues, it does not append.** Both `prompt` and `synthetic`
  accept `resume:false`, but the message stays in the inbox until a real prompt
  runs. The V1 `noReply:true` pattern does not map to V2 history injection.
- **Seed with a real prompt.** One prompt containing the brief plus
  "Reply with exactly: CONTEXT READY" puts the context in model history.
- **Transient generate is cheap and stable.** After seeding, a budget question
  answered correctly with `input=23, output=4, cache.read=6016`. Typical
  suggestion calls take ~7 s with the tested model.
- **Pin a low reasoning variant.** `deepseek-v4.1-flash#max` returned empty
  text from `generate` (reasoning-only output); `#low` returned normal text.
- **The default model may not be usable.** The local default
  (`opencode/gpt-6.2-astra`) returned "Insufficient balance"; this demo pins a
  working model in `.env.local`.
- **The location must exist.** `session.create` returns `Location not found`
  for a missing directory, so the server calls `mkdirSync(..., {recursive:true})`
  at request time.
- **Do not bundle the client.** `@opencode/client` is ESM-only and pulls in
  Node service discovery; it is listed in
  `experimental.serverComponentsExternalPackages`.
- **No tools are needed.** Sessions deny `shell`, `edit`, `write`, and
  `question`; suggestions never touch the workspace or block on a form.
- **JSON is instructed, not enforced.** The prompt asks for strict JSON and the
  server parses fenced or bare JSON with a string-aware brace scan. Invalid
  output falls back to a single note card.

## API routes

| Route | Purpose |
| --- | --- |
| `POST /api/token` | Deepgram 60 s temporary token |
| `GET /api/opencode` | Health + resolved copilot model |
| `POST /api/context` | Create/seed an OpenCode session from documents |
| `POST /api/suggestions` | Transient suggestion call from recent turns |
| `POST /api/summary` | Wrap-up: summary, decisions, actions, open questions |
| `GET /api/sessions` | List saved meeting sessions (summary metadata) |
| `POST /api/sessions` | Create a saved meeting session |
| `GET /api/sessions/[id]` | Load a full saved meeting session |
| `PATCH /api/sessions/[id]` | Update changed session fields; setting `title` marks it manual |
| `POST /api/sessions/[id]/title` | Auto-generate a title from brief + transcript (`force: true` to regenerate) |
| `DELETE /api/sessions/[id]` | Delete a saved meeting session |

Server-side limits: 8 documents, 50k chars per document, 120k chars total,
150 turns per request, 30k transcript chars. Stored sessions can hold up to
5,000 turns and 1M transcript chars.

## Smoke tests

Deepgram streaming diarization without a browser:

```sh
ffmpeg -i input.mp3 -t 30 -ar 16000 -ac 1 -c:a pcm_s16le /tmp/sample.wav
DEEPGRAM_API_KEY=... npm run smoke -- /tmp/sample.wav
```

OpenCode session contract (reads `.env.local`):

```sh
npm run opencode:smoke
```

It creates a session, seeds a brief, verifies `generate`, prints usage, and
removes the session.

## Project layout

```
app/
  api/context/route.ts       # create + seed OpenCode session
  api/opencode/route.ts      # health + model
  api/suggestions/route.ts   # transient suggestions
  api/summary/route.ts       # wrap-up
  api/token/route.ts         # Deepgram token
  api/sessions/route.ts      # list + create saved sessions
  api/sessions/[id]/route.ts # load, autosave, rename, delete a session
  api/sessions/[id]/title/route.ts # auto-name a session from brief + transcript
  components/ContextPanel.tsx
  components/SessionsPanel.tsx
  components/SuggestionsPanel.tsx
  page.tsx                   # audio, transcript, session restore/autosave
  globals.css
lib/
  meeting.ts                 # shared types/helpers
  server/opencode.ts         # client, seeding, generate, parsing
  server/sessionStore.ts     # local SQLite session store
  server/validate.ts         # request limits
public/
  pcm-worklet.js
scripts/
  smoke-test.mjs             # Deepgram streaming test
  opencode-smoke.mjs         # OpenCode session test
```

## Limitations

- Suggestions are drafts. They can be wrong or stale; check facts before
  repeating them to stakeholders.
- Saved sessions live in local SQLite on this machine. Deleting a saved session
  removes the app's transcript/notes but leaves the corresponding OpenCode
  session in OpenCode's own history.
- Auto-naming makes one tiny transient model call per session (using the
  configured Ollama model unless `OPENCODE_TITLE_MODEL` overrides it). Manual
  titles are protected; **Auto-name** regenerates on demand.
- Each context reload creates a new OpenCode session. Old sessions remain in
  OpenCode history. If an OpenCode session referenced by a saved meeting was
  deleted outside the app, reload context for that meeting to seed a new one.
- The transcript window sent to the model is capped. Older turns fall out; the
  brief remains available in session context.
- Streaming diarization has no `speaker_confidence` and no `max_speakers` knob.
  Speaker IDs are anonymous clusters and restart at 0 on reconnect.
- Flux (`/v2/listen`) does not support diarization; this demo uses Nova on
  `/v1/listen`.
- Audio and briefs leave the machine: audio to Deepgram, brief/transcript to
  the configured OpenCode model provider.

## Notes

- Set `API_KEY_STRATEGY=provided` to send the raw Deepgram key to the browser
  for local development. Default is short-lived JWT tokens.
- The AudioWorklet sends silence too, which keeps the Deepgram stream alive;
  the demo also sends `KeepAlive` every 5 s.
- Interim speaker labels can change. Only finalized words are committed to the
  transcript.
- Session autosaves debounce for 600 ms, so a hard browser crash can lose at most
  the last moment before the final flush on **Stop**.
