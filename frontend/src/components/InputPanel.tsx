import { type FormEvent, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  FileDiff,
  FlaskConical,
  GitPullRequest,
  Loader2,
  SlidersHorizontal,
} from "lucide-react";

import { SAMPLE_DIFF_TEXT, SAMPLE_DIFF_TITLE } from "../data/sampleDiff";
import type { ReviewJobEvent } from "../types/review";
import SpecularButton from "./SpecularButton";

type InputMode = "github" | "diff";

interface InputPanelProps {
  submitting: boolean;
  error: string | null;
  jobProgress?: ReviewJobEvent | null;
  onClearError: () => void;
  onSubmitGithub: (prUrl: string, useBackgroundJob: boolean) => Promise<void>;
  onSubmitDiff: (
    title: string | null,
    diffText: string,
    policyYaml: string | null,
    useBackgroundJob: boolean
  ) => Promise<void>;
  compact?: boolean;
}

const STAGE_LABELS: Record<string, string> = {
  queued: "Queued in worker pipeline",
  fetching_pr: "Fetching PR metadata, diff & .pulllint.yml",
  validating_diff: "Validating diff payload",
  parsing_diff: "Parsing hunks and line numbers",
  running_rules: "Running AST, secrets, security & dependency rules",
  persisting: "Persisting review and fingerprints",
  completed: "Analysis complete",
  failed: "Analysis failed",
};

