"use client";

import { useState, type FormEvent } from "react";

import type { MeetingSessionSummary } from "@/lib/meeting";
import { formatClock } from "@/lib/meeting";

type Props = {
  sessions: MeetingSessionSummary[];
  activeId: string | null;
  activeOpenCodeId: string | null;
  loading: boolean;
  openingId: string | null;
  error: string | null;
  saveError: string | null;
  disabled: boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => Promise<boolean>;
  onAutoName: (id: string) => Promise<boolean>;
};

function formatSessionTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function shortSessionId(id: string): string {
  const match = /^ms_([A-Za-z0-9-]{8})/.exec(id);
  if (match) return `ms_${match[1]}`;
  return id.length > 12 ? `${id.slice(0, 12)}…` : id;
}

export default function SessionsPanel({
  sessions,
  activeId,
  activeOpenCodeId,
  loading,
  openingId,
  error,
  saveError,
  disabled,
  onOpen,
  onNew,
  onDelete,
  onRename,
  onAutoName,
}: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [pending, setPending] = useState<"save" | "auto" | null>(null);
  const [autoNamingId, setAutoNamingId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const startEditing = (session: MeetingSessionSummary) => {
    setEditingId(session.id);
    setDraftTitle(session.title);
    setPending(null);
  };

  const cancelEditing = () => {
    if (pending) return;
    setEditingId(null);
    setDraftTitle("");
  };

  const submitRename = async (
    event: FormEvent<HTMLFormElement>,
    id: string,
  ) => {
    event.preventDefault();
    const clean = draftTitle.trim();
    if (!clean || pending || disabled) return;
    setPending("save");
    const ok = await onRename(id, clean);
    setPending(null);
    if (ok) {
      setEditingId(null);
      setDraftTitle("");
    }
  };

  const runAutoName = async (id: string) => {
    if (pending || autoNamingId || disabled) return;
    setPending("auto");
    const ok = await onAutoName(id);
    setPending(null);
    if (ok) {
      setEditingId(null);
      setDraftTitle("");
    }
  };

  const runQuickAutoName = async (id: string) => {
    if (pending || autoNamingId || disabled) return;
    setAutoNamingId(id);
    await onAutoName(id);
    setAutoNamingId(null);
  };

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((previous) => (previous === key ? null : previous));
      }, 1800);
    } catch {
      // Clipboard access can be unavailable; the IDs remain selectable.
    }
  };

  return (
    <section className="panel sessions-panel">
      <div className="panel-head">
        <div>
          <h2>Saved sessions</h2>
          <span className="muted">
            {loading
              ? "Loading..."
              : `${sessions.length} saved ${
                  sessions.length === 1 ? "meeting" : "meetings"
                }`}
          </span>
        </div>
        <button
          type="button"
          className="ghost-button"
          onClick={onNew}
          disabled={disabled}
          title="Start a fresh session (keeps the loaded brief)"
        >
          New
        </button>
      </div>

      <div className="session-list">
        {!loading && sessions.length === 0 && (
          <p className="muted small session-empty">
            Meetings you start are saved locally and can be reopened after a
            server or browser restart.
          </p>
        )}

        {sessions.map((session) => {
          const active = session.id === activeId;
          const opening = session.id === openingId;
          const editing = session.id === editingId;
          return (
            <div
              key={session.id}
              className={`session-row${active ? " session-row-active" : ""}`}
            >
              {editing ? (
                <form
                  className="session-edit"
                  onSubmit={(event) => void submitRename(event, session.id)}
                >
                  <input
                    className="session-edit-input"
                    value={draftTitle}
                    onChange={(event) => setDraftTitle(event.target.value)}
                    maxLength={120}
                    autoFocus
                    disabled={pending !== null}
                    aria-label={`Title for ${session.title}`}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault();
                        cancelEditing();
                      }
                    }}
                  />
                  <div className="session-edit-actions">
                    <button
                      type="submit"
                      className="session-action-button"
                      disabled={pending !== null || !draftTitle.trim()}
                    >
                      {pending === "save" ? "Saving..." : "Save"}
                    </button>
                    <button
                      type="button"
                      className="session-action-button"
                      onClick={() => void runAutoName(session.id)}
                      disabled={pending !== null}
                      title="Generate a title from the brief and opening transcript"
                    >
                      {pending === "auto" ? "Naming..." : "Auto-name"}
                    </button>
                    <button
                      type="button"
                      className="session-action-button"
                      onClick={cancelEditing}
                      disabled={pending !== null}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  className="session-open"
                  onClick={() => onOpen(session.id)}
                  disabled={disabled}
                  aria-current={active ? "true" : undefined}
                  title={`${session.title}\n${session.id}`}
                >
                  <span className="session-title">
                    {opening ? "Opening..." : session.title}
                  </span>
                  <span className="session-meta">
                    {formatSessionTime(session.updatedAt)} / {session.turnCount}{" "}
                    {session.turnCount === 1 ? "turn" : "turns"} /{" "}
                    {formatClock(session.elapsed)} /{" "}
                    <span
                      className="session-id"
                      title={`Session ID: ${session.id}`}
                    >
                      {shortSessionId(session.id)}
                    </span>
                  </span>
                  {session.preview && (
                    <span className="session-preview">{session.preview}</span>
                  )}
                  {(session.documentCount > 0 || session.hasSummary) && (
                    <span className="session-tags">
                      {session.documentCount > 0 &&
                        `${session.documentCount} ${
                          session.documentCount === 1 ? "brief" : "briefs"
                        }`}
                      {session.documentCount > 0 && session.hasSummary && " / "}
                      {session.hasSummary && "wrap-up"}
                    </span>
                  )}
                </button>
              )}
              <div className="session-actions">
                {!editing && (
                  <>
                    <button
                      type="button"
                      className="session-icon-button"
                      onClick={() => void runQuickAutoName(session.id)}
                      disabled={disabled || autoNamingId !== null}
                      aria-label={`Auto-name ${session.title}`}
                      title="Auto-name session from transcript"
                    >
                      {autoNamingId === session.id ? "…" : "✦"}
                    </button>
                    <button
                      type="button"
                      className="session-icon-button"
                      onClick={() => startEditing(session)}
                      disabled={disabled || autoNamingId !== null}
                      aria-label={`Rename ${session.title}`}
                      title="Rename or auto-name session"
                    >
                      ✎
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="session-icon-button session-delete-icon"
                  onClick={() => {
                    if (editingId === session.id) {
                      setEditingId(null);
                      setDraftTitle("");
                    }
                    onDelete(session.id);
                  }}
                  disabled={disabled || pending !== null || autoNamingId !== null}
                  aria-label={`Delete ${session.title}`}
                  title="Delete saved session"
                >
                  x
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {activeId && (
        <div className="session-details">
          <div className="session-detail-row">
            <span className="session-detail-label">Saved ID</span>
            <code className="session-detail-id">{activeId}</code>
            <button
              type="button"
              className="session-copy"
              onClick={() => void copyValue("saved", activeId)}
              aria-label="Copy saved session ID"
              title="Copy saved session ID"
            >
              {copiedKey === "saved" ? "Copied" : "Copy"}
            </button>
          </div>
          {activeOpenCodeId && (
            <div className="session-detail-row">
              <span className="session-detail-label">OpenCode</span>
              <code className="session-detail-id">{activeOpenCodeId}</code>
              <button
                type="button"
                className="session-copy"
                onClick={() => void copyValue("opencode", activeOpenCodeId)}
                aria-label="Copy OpenCode session ID"
                title="Copy OpenCode session ID"
              >
                {copiedKey === "opencode" ? "Copied" : "Copy"}
              </button>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="panel-error session-notice" role="alert">
          {error}
        </div>
      )}
      {saveError && (
        <div className="panel-error session-notice" role="alert">
          Last save failed: {saveError}
        </div>
      )}
    </section>
  );
}
