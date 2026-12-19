import { type FormEvent, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  FileDiff,
  FlaskConical,
  GitPullRequest,
  Loader2,
} from "lucide-react";

import { SAMPLE_DIFF_TEXT, SAMPLE_DIFF_TITLE } from "../data/sampleDiff";

type InputMode = "github" | "diff";

interface InputPanelProps {
  submitting: boolean;
  error: string | null;
  onClearError: () => void;
  onSubmitGithub: (prUrl: string) => Promise<void>;
  onSubmitDiff: (title: string | null, diffText: string) => Promise<void>;
  compact?: boolean;
}

export function InputPanel({
  submitting,
  error,
  onClearError,
  onSubmitGithub,
  onSubmitDiff,
  compact = false,
}: InputPanelProps) {
  const [mode, setMode] = useState<InputMode>("github");
  const [prUrl, setPrUrl] = useState("");
  const [title, setTitle] = useState("");
  const [diffText, setDiffText] = useState("");

  const handleModeChange = (next: InputMode) => {
    setMode(next);
    onClearError();
  };

  const handleLoadSample = () => {
    setMode("diff");
    setTitle(SAMPLE_DIFF_TITLE);
    setDiffText(SAMPLE_DIFF_TEXT);
    onClearError();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (mode === "github") {
      await onSubmitGithub(prUrl.trim());
    } else {
      await onSubmitDiff(title.trim() || null, diffText);
    }
  };

  const lineCount = diffText ? diffText.split("\n").length : 0;
  const byteSize = diffText ? new Blob([diffText]).size : 0;
  const canSubmit =
    !submitting && (mode === "github" ? prUrl.trim().length > 0 : diffText.trim().length > 0);

  return (
    <div className="rounded-xl border border-line bg-surface shadow-panel">
      {/* Mode toggle bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div
          role="tablist"
          aria-label="Review input source"
          className="inline-flex rounded-lg border border-line bg-canvas p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "github"}
            onClick={() => handleModeChange("github")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
              mode === "github"
                ? "bg-surface-elevated text-ink shadow-sm ring-1 ring-line-strong"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            <GitPullRequest className="h-3.5 w-3.5 text-emerald-400" />
            GitHub PR URL
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "diff"}
            onClick={() => handleModeChange("diff")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
              mode === "diff"
                ? "bg-surface-elevated text-ink shadow-sm ring-1 ring-line-strong"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            <FileDiff className="h-3.5 w-3.5 text-sky-400" />
            Paste Raw Diff
          </button>
        </div>

        <button
          type="button"
          onClick={handleLoadSample}
          className="hover-lift inline-flex items-center gap-1.5 rounded-md border border-line-strong bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-ink hover:border-emerald-500/40 hover:text-emerald-300"
        >
          <FlaskConical className="h-3.5 w-3.5 text-emerald-400" />
          Load Sample Diff
        </button>
      </div>

      <form onSubmit={handleSubmit} className={compact ? "space-y-4 p-4" : "space-y-4 p-5"}>
        {mode === "github" ? (
          <div className="space-y-2">
            <label
              htmlFor="github-pr-url"
              className="block text-xs font-medium tracking-wide text-ink-muted"
            >
              Public GitHub Pull Request URL
            </label>
            <div className="relative">
              <GitPullRequest className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
              <input
                id="github-pr-url"
                type="url"
                value={prUrl}
                onChange={(e) => {
                  setPrUrl(e.target.value);
                  if (error) onClearError();
                }}
                placeholder="https://github.com/owner/repo/pull/123"
                required
                className="w-full rounded-lg border border-line-strong bg-canvas py-2.5 pl-9 pr-3 font-mono text-[13px] text-ink placeholder:text-ink-faint transition-colors focus:border-emerald-500/60"
              />
            </div>
            <p className="text-[11px] text-ink-faint">
              Pulls PR metadata and unified diff via the GitHub REST API. Configure{" "}
              <code className="rounded bg-surface-elevated px-1 py-0.5 font-mono text-[10px] text-ink-muted">
                GITHUB_TOKEN
              </code>{" "}
              on the backend for private repos or higher rate limits.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <label
                htmlFor="raw-diff-title"
                className="mb-1.5 block text-xs font-medium tracking-wide text-ink-muted"
              >
                Review Title <span className="font-normal text-ink-faint">(optional)</span>
              </label>
              <input
                id="raw-diff-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Auth refactor or checkout hotfix"
                maxLength={500}
                className="w-full rounded-lg border border-line-strong bg-canvas px-3 py-2 text-[13px] text-ink placeholder:text-ink-faint transition-colors focus:border-emerald-500/60"
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label
                  htmlFor="raw-diff-text"
                  className="text-xs font-medium tracking-wide text-ink-muted"
                >
                  Unified{" "}
                  <code className="font-mono text-[11px] text-ink">git diff</code> Payload
                </label>
                {diffText && (
                  <span className="tabular-nums font-mono text-[11px] text-ink-faint">
                    {lineCount} lines · {(byteSize / 1024).toFixed(1)} KB
                  </span>
                )}
              </div>
              <textarea
                id="raw-diff-text"
                value={diffText}
                onChange={(e) => {
                  setDiffText(e.target.value);
                  if (error) onClearError();
                }}
                rows={compact ? 10 : 12}
                placeholder={`diff --git a/app/service.py b/app/service.py\n--- a/app/service.py\n+++ b/app/service.py\n@@ -1,2 +1,3 @@\n def run():\n+    return True`}
                spellCheck={false}
                required
                className="w-full resize-y rounded-lg border border-line-strong bg-canvas p-3 font-mono text-xs leading-relaxed text-ink placeholder:text-ink-faint/80 transition-colors focus:border-emerald-500/60"
              />
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="animate-fade-in flex items-start gap-2.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2.5 text-xs leading-relaxed text-rose-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <span className="text-[11px] text-ink-faint">
            Rules execute strictly on <span className="font-mono text-emerald-400">+added</span>{" "}
            lines.
          </span>

          <button
            type="submit"
            disabled={!canSubmit}
            className="hover-lift inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 shadow-sm hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {mode === "github" ? "Fetching & Analyzing..." : "Analyzing Diff..."}
              </>
            ) : (
              <>
                {mode === "github" ? "Analyze Pull Request" : "Analyze Diff"}
                <ArrowRight className="h-3.5 w-3.5" />
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
