"use client";

import type { MeetingSessionSummary } from "@/lib/meeting";
import { formatClock } from "@/lib/meeting";

type Props = {
  sessions: MeetingSessionSummary[];
  activeId: string | null;
  loading: boolean;
  openingId: string | null;
  error: string | null;
  saveError: string | null;
  disabled: boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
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

export default function SessionsPanel({
  sessions,
  activeId,
  loading,
  openingId,
  error,
  saveError,
  disabled,
  onOpen,
  onNew,
  onDelete,
}: Props) {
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
          return (
            <div
              key={session.id}
              className={`session-row${active ? " session-row-active" : ""}`}
            >
              <button
                type="button"
                className="session-open"
                onClick={() => onOpen(session.id)}
                disabled={disabled}
                aria-current={active ? "true" : undefined}
                title={session.title}
              >
                <span className="session-title">
                  {opening ? "Opening..." : session.title}
                </span>
                <span className="session-meta">
                  {formatSessionTime(session.updatedAt)} / {session.turnCount}{" "}
                  {session.turnCount === 1 ? "turn" : "turns"} /{" "}
                  {formatClock(session.elapsed)}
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
              <button
                type="button"
                className="doc-remove session-delete"
                onClick={() => onDelete(session.id)}
                disabled={disabled}
                aria-label={`Delete ${session.title}`}
                title="Delete saved session"
              >
                x
              </button>
            </div>
          );
        })}
      </div>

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
