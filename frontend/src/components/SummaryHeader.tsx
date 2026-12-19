import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ExternalLink,
  FileCode2,
  FileDiff,
  GitBranch,
  GitPullRequest,
  Info,
  ShieldAlert,
} from "lucide-react";

import type { ReviewDetail, Severity } from "../types/review";
import { RISK_META, formatFullDate } from "../utils/format";

interface SummaryHeaderProps {
  review: ReviewDetail;
  onJumpToSeverity: (severity: Severity) => void;
}

const RADIUS = 38;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function SummaryHeader({ review, onJumpToSeverity }: SummaryHeaderProps) {
  const [displayScore, setDisplayScore] = useState(0);
  const [ringReady, setRingReady] = useState(false);

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReduced) {
      setDisplayScore(review.risk_score);
      setRingReady(true);
      return;
    }

    setRingReady(false);
    setDisplayScore(0);

    const frame = requestAnimationFrame(() => {
      setRingReady(true);
    });

    const target = review.risk_score;
    const duration = 640;
    const start = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      // Ease out cubic
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplayScore(Math.round(target * eased));
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(rafId);
    };
  }, [review.id, review.risk_score]);

  const riskMeta = RISK_META[review.risk_rating];
  const progress = ringReady ? review.risk_score / 100 : 0;
  const dashOffset = CIRCUMFERENCE * (1 - progress);

  return (
    <section
      aria-label="Review risk summary"
      className="animate-fade-up rounded-xl border border-line bg-surface p-5 shadow-panel"
    >
      <div className="flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
        {/* Left: Risk gauge + identity */}
        <div className="flex items-start gap-4 sm:items-center sm:gap-5">
          <div className="relative h-24 w-24 shrink-0">
            <svg
              viewBox="0 0 96 96"
              className="h-full w-full -rotate-90"
              role="img"
              aria-label={`PR Risk Score ${review.risk_score} out of 100, ${review.risk_rating} risk`}
            >
              <circle
                cx="48"
                cy="48"
                r={RADIUS}
                fill="none"
                stroke="#1b222d"
                strokeWidth="7"
              />
              <circle
                cx="48"
                cy="48"
                r={RADIUS}
                fill="none"
                stroke={riskMeta.stroke}
                strokeWidth="7"
                strokeLinecap="round"
                strokeDasharray={CIRCUMFERENCE}
                strokeDashoffset={dashOffset}
                style={{
                  transition: "stroke-dashoffset 720ms cubic-bezier(0.22, 1, 0.36, 1)",
                  filter: `drop-shadow(0 0 8px ${riskMeta.glow})`,
                }}
              />
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className={`tabular-nums font-display text-2xl font-bold leading-none ${riskMeta.textClass}`}>
                {displayScore}
              </span>
              <span className="mt-1 font-mono text-[9px] uppercase tracking-wider text-ink-faint">
                / 100
              </span>
            </div>
          </div>

          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wider ${riskMeta.badgeClass}`}
              >
                {review.risk_rating} Risk
              </span>
              {review.source_type === "github" && review.pr_state && (
                <span className="rounded-full border border-line bg-surface-elevated px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide text-ink-muted">
                  {review.pr_state}
                </span>
              )}
              <span className="text-[11px] text-ink-faint">
                {formatFullDate(review.created_at)}
              </span>
            </div>

            <h1 className="font-display text-xl font-semibold leading-tight tracking-tight text-ink sm:text-[22px]">
              {review.title}
            </h1>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
              {review.source_type === "github" ? (
                <>
                  {review.pr_url ? (
                    <a
                      href={review.pr_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-emerald-400 hover:text-emerald-300 hover:underline"
                    >
                      <GitPullRequest className="h-3.5 w-3.5" />
                      {review.repo_owner}/{review.repo_name}#{review.pr_number}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : (
                    <span className="font-mono">
                      {review.repo_owner}/{review.repo_name}#{review.pr_number}
                    </span>
                  )}
                  {review.pr_author && (
                    <span className="font-mono text-ink-faint">@{review.pr_author}</span>
                  )}
                  {review.pr_head_branch && review.pr_base_branch && (
                    <span className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[11px] text-ink-muted">
                      <GitBranch className="h-3 w-3 text-ink-faint" />
                      {review.pr_head_branch}
                      <span className="text-ink-faint">→</span>
                      {review.pr_base_branch}
                    </span>
                  )}
                </>
              ) : (
                <span className="inline-flex items-center gap-1.5 font-mono text-sky-300">
                  <FileDiff className="h-3.5 w-3.5" />
                  Raw unified diff
                </span>
              )}
            </div>

            <p className="text-xs text-ink-faint">{riskMeta.description}</p>
          </div>
        </div>

        {/* Right: Severity & diff metrics */}
        <div className="flex flex-col gap-2.5 md:items-end">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onJumpToSeverity("critical")}
              className="hover-lift inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/15"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              <span className="tabular-nums font-mono font-semibold">{review.critical_count}</span>
              <span className="text-rose-200/80">Critical</span>
            </button>

            <button
              type="button"
              onClick={() => onJumpToSeverity("warning")}
              className="hover-lift inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/15"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              <span className="tabular-nums font-mono font-semibold">{review.warning_count}</span>
              <span className="text-amber-200/80">Warning</span>
            </button>

            <button
              type="button"
              onClick={() => onJumpToSeverity("info")}
              className="hover-lift inline-flex items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/15"
            >
              <Info className="h-3.5 w-3.5" />
              <span className="tabular-nums font-mono font-semibold">{review.info_count}</span>
              <span className="text-sky-200/80">Info</span>
            </button>
          </div>

          <div className="tabular-nums flex items-center gap-3 font-mono text-xs text-ink-muted">
            <span className="inline-flex items-center gap-1">
              <FileCode2 className="h-3.5 w-3.5 text-ink-faint" />
              {review.total_files} {review.total_files === 1 ? "file" : "files"}
            </span>
            <span className="h-3 w-px bg-line-strong" />
            <span className="text-emerald-400">+{review.total_additions}</span>
            <span className="text-rose-400">-{review.total_deletions}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
