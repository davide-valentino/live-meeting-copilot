# AGENTS.md

## Project map

Single-package Next.js 14 App Router app (React 18, strict TypeScript, `@/*` alias).

- `app/page.tsx`: all browser orchestration — mic capture, Deepgram WebSocket, transcript state, auto-suggest timer, saved-session restore/autosave.
- `app/api/*/route.ts`: thin Node-runtime endpoints for token, context, suggestions, summary, health, and `/api/sessions` (list/create) plus `/api/sessions/[id]` (load/patch/delete) and `/api/sessions/[id]/title` (auto-name).
- `app/components/SessionsPanel.tsx`: saved-session list with open/new/rename/auto-name/delete controls, short IDs, and active full saved/OpenCode IDs.
- `lib/server/opencode.ts`: OpenCode client, session seeding, transient generation, JSON extraction/fallback.
- `lib/server/sessionStore.ts`: local SQLite store (`better-sqlite3`) for meeting sessions, using OpenCode's WAL/NORMAL/busy-timeout/foreign-keys and owner-only file permissions.
- `lib/server/validate.ts`: request-shape and size validation.
- `README.md` is accurate and detailed; read its "Pinned OpenCode wiring" section before changing OpenCode integration code.

## Commands

- `npm run dev` — Next dev server (default port 3000).
- `npx tsc --noEmit` — typecheck. No lint or unit-test scripts exist.
- `npm run build` — production build check.
- `npm run opencode:smoke` — live OpenCode contract test; reads `.env.local`, creates and removes a session, and spends model credit.
- `npm run smoke -- /tmp/sample.wav` — live Deepgram diarization test; needs `DEEPGRAM_API_KEY` and 16 kHz mono PCM WAV (ffmpeg command in README).

## Environment and runtime

- `.env.local` needs `DEEPGRAM_API_KEY` and `OPENCODE_MODEL`. Quote values containing `#variant`; dotenv otherwise treats `#` as a comment and drops the variant. A low reasoning variant is required for `session.generate` to return text reliably.
- OpenCode must be running (`opencode serve` or normal local service); it is auto-discovered via `@opencode/client/service`. `OPENCODE_BASE_URL` plus `OPENCODE_PASSWORD` or `OPENCODE_AUTH_HEADER` overrides discovery.
- `OPENCODE_LOCATION` defaults to the OS temp dir so this repo's `AGENTS.md` and skills do not enter the model session context; keep the session location outside the repo.
- `COPILOT_DB_PATH` overrides the saved-session SQLite file. Default is `~/.local/share/live-meeting-copilot/sessions.db` (or under `XDG_DATA_HOME`); `:memory:` is supported.
- `OPENCODE_TITLE_MODEL` optionally overrides the model used for auto-naming; it defaults to `OPENCODE_MODEL` (Ollama). Cheap tested option: `ollama-cloud/gpt-oss:20b#low`. Titles use a transient one-shot `experimental.generate.text` call, retry the main model, then fall back to `session.generate` on the saved OpenCode session.
- Deepgram auth is scheme-sensitive: 60 s JWTs use the `bearer` WebSocket subprotocol; `API_KEY_STRATEGY=provided` returns the raw key and must use `token`.

## Invariants and gotchas

- Keep `@opencode/client` and `better-sqlite3` in `experimental.serverComponentsExternalPackages` in `next.config.mjs`; the first is ESM-only with Node service discovery, the second is a native addon.
- The SQLite connection is cached on `globalThis` so Next dev HMR does not open multiple writers; keep the store lazy (open inside `getDb()`, not at module import) so builds do not create the database file.
- Next.js patches global `fetch` in route handlers and can serve stale cached GETs (including OpenCode's `/api/info` health probe, which makes `Service.ensure()` think the service is missing and loop spawning contenders). `lib/server/opencode.ts` probes the registered service and creates the client with an explicit `cache: "no-store"` fetch; keep that bypass when touching OpenCode connection code.
- Saved-session autosave diffs serialized fields client-side and sends partial PATCHes. On load, `savedFieldsRef` must be seeded from the restored session values to avoid an immediate spurious PATCH.
- Schema version 2 added `title_source` (`auto`/`manual`) and `title_generated_at`; migration adds the columns to existing v1 databases. Manual PATCH title sets `manual`, and auto-naming skips manual or already-generated sessions unless `force: true`.
- New sessions start with a unique provisional title; auto-naming triggers once from the first meaningful transcript turns (or on stop), sends the first ~20 turns, and guards against late responses overwriting manual titles or newer summaries.
- Seed context with a real `session.prompt` ending in "Reply with exactly: CONTEXT READY", wait for an `idle` message via `message.list`, then use transient `session.generate` for suggestions/wrap-up. `session.synthetic` and `resume:false` are inbox-only and do not enter `generate` context.
- Size limits are duplicated: client constants in `app/page.tsx`, request validation in `lib/server/validate.ts`, and stricter prompt truncation in `lib/server/opencode.ts` (20k/doc, 60k context, 12k suggestion transcript, 30k summary). Update all three when changing limits.
- `.transcript` and `.suggestion-list` must remain chainable to the page scroll; do not add `overscroll-behavior: contain` back to them (it traps wheel scrolling over panels when the page overflows).