export function InputPanel({
  submitting,
  error,
  jobProgress,
  onClearError,
  onSubmitGithub,
  onSubmitDiff,
  compact = false,
}: InputPanelProps) {
  const [mode, setMode] = useState<InputMode>("github");
  const [prUrl, setPrUrl] = useState("");
  const [title, setTitle] = useState("");
  const [diffText, setDiffText] = useState("");
  const [policyOpen, setPolicyOpen] = useState(false);
  const [policyYaml, setPolicyYaml] = useState("");
  const [useBackgroundJob, setUseBackgroundJob] = useState(true);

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
      await onSubmitGithub(prUrl.trim(), useBackgroundJob);
    } else {
      await onSubmitDiff(
        title.trim() || null,
        diffText,
        policyYaml.trim() || null,
        useBackgroundJob
      );
    }
  };

  const lineCount = diffText ? diffText.split("\n").length : 0;
  const byteSize = diffText ? new Blob([diffText]).size : 0;
  const canSubmit =
    !submitting && (mode === "github" ? prUrl.trim().length > 0 : diffText.trim().length > 0);
  const stageLabel = jobProgress?.stage ? STAGE_LABELS[jobProgress.stage] ?? jobProgress.stage : "";
  const pct = Math.max(0, Math.min(100, jobProgress?.progress ?? 0));

  return (
    <div className="rounded-xl border border-line bg-surface shadow-panel">
      {/* Mode toggle bar */}
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2.5 overflow-visible border-b border-line px-4 py-3">
        <div
          role="tablist"
          aria-label="Review input source"
          className="inline-flex flex-wrap items-center gap-2 overflow-visible"
        >
          <SpecularButton
            type="button"
            role="tab"
            aria-selected={mode === "github"}
            onClick={() => handleModeChange("github")}
            size="sm"
            radius={10}
            tint={mode === "github" ? "#00ffba" : "#ffffff"}
            tintOpacity={mode === "github" ? 0.1 : 0.04}
            textColor="#f5f5f5"
            lineColor="#00ffba"
            baseColor={mode === "github" ? "#0068ff" : "#525252"}
            intensity={mode === "github" ? 1 : 0.9}
            idleIntensity={mode === "github" ? 0.45 : 0.3}
            shineSize={10}
            shineFade={34}
            thickness={1.2}
            glow={0.85}
            followMouse
            proximity={220}
            className={`specular-button--toolbar${mode === "github" ? " specular-button--toolbar-active" : ""}`}
          >
            <GitPullRequest className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span>GitHub PR URL</span>
          </SpecularButton>

          <SpecularButton
            type="button"
            role="tab"
            aria-selected={mode === "diff"}
            onClick={() => handleModeChange("diff")}
            size="sm"
            radius={10}
            tint={mode === "diff" ? "#00ffba" : "#ffffff"}
            tintOpacity={mode === "diff" ? 0.1 : 0.04}
            textColor="#f5f5f5"
            lineColor="#00ffba"
            baseColor={mode === "diff" ? "#0068ff" : "#525252"}
            intensity={mode === "diff" ? 1 : 0.9}
            idleIntensity={mode === "diff" ? 0.45 : 0.3}
            shineSize={10}
            shineFade={34}
            thickness={1.2}
            glow={0.85}
            followMouse
            proximity={220}
            className={`specular-button--toolbar${mode === "diff" ? " specular-button--toolbar-active" : ""}`}
          >
            <FileDiff className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <span>Paste Raw Diff</span>
          </SpecularButton>
        </div>

        <SpecularButton
          type="button"
          onClick={handleLoadSample}
          size="sm"
          radius={10}
          tint="#ffffff"
          tintOpacity={0.04}
          textColor="#f5f5f5"
          lineColor="#00ffba"
          baseColor="#525252"
          intensity={0.9}
          idleIntensity={0.3}
          shineSize={10}
          shineFade={34}
          thickness={1.2}
          glow={0.85}
          followMouse
          proximity={220}
          className="specular-button--toolbar"
        >
          <FlaskConical className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span>Load Sample Diff</span>
        </SpecularButton>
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
              Automatically caches responses with ETag revalidation and loads{" "}
              <code className="rounded bg-surface-elevated px-1 py-0.5 font-mono text-[10px] text-ink-muted">
                .pulllint.yml
              </code>{" "}
              from the PR base branch when present.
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
                rows={compact ? 9 : 11}
                placeholder={`diff --git a/app/service.py b/app/service.py\n--- a/app/service.py\n+++ b/app/service.py\n@@ -1,2 +1,3 @@\n def run():\n+    return True`}
                spellCheck={false}
                required
                className="w-full resize-y rounded-lg border border-line-strong bg-canvas p-3 font-mono text-xs leading-relaxed text-ink placeholder:text-ink-faint/80 transition-colors focus:border-emerald-500/60"
              />
            </div>

            {/* Optional .pulllint.yml policy editor */}
            <div className="rounded-lg border border-line bg-canvas/60">
              <button
                type="button"
                onClick={() => setPolicyOpen((prev) => !prev)}
                className="flex w-full items-center justify-between px-3 py-2 text-left text-xs text-ink-muted hover:text-ink"
              >
                <span className="inline-flex items-center gap-1.5">
                  {policyOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 text-ink-faint" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-ink-faint" />
                  )}
                  <SlidersHorizontal className="h-3.5 w-3.5 text-emerald-400" />
                  Optional{" "}
                  <code className="font-mono text-[11px] text-ink">.pulllint.yml</code> Policy
                </span>
                {policyYaml.trim() && (
                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                    Active
                  </span>
                )}
              </button>
              {policyOpen && (
                <div className="border-t border-line p-3">
                  <textarea
                    value={policyYaml}
                    onChange={(e) => {
                      setPolicyYaml(e.target.value);
                      if (error) onClearError();
                    }}
                    rows={5}
                    placeholder={`ignore_paths:\n  - "tests/**"\nseverity_overrides:\n  HYG001: info\nfail_on_risk_score: 60`}
                    spellCheck={false}
                    aria-label="Optional PullLint YAML policy"
                    className="w-full resize-y rounded-md border border-line-strong bg-surface p-2.5 font-mono text-[11px] leading-relaxed text-ink placeholder:text-ink-faint/75 focus:border-emerald-500/60"
                  />
                </div>
              )}
            </div>
          </div>
        )}

        {/* Live SSE Job Progress Banner */}
        {submitting && jobProgress && (
          <div className="animate-fade-in space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-500/[0.06] px-3.5 py-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-2 font-medium text-emerald-200">
                <Activity className="h-3.5 w-3.5 animate-pulse text-emerald-400" />
                {stageLabel || jobProgress.status}
              </span>
              <span className="tabular-nums font-mono text-[11px] font-semibold text-emerald-300">
                {pct}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-canvas">
              <div
                className="h-full rounded-full bg-emerald-400 transition-all duration-300 ease-out"
                style={{ width: `${pct}%` }}
              />
            </div>
            <div className="font-mono text-[10px] text-ink-faint">
              job {jobProgress.id.slice(0, 8)} · status: {jobProgress.status}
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

        <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 overflow-visible pt-1">
          <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-ink-muted select-none">
            <input
              type="checkbox"
              checked={useBackgroundJob}
              onChange={(e) => setUseBackgroundJob(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-line-strong bg-canvas accent-emerald-500"
            />
            <span>Background job (live SSE)</span>
          </label>

          <SpecularButton
            type="submit"
            disabled={!canSubmit}
            size="md"
            radius={12}
            tint="#00ffba"
            tintOpacity={0.14}
            textColor="#ecfdf5"
            lineColor="#00ffba"
            baseColor="#0068ff"
            intensity={1.15}
            idleIntensity={0.4}
            shineSize={12}
            shineFade={34}
            thickness={1.4}
            glow={1}
            followMouse
            proximity={260}
            className="specular-button--primary"
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                <span>
                  {useBackgroundJob
                    ? "Running Job..."
                    : mode === "github"
                    ? "Fetching & Analyzing..."
                    : "Analyzing Diff..."}
                </span>
              </>
            ) : (
              <>
                <span>{mode === "github" ? "Analyze Pull Request" : "Analyze Diff"}</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0" />
              </>
            )}
          </SpecularButton>
        </div>
      </form>
    </div>
  );
}
