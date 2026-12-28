import { useState } from "react";
import {
  Check,
  CloudUpload,
  FileDiff,
  GitPullRequest,
  Loader2,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";

import type { HistoryItem } from "../types/review";
import { RISK_META, formatRelativeTime } from "../utils/format";

interface SidebarProps {
  reviews: HistoryItem[];
  activeReviewKey: string | null;
  loading: boolean;
  isAuthenticated: boolean;
  guestClaimCount: number;
  claiming: boolean;
  claimNotice: string | null;
  search: string;
  minRisk: number;
  deletingKey: string | null;
  onSearchChange: (value: string) => void;
  onMinRiskChange: (value: number) => void;
  onSelectReview: (item: HistoryItem) => void;
  onDeleteReview: (item: HistoryItem) => void;
  onClaimGuestReviews: () => void;
  onNewReview: () => void;
  onCloseMobile?: () => void;
}

const RISK_FILTERS = [
  { label: "All", value: 0 },
  { label: "Med+", value: 25 },
  { label: "High", value: 60 },
];

export function Sidebar({
  reviews,
  activeReviewKey,
  loading,
  isAuthenticated,
  guestClaimCount,
  claiming,
  claimNotice,
  search,
  minRisk,
  deletingKey,
  onSearchChange,
  onMinRiskChange,
  onSelectReview,
  onDeleteReview,
  onClaimGuestReviews,
  onNewReview,
  onCloseMobile,
}: SidebarProps) {
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  return (
    <aside className="flex h-full w-full flex-col border-r border-line bg-surface">
      <div className="flex items-center justify-between border-b border-line px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate font-display text-sm font-semibold tracking-tight text-ink">
            My Reviews
          </h2>
          <span className="tabular-nums rounded-full border border-line bg-surface-elevated px-2 py-0.5 font-mono text-[11px] text-ink-muted">
            {reviews.length}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onNewReview}
            className="hover-lift inline-flex items-center gap-1.5 rounded-md border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-1 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
          >
            <Plus className="h-3.5 w-3.5" />
            New
          </button>
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close review history"
              className="rounded-md p-1 text-ink-muted hover:bg-surface-hover hover:text-ink lg:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Scope indicator + optional one-click Claim banner */}
      <div className="border-b border-white/10 px-3 py-2">
        <div className="flex items-center justify-between text-[11px] text-ink-faint">
          <span>{isAuthenticated ? "Account DB · Synced" : "Guest · Local browser only"}</span>
          {!isAuthenticated && (
            <span className="rounded border border-white/10 bg-[#0E1116] px-1.5 py-px text-[10px] text-ink-muted">
              localStorage
            </span>
          )}
        </div>

        {isAuthenticated && guestClaimCount > 0 && (
          <div className="mt-2 rounded-lg border border-emerald-500/35 bg-emerald-500/[0.08] p-2.5">
            <p className="text-[11px] leading-snug text-emerald-200">
              Found <strong className="tabular-nums font-semibold">{guestClaimCount}</strong> guest{" "}
              {guestClaimCount === 1 ? "review" : "reviews"} in this browser.
            </p>
            <button
              type="button"
              disabled={claiming}
              onClick={onClaimGuestReviews}
              className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-emerald-500 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-950 transition-colors hover:bg-emerald-400 disabled:opacity-60"
            >
              {claiming ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CloudUpload className="h-3.5 w-3.5" />
              )}
              <span>
                Claim {guestClaimCount} guest {guestClaimCount === 1 ? "review" : "reviews"}
              </span>
            </button>
          </div>
        )}

        {claimNotice && (
          <p className="mt-2 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-300">
            {claimNotice}
          </p>
        )}
      </div>

      <div className="space-y-2.5 border-b border-line p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
          <input
            type="text"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search repo, title..."
            aria-label="Search my reviews"
            className="w-full rounded-md border border-line bg-canvas py-1.5 pl-8 pr-7 text-xs text-ink placeholder:text-ink-faint transition-colors focus:border-emerald-500/50"
          />
          {search && (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-faint hover:text-ink"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-3 gap-1 rounded-md border border-line bg-canvas p-0.5">
          {RISK_FILTERS.map((filter) => {
            const active = minRisk === filter.value;
            return (
              <button
                key={filter.value}
                type="button"
                onClick={() => onMinRiskChange(filter.value)}
                className={`rounded px-2 py-1 text-[11px] font-medium transition-all ${
                  active
                    ? "bg-surface-elevated text-ink shadow-sm ring-1 ring-line-strong"
                    : "text-ink-muted hover:text-ink"
                }`}
              >
                {filter.label}
                {filter.value > 0 && (
                  <span className="ml-1 font-mono text-[10px] text-ink-faint">
                    {filter.value}+
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2">
        {loading ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-ink-muted">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Loading reviews...</span>
          </div>
        ) : reviews.length === 0 ? (
          <div className="px-3 py-10 text-center">
            <p className="text-xs font-medium text-ink-muted">
              {search || minRisk > 0 ? "No reviews match these filters." : "No saved reviews yet."}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-faint">
              {search || minRisk > 0
                ? "Clear the search or risk filter to see all scans."
                : isAuthenticated
                ? "Analyze a GitHub PR or load the sample diff to save it to your account."
                : "Guest reviews are stored locally in this browser. Sign in with GitHub to sync."}
            </p>
          </div>
        ) : (
          <ul className="space-y-1">
            {reviews.map((review) => {
              const isActive = review.key === activeReviewKey;
              const isConfirming = confirmDeleteKey === review.key;
              const isDeleting = deletingKey === review.key;
              const riskStyle = RISK_META[review.riskRating];

              return (
                <li
                  key={review.key}
                  className={`group relative rounded-lg border transition-all ${
                    isActive
                      ? "border-emerald-500/35 bg-surface-elevated shadow-[inset_2px_0_0_#10b981]"
                      : "border-transparent hover:border-line hover:bg-surface-hover/70"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectReview(review)}
                    className="w-full px-3 py-2.5 pr-9 text-left"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {review.sourceType === "github" ? (
                          <GitPullRequest className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        ) : (
                          <FileDiff className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                        )}
                        <span className="truncate text-[13px] font-medium leading-snug text-ink">
                          {review.title}
                        </span>
                      </div>
                      <span
                        className={`tabular-nums shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${riskStyle.badgeClass}`}
                        title={`Risk Score ${review.riskScore} (${review.riskRating})`}
                      >
                        {review.riskScore}
                      </span>
                    </div>

                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-ink-faint">
                      <span className="truncate font-mono">{review.repoLabel}</span>
                      <span className="shrink-0">{formatRelativeTime(review.createdAt)}</span>
                    </div>

                    <div className="mt-1.5 flex items-center justify-between text-[11px]">
                      <div className="tabular-nums flex items-center gap-1.5 font-mono">
                        <span className="text-emerald-400">+{review.totalAdditions}</span>
                        <span className="text-rose-400">-{review.totalDeletions}</span>
                      </div>
                      <div className="tabular-nums flex items-center gap-1.5 font-mono text-[10px]">
                        {review.criticalCount > 0 && (
                          <span className="text-rose-400">{review.criticalCount}C</span>
                        )}
                        {review.warningCount > 0 && (
                          <span className="text-amber-400">{review.warningCount}W</span>
                        )}
                        {review.infoCount > 0 && (
                          <span className="text-sky-400">{review.infoCount}I</span>
                        )}
                        {review.criticalCount === 0 &&
                          review.warningCount === 0 &&
                          review.infoCount === 0 && (
                            <span className="text-emerald-400/80">Clean</span>
                          )}
                      </div>
                    </div>
                  </button>

                  {/* Two-step inline delete control */}
                  <div className="absolute right-1.5 top-2 flex items-center gap-0.5">
                    {isDeleting ? (
                      <span className="p-1 text-ink-faint">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      </span>
                    ) : isConfirming ? (
                      <div className="flex items-center gap-0.5 rounded border border-rose-500/40 bg-canvas px-0.5 py-0.5 shadow-lg">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteKey(null);
                            onDeleteReview(review);
                          }}
                          aria-label={`Confirm delete ${review.title}`}
                          title="Confirm delete"
                          className="rounded p-0.5 text-rose-400 hover:bg-rose-500/20"
                        >
                          <Check className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteKey(null);
                          }}
                          aria-label="Cancel delete"
                          title="Cancel"
                          className="rounded p-0.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteKey(review.key);
                        }}
                        aria-label={`Delete ${review.title}`}
                        title="Delete review"
                        className="rounded p-1 text-ink-faint opacity-0 transition-opacity hover:bg-rose-500/15 hover:text-rose-300 focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
