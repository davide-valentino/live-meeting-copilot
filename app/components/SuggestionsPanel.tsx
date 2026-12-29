"use client";

import { useState } from "react";

import type {
  LanguageCode,
  LiveTranslation,
  MeetingSummary,
  ReplyLanguageCode,
  SourceLanguageCode,
  Suggestion,
  SuggestionKind,
} from "@/lib/meeting";
import {
  isBilingualConfig,
  languageLabel,
  SUGGESTION_KIND_LABELS,
} from "@/lib/meeting";

type SuggestStatus = "idle" | "loading" | "ready" | "error";
type SummaryStatus = "idle" | "loading" | "ready" | "error";

type Props = {
  suggestions: Suggestion[];
  translation: LiveTranslation | null;
  sourceLanguage: SourceLanguageCode;
  userLanguage: LanguageCode;
  replyLanguage: ReplyLanguageCode;
  status: SuggestStatus;
  error: string | null;
  note: string | null;
  lastSuggestedAt: number | null;
  autoSuggest: boolean;
  onToggleAuto: () => void;
  onSuggest: () => void;
  disabled: boolean;
  summary: MeetingSummary | null;
  summaryStatus: SummaryStatus;
  summaryError: string | null;
  onWrapUp: () => void;
  canWrapUp: boolean;
};

const KIND_COLORS: Record<SuggestionKind, string> = {
  answer: "#fbbf24",
  question: "#5b9dff",
  talking_point: "#13ef93",
  risk: "#ff7a5c",
  action: "#a78bfa",
  fact: "#4dd6d6",
  note: "#8a9aad",
};

