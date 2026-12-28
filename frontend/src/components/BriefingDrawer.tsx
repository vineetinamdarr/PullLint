import { type ReactNode, useState } from "react";
import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  RefreshCw,
  Sparkles,
  Wrench,
  X,
} from "lucide-react";

import type { SniperIssue } from "../types/review";

interface BriefingDrawerProps {
  open: boolean;
  issue: SniperIssue | null;
  briefing: string | null;
  model: string | null;
  cached: boolean;
  loading: boolean;
  error: string | null;
  isUnconfigured: boolean;
  onClose: () => void;
  onRegenerate: () => void;
}

function renderInlineMarkdown(text: string): ReactNode[] {
  // Safe React rendering for **bold** and `code` spans without dangerouslySetInnerHTML.
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((token, idx) => {
    if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-ink">
          {token.slice(2, -2)}
        </strong>
      );
    }
    if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
      return (
        <code
          key={idx}
          className="rounded bg-surface-elevated px-1.5 py-0.5 font-mono text-[11px] text-emerald-300"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    return <span key={idx}>{token}</span>;
  });
}

function renderBriefingContent(markdown: string): ReactNode {
  const lines = markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const bullets: string[] = [];
  const otherLines: string[] = [];
  for (const line of lines) {
    const bulletMatch = line.match(/^(?:[-*]|\d+\.)\s+(.*)$/);
    if (bulletMatch) {
      bullets.push(bulletMatch[1]);
    } else {
      otherLines.push(line);
    }
  }

  if (bullets.length === 0) {
    return (
      <div className="space-y-2.5 text-xs leading-relaxed text-ink-muted">
        {lines.map((line, i) => (
          <p key={i}>{renderInlineMarkdown(line)}</p>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {otherLines.length > 0 && (
        <div className="space-y-1.5 text-xs leading-relaxed text-ink-muted">
          {otherLines.map((line, i) => (
            <p key={i}>{renderInlineMarkdown(line)}</p>
          ))}
        </div>
      )}
      <ol className="space-y-2.5">
        {bullets.map((item, i) => (
          <li
            key={i}
            className="flex gap-3 rounded-lg border border-white/10 bg-[#06090d]/90 p-3.5 text-xs leading-relaxed text-ink-muted"
          >
            <span className="tabular-nums mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/10 font-mono text-[10px] font-semibold text-emerald-300">
              {i + 1}
            </span>
            <div className="min-w-0 flex-1 break-words">{renderInlineMarkdown(item)}</div>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function BriefingDrawer({
  open,
  issue,
  briefing,
  model,
  cached,
  loading,
  error,
  isUnconfigured,
  onClose,
  onRegenerate,
}: BriefingDrawerProps) {
  const [copied, setCopied] = useState(false);

  if (!open || !issue) return null;

  const handleCopy = async () => {
    if (!briefing) return;
    try {
      await navigator.clipboard.writeText(briefing);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures.
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Issue context briefing drawer"
      onClick={onClose}
    >
      <div
        className="animate-fade-in flex h-full w-full max-w-lg flex-col border-l border-white/10 bg-[#0b1015]/[0.94] shadow-2xl backdrop-blur-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 border-b border-white/10 px-5 py-4">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-emerald-400" />
            <h2 className="truncate font-display text-sm font-semibold tracking-tight text-ink">
              Context Briefing
            </h2>
            {cached && briefing && (
              <span className="shrink-0 rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                Cached
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {briefing && (
              <button
                type="button"
                onClick={() => void handleCopy()}
                aria-label="Copy briefing markdown"
                title="Copy briefing"
                className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-elevated px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
              >
                {copied ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" />
                    <span className="text-emerald-300">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span className="hidden sm:inline">Copy</span>
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={onRegenerate}
              disabled={loading}
              aria-label="Regenerate briefing"
              title="Regenerate briefing (?refresh=true)"
              className="inline-flex items-center gap-1 rounded-md border border-emerald-400/30 bg-[#081316]/90 px-2.5 py-1 text-[11px] font-medium text-emerald-100 transition-all hover:border-cyan-300/60 hover:bg-emerald-500/15 hover:text-white hover:shadow-[0_0_16px_-4px_rgba(0,255,186,0.4)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close briefing drawer"
              className="rounded-md p-1.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Issue meta strip */}
        <div className="border-b border-white/10 bg-[#06090d]/85 px-5 py-3.5">
          <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-ink-faint">
            <span className="truncate">
              {issue.repo_full_name}#{issue.number}
            </span>
            <a
              href={issue.issue_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 items-center gap-1 text-emerald-400 hover:text-emerald-300"
            >
              <span>Open Issue</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <p className="mt-1 text-sm font-medium leading-snug text-ink">{issue.title}</p>
          {model && (
            <p className="mt-1.5 font-mono text-[10px] text-ink-faint">Model: {model}</p>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {loading ? (
            <div className="flex flex-col items-center justify-center gap-4 py-16 text-center">
              <div
                role="status"
                aria-label="Generating briefing"
                className="flex items-center gap-2 rounded-full border border-white/10 bg-[#06090d]/90 px-4 py-2.5"
              >
                <span className="thinking-dot h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.7)]" />
                <span className="thinking-dot h-2 w-2 rounded-full bg-teal-300 shadow-[0_0_8px_rgba(45,212,191,0.65)]" />
                <span className="thinking-dot h-2 w-2 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(6,182,212,0.7)]" />
              </div>
              <p className="font-mono text-[11px] tracking-wide text-ink-muted">
                Analyzing repo tree & issue context...
              </p>
            </div>
          ) : isUnconfigured ? (
            <div className="space-y-3 rounded-xl border border-amber-500/35 bg-amber-500/[0.07] p-4">
              <div className="flex items-start gap-2.5">
                <Wrench className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <div className="space-y-1.5">
                  <h3 className="font-display text-xs font-semibold text-amber-200">
                    Gemini Briefing Not Configured (HTTP 503)
                  </h3>
                  <p className="text-xs leading-relaxed text-amber-100/80">
                    Set{" "}
                    <code className="rounded bg-black/40 px-1.5 py-0.5 font-mono text-[11px] text-amber-200">
                      GEMINI_API_KEY
                    </code>{" "}
                    in your backend environment to enable on-demand 5-bullet context briefings.
                    Issue scoring, watchlists, and status tracking remain fully usable.
                  </p>
                </div>
              </div>
            </div>
          ) : error ? (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-rose-500/35 bg-rose-500/10 p-3.5 text-xs leading-relaxed text-rose-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          ) : briefing ? (
            renderBriefingContent(briefing)
          ) : (
            <div className="py-12 text-center text-xs text-ink-faint">
              No briefing generated yet. Click Refresh to analyze this issue.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
