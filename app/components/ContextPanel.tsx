"use client";

import { useRef, useState } from "react";

import type { ContextDocument, ContextSession } from "@/lib/meeting";
import { countWords } from "@/lib/meeting";

type ContextStatus = "idle" | "loading" | "ready" | "error";

type Props = {
  documents: ContextDocument[];
  onAddFiles: (files: File[]) => void;
  onAddPaste: (name: string, text: string) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  context: ContextSession | null;
  status: ContextStatus;
  error: string | null;
  dirty: boolean;
  onReload: () => void;
  disabled: boolean;
  model: string | null;
  openCodeOk: boolean | null;
};

const ACCEPTED_EXTENSIONS =
  ".txt,.md,.markdown,.csv,.json,text/plain,text/markdown,application/json";

export default function ContextPanel({
  documents,
  onAddFiles,
  onAddPaste,
  onRemove,
  onClear,
  context,
  status,
  error,
  dirty,
  onReload,
  disabled,
  model,
  openCodeOk,
}: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteName, setPasteName] = useState("");
  const [pasteText, setPasteText] = useState("");

  const chars = documents.reduce(
    (total, document) => total + document.text.length,
    0,
  );
  const words = documents.reduce(
    (total, document) => total + countWords(document.text),
    0,
  );
  const approxTokens = Math.round(chars / 4);

  const addPaste = () => {
    if (!pasteText.trim()) return;
    onAddPaste(
      pasteName.trim() || `Pasted note ${documents.length + 1}`,
      pasteText,
    );
    setPasteName("");
    setPasteText("");
    setPasteOpen(false);
  };

  return (
    <section className="panel context-panel">
      <div className="panel-head">
        <div>
          <h2>Meeting context</h2>
          <span className="muted">
            {documents.length === 0
              ? "Brief, agenda, notes"
              : `${documents.length} ${
                  documents.length === 1 ? "document" : "documents"
                }`}
          </span>
        </div>
        {documents.length > 0 && (
          <button
            type="button"
            className="ghost-button"
            onClick={onClear}
            disabled={disabled}
          >
            Clear
          </button>
        )}
      </div>

      <div className="context-body">
        <div
          className={`drop-zone ${dragging ? "drop-zone-active" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            if (disabled) return;
            const files = Array.from(event.dataTransfer.files);
            if (files.length > 0) onAddFiles(files);
          }}
          onClick={() => {
            if (!disabled) inputRef.current?.click();
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              if (!disabled) inputRef.current?.click();
            }
          }}
        >
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={ACCEPTED_EXTENSIONS}
            className="file-input"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              if (files.length > 0) onAddFiles(files);
            }}
          />
          <span className="drop-icon" aria-hidden="true">
            +
          </span>
          <span className="drop-title">Drop .txt or .md files</span>
          <span className="drop-sub">or click to browse / paste notes below</span>
        </div>

        <button
          type="button"
          className="paste-toggle"
          onClick={() => setPasteOpen((value) => !value)}
          disabled={disabled}
        >
          {pasteOpen ? "Close paste box" : "Paste text instead"}
        </button>

        {pasteOpen && (
          <div className="paste-box">
            <input
              value={pasteName}
              onChange={(event) => setPasteName(event.target.value)}
              placeholder="Note name (optional)"
              aria-label="Note name"
              disabled={disabled}
            />
            <textarea
              value={pasteText}
              onChange={(event) => setPasteText(event.target.value)}
              placeholder="Paste the meeting brief, agenda, account notes, or stakeholder email..."
              rows={6}
              aria-label="Pasted meeting context"
              disabled={disabled}
            />
            <button
              type="button"
              className="button button-small"
              onClick={addPaste}
              disabled={disabled || !pasteText.trim()}
            >
              Add to context
            </button>
          </div>
        )}

        {documents.length > 0 && (
          <div className="doc-list">
            {documents.map((document) => (
              <div className="doc-row" key={document.id}>
                <div className="doc-info">
                  <span className="doc-name" title={document.name}>
                    {document.name}
                  </span>
                  <span className="doc-meta">
                    {document.text.length.toLocaleString()} chars
                  </span>
                </div>
                <button
                  type="button"
                  className="doc-remove"
                  onClick={() => onRemove(document.id)}
                  aria-label={`Remove ${document.name}`}
                  disabled={disabled}
                >
                  x
                </button>
              </div>
            ))}
            <div className="doc-total">
              {words.toLocaleString()} words / ~
              {approxTokens.toLocaleString()} tokens
            </div>
          </div>
        )}

        <div className={`context-status context-status-${status}`}>
          {status === "loading" && (
            <>
              <span className="status-dot status-dot-loading" />
              Preparing context with OpenCode. This can take a few seconds.
            </>
          )}
          {status === "ready" && context && (
            <>
              <span className="status-dot status-dot-ready" />
              <span>
                {context.documents.length === 0
                  ? "No brief loaded / transcript only"
                  : `Loaded ${context.documents.length} ${
                      context.documents.length === 1 ? "document" : "documents"
                    } / ${context.chars.toLocaleString()} chars`}
              </span>
            </>
          )}
          {status === "idle" && (
            <>
              <span className="status-dot" />
              Context is loaded when you start listening.
            </>
          )}
          {status === "error" && (
            <>
              <span className="status-dot status-dot-error" />
              <span>Context is not available.</span>
            </>
          )}
        </div>

        {error && (
          <div className="panel-error context-error" role="alert">
            {error}
          </div>
        )}

        {dirty && status !== "loading" && (
          <button
            type="button"
            className="button button-secondary button-full"
            onClick={onReload}
            disabled={disabled}
          >
            Apply changed context
          </button>
        )}

        {status === "ready" && !dirty && (
          <button
            type="button"
            className="paste-toggle"
            onClick={onReload}
            disabled={disabled}
          >
            Reload context
          </button>
        )}

        <div className="context-model">
          <span
            className={`health-dot ${
              openCodeOk === true
                ? "health-ok"
                : openCodeOk === false
                  ? "health-bad"
                  : ""
            }`}
          />
          <span>
            {openCodeOk === false
              ? "OpenCode unavailable"
              : openCodeOk === true
                ? "OpenCode connected"
                : "Checking OpenCode"}
            {model ? ` / ${model}` : ""}
          </span>
        </div>

        <p className="context-privacy">
          Documents stay in this browser until a meeting starts. Saved sessions
          (briefs, transcripts, suggestions) are written to a local SQLite file
          on this machine and sent only to your local OpenCode server.
        </p>
      </div>
    </section>
  );
}