function relativeTime(timestamp: number | null): string {
  if (!timestamp) return "not yet";
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.round(seconds / 60)}m ago`;
}

export default function SuggestionsPanel({
  suggestions,
  translation,
  sourceLanguage,
  userLanguage,
  replyLanguage,
  status,
  error,
  note,
  lastSuggestedAt,
  autoSuggest,
  onToggleAuto,
  onSuggest,
  disabled,
  summary,
  summaryStatus,
  summaryError,
  onWrapUp,
  canWrapUp,
}: Props) {
  const [copied, setCopied] = useState<string | null>(null);
  const bilingual = isBilingualConfig(
    sourceLanguage,
    userLanguage,
    replyLanguage,
  );
  const replyLangLabel =
    replyLanguage === "auto"
      ? sourceLanguage === "multi"
        ? translation?.detectedLanguage || "Speaker's language"
        : languageLabel(sourceLanguage)
      : languageLabel(replyLanguage);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => {
        setCopied((previous) => (previous === key ? null : previous));
      }, 1500);
    } catch {
      // Clipboard can be blocked; the text is still selectable.
    }
  };

  const copy = async (suggestion: Suggestion, key: string) => {
    const spoken = suggestion.say || suggestion.text;
    const gloss = suggestion.sayTranslation
      ? `\n(${languageLabel(userLanguage)}: ${suggestion.sayTranslation})`
      : "";
    const refs =
      suggestion.ref && suggestion.ref.length > 0
        ? `\n\nRef:\n- ${suggestion.ref.join("\n- ")}`
        : "";
    await copyText(key, `${suggestion.title}\n"${spoken}"${gloss}${refs}`);
  };

  return (
    <section className="panel suggestions-panel">
      <div className="panel-head">
        <div>
          <h2>Live suggestions</h2>
          <span className="muted">
            {status === "loading"
              ? "Thinking..."
              : `Updated ${relativeTime(lastSuggestedAt)}`}
          </span>
        </div>
        <label className="toggle">
          <input
            type="checkbox"
            checked={autoSuggest}
            onChange={onToggleAuto}
          />
          <span>Auto</span>
        </label>
      </div>

      <div className="suggest-actions">
        <button
          type="button"
          className="button button-small"
          onClick={onSuggest}
          disabled={disabled || status === "loading"}
        >
          {status === "loading" ? "Thinking..." : "Suggest now"}
        </button>
        <button
          type="button"
          className="ghost-button"
          onClick={onWrapUp}
          disabled={!canWrapUp || summaryStatus === "loading"}
        >
          {summaryStatus === "loading" ? "Wrapping up..." : "Wrap up"}
        </button>
      </div>

      {error && (
        <div className="panel-error" role="alert">
          {error}
        </div>
      )}
      {summaryError && (
        <div className="panel-error" role="alert">
          {summaryError}
        </div>
      )}

      <div className="suggestion-list">
        {summary && (
          <article className="summary-card">
            <div className="summary-head">
              <span className="summary-label">Wrap-up</span>
              <button
                type="button"
                className="ghost-button"
                onClick={() =>
                  navigator.clipboard.writeText(
                    [
                      summary.summary,
                      summary.decisions.length
                        ? `Decisions:\n- ${summary.decisions.join("\n- ")}`
                        : "",
                      summary.actions.length
                        ? `Actions:\n- ${summary.actions.join("\n- ")}`
                        : "",
                      summary.openQuestions.length
                        ? `Open questions:\n- ${summary.openQuestions.join("\n- ")}`
                        : "",
                    ]
                      .filter(Boolean)
                      .join("\n\n"),
                  )
                }
              >
                Copy
              </button>
            </div>
            <p>{summary.summary}</p>
            {summary.decisions.length > 0 && (
              <div className="summary-group">
                <span>Decisions</span>
                <ul>
                  {summary.decisions.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
            {summary.actions.length > 0 && (
              <div className="summary-group">
                <span>Actions</span>
                <ul>
                  {summary.actions.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
            {summary.openQuestions.length > 0 && (
              <div className="summary-group">
                <span>Open questions</span>
                <ul>
                  {summary.openQuestions.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
          </article>
        )}

        {translation && (bilingual || Boolean(translation.text)) && (
          <article className="translation-card">
            <div className="translation-head">
              <div className="translation-title-group">
                <span className="translation-label">Live translation</span>
                <span className="translation-langs">
                  {translation.detectedLanguage
                    ? `${translation.detectedLanguage} → `
                    : ""}
                  {languageLabel(userLanguage)}
                </span>
              </div>
              <button
                type="button"
                className="copy-link"
                onClick={() => void copyText("translation", translation.text)}
              >
                {copied === "translation" ? "Copied" : "Copy"}
              </button>
            </div>
            <p className="translation-text">{translation.text}</p>
          </article>
        )}

        {suggestions.map((suggestion, index) => {
          const spoken = suggestion.say || suggestion.text;
          const cardKey = `card-${index}`;
          const replyKey = `reply-${index}`;
          const isBilingualCard = bilingual || Boolean(suggestion.sayTranslation);
          const hasStructured = Boolean(
            suggestion.say ||
              suggestion.sayTranslation ||
              (suggestion.ref && suggestion.ref.length > 0),
          );
          return (
            <article
              key={`${suggestion.title}-${index}`}
              className={`suggestion-card${
                suggestion.kind === "answer" ? " suggestion-card--answer" : ""
              }`}
              style={
                {
                  "--kind": KIND_COLORS[suggestion.kind],
                } as React.CSSProperties
              }
            >
              <div className="suggestion-meta">
                <span className="kind-badge">
                  {SUGGESTION_KIND_LABELS[suggestion.kind] ?? "Note"}
                </span>
                <button
                  type="button"
                  className="copy-link"
                  onClick={() => void copy(suggestion, cardKey)}
                >
                  {copied === cardKey ? "Copied" : "Copy"}
                </button>
              </div>
              <h3>{suggestion.title}</h3>
              {suggestion.anchor && (
                <div className="suggestion-anchor">
                  <span>Asked:</span> “{suggestion.anchor}”
                </div>
              )}
              {hasStructured ? (
                <div className="suggestion-say">
                  <div className="suggestion-say-head">
                    <span className="suggestion-zone-label">
                      {isBilingualCard
                        ? `Reply · ${replyLangLabel}`
                        : "Say"}
                    </span>
                    {isBilingualCard && (
                      <button
                        type="button"
                        className="copy-link"
                        onClick={() => void copyText(replyKey, spoken)}
                      >
                        {copied === replyKey ? "Copied" : "Copy reply"}
                      </button>
                    )}
                  </div>
                  <p>“{spoken}”</p>
                  {suggestion.sayTranslation && (
                    <div className="suggestion-gloss">
                      <span>{languageLabel(userLanguage)}:</span>{" "}
                      {suggestion.sayTranslation}
                    </div>
                  )}
                </div>
              ) : (
                <p>{suggestion.text}</p>
              )}
              {suggestion.ref && suggestion.ref.length > 0 && (
                <div className="suggestion-ref">
                  <span className="suggestion-zone-label">Ref</span>
                  <ul>
                    {suggestion.ref.map((item, refIndex) => (
                      <li key={`${refIndex}-${item}`}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
              {suggestion.source && (
                <span className="suggestion-source">
                  Source: {suggestion.source}
                </span>
              )}
            </article>
          );
        })}

        {status === "loading" && suggestions.length === 0 && (
          <div className="suggestion-skeleton">
            <span />
            <span />
            <span />
          </div>
        )}

        {status !== "loading" &&
          suggestions.length === 0 &&
          !summary &&
          !translation && (
          <div className="suggestion-empty">
            <h3>No suggestions yet</h3>
            <p>
              Load a brief, start listening, and the copilot will surface
              questions, relevant facts, risks, and next actions from the
              conversation.
            </p>
            {note && <p className="suggestion-note">{note}</p>}
          </div>
        )}

        {note && (suggestions.length > 0 || translation) && (
          <p className="suggestion-note">{note}</p>
        )}
      </div>

      <div className="suggest-foot">
        Suggestions are drafts. Check facts against the brief before using them
        with stakeholders.
      </div>
    </section>
  );
}
