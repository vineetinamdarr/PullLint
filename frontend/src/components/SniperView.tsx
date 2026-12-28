import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  BookmarkCheck,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Crosshair,
  ExternalLink,
  Filter,
  GitMerge,
  Github,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";

import {
  ApiError,
  createWatchlist,
  deleteWatchlist,
  fetchSniperIssues,
  generateIssueBriefing,
  listWatchlists,
  trackSniperIssue,
  updateTrackedIssueStatus,
} from "../api/client";
import type {
  GSoCFitLabel,
  RepoMetrics,
  SniperIssue,
  TrackedIssueStatus,
  Watchlist,
} from "../types/review";
import { formatRelativeTime } from "../utils/format";
import { BriefingDrawer } from "./BriefingDrawer";
import { CipherReveal } from "./CipherReveal";
import { GlitchText } from "./GlitchText";
import { PipelineStrip } from "./PipelineStrip";
import StrokeText from "./StrokeText";

interface SniperViewProps {
  isAuthenticated: boolean;
  authLoading: boolean;
  onLoginWithGitHub: () => void;
}

type FitFilter = "all" | "high" | "moderate" | "low";
type StatusFilter = "all" | "untracked" | TrackedIssueStatus;

const FIT_BADGE_META: Record<
  GSoCFitLabel,
  { badgeClass: string; barClass: string; dialColor: string; trackColor: string }
> = {
  "High Fit": {
    badgeClass: "border-emerald-500/35 bg-emerald-500/12 text-emerald-300",
    barClass: "bg-emerald-400",
    dialColor: "#10b981",
    trackColor: "rgba(16, 185, 129, 0.16)",
  },
  Moderate: {
    badgeClass: "border-amber-500/35 bg-amber-500/12 text-amber-300",
    barClass: "bg-amber-400",
    dialColor: "#f59e0b",
    trackColor: "rgba(245, 158, 11, 0.16)",
  },
  "Low / Risky": {
    badgeClass: "border-slate-500/35 bg-slate-500/12 text-rose-300",
    barClass: "bg-rose-400/85",
    dialColor: "#fb7185",
    trackColor: "rgba(148, 163, 184, 0.2)",
  },
};

function ScoreDial({
  score,
  dialColor,
  trackColor,
}: {
  score: number;
  dialColor: string;
  trackColor: string;
}) {
  const clamped = Math.max(0, Math.min(100, score));
  const r = 15;
  const circumference = 2 * Math.PI * r;
  const arcLength = (circumference * 240) / 360;
  const filledLength = (arcLength * clamped) / 100;

  return (
    <svg
      width="36"
      height="36"
      viewBox="0 0 40 40"
      aria-hidden="true"
      className="shrink-0"
    >
      <g transform="rotate(150 20 20)">
        <circle
          cx="20"
          cy="20"
          r={r}
          fill="none"
          stroke={trackColor}
          strokeWidth="3.2"
          strokeDasharray={`${arcLength} ${circumference}`}
          strokeLinecap="round"
        />
        <circle
          cx="20"
          cy="20"
          r={r}
          fill="none"
          stroke={dialColor}
          strokeWidth="3.2"
          strokeDasharray={`${filledLength} ${circumference}`}
          strokeLinecap="round"
          className="transition-[stroke-dasharray] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
        />
      </g>
      <circle cx="20" cy="20" r="2.2" fill={dialColor} opacity="0.85" />
    </svg>
  );
}

const STATUS_OPTIONS: Array<{ value: TrackedIssueStatus; label: string; activeClass: string }> = [
  {
    value: "new",
    label: "New",
    activeClass: "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/35",
  },
  {
    value: "working",
    label: "Working",
    activeClass: "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/35",
  },
  {
    value: "dismissed",
    label: "Dismissed",
    activeClass: "bg-zinc-500/20 text-zinc-300 ring-1 ring-zinc-500/35",
  },
];

const SNIPER_SPECS = [
  { label: "Noise Filter", value: "Auto-Skip", detail: "Assigned · linked PRs · claim comments" },
  { label: "Fit Scoring", value: "0-100 pts", detail: "Recency · latency · unclaimed · scope" },
  { label: "Cheat Sheet", value: "5 Bullets", detail: "File tree + Gemini on-demand briefing" },
];

export function SniperView({ isAuthenticated, authLoading, onLoginWithGitHub }: SniperViewProps) {
  const [watchlists, setWatchlists] = useState<Watchlist[]>([]);
  const [selectedWatchlistId, setSelectedWatchlistId] = useState<number | null>(null);
  const [watchlistsLoading, setWatchlistsLoading] = useState(false);

  const [repoInput, setRepoInput] = useState("");
  const [labelsInput, setLabelsInput] = useState("");
  const [addingRepo, setAddingRepo] = useState(false);
  const [watchlistError, setWatchlistError] = useState<string | null>(null);
  const [confirmDeleteWlId, setConfirmDeleteWlId] = useState<number | null>(null);
  const [deletingWlId, setDeletingWlId] = useState<number | null>(null);

  const [issues, setIssues] = useState<SniperIssue[]>([]);
  const [filteredNoiseCount, setFilteredNoiseCount] = useState(0);
  const [repoMetrics, setRepoMetrics] = useState<Record<string, RepoMetrics>>({});
  const [repoErrors, setRepoErrors] = useState<Array<{ repo_full_name: string; error: string }>>([]);
  const [issuesLoading, setIssuesLoading] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);

  const [fitFilter, setFitFilter] = useState<FitFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedScores, setExpandedScores] = useState<Record<string, boolean>>({});
  const [mutatingUrl, setMutatingUrl] = useState<string | null>(null);

  // Briefing drawer state
  const [briefingOpen, setBriefingOpen] = useState(false);
  const [briefingIssue, setBriefingIssue] = useState<SniperIssue | null>(null);
  const [briefingText, setBriefingText] = useState<string | null>(null);
  const [briefingModel, setBriefingModel] = useState<string | null>(null);
  const [briefingCached, setBriefingCached] = useState(false);
  const [briefingLoading, setBriefingLoading] = useState(false);
  const [briefingError, setBriefingError] = useState<string | null>(null);
  const [briefingUnconfigured, setBriefingUnconfigured] = useState(false);

  const loadIssues = useCallback(async (watchlistId: number | null) => {
    setIssuesLoading(true);
    setFeedError(null);
    try {
      const data = await fetchSniperIssues(watchlistId);
      setIssues(data.issues);
      setFilteredNoiseCount(data.filtered_noise_count);
      setRepoMetrics(data.repo_metrics);
      setRepoErrors(data.errors);
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : "Failed to load Sniper issues.");
    } finally {
      setIssuesLoading(false);
    }
  }, []);

  const loadWatchlists = useCallback(async () => {
    setWatchlistsLoading(true);
    setWatchlistError(null);
    try {
      const items = await listWatchlists();
      setWatchlists(items);
      return items;
    } catch (err) {
      setWatchlistError(err instanceof Error ? err.message : "Failed to load watchlists.");
      return [];
    } finally {
      setWatchlistsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    void (async () => {
      const items = await loadWatchlists();
      if (!active) return;
      if (items.length > 0) {
        await loadIssues(null);
      } else {
        setIssues([]);
        setFilteredNoiseCount(0);
        setRepoMetrics({});
        setRepoErrors([]);
      }
    })();
    return () => {
      active = false;
    };
  }, [isAuthenticated, loadIssues, loadWatchlists]);

  useEffect(() => {
    if (!briefingOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setBriefingOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [briefingOpen]);

  const handleAddWatchlist = async (e: FormEvent) => {
    e.preventDefault();
    const cleanedRepo = repoInput.trim();
    if (!cleanedRepo || addingRepo) return;

    const labels = labelsInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    setAddingRepo(true);
    setWatchlistError(null);
    try {
      const created = await createWatchlist(cleanedRepo, labels);
      setRepoInput("");
      setLabelsInput("");
      setWatchlists((prev) =>
        prev.some((row) => row.id === created.id) ? prev : [created, ...prev]
      );
      await loadIssues(selectedWatchlistId);
    } catch (err) {
      setWatchlistError(err instanceof Error ? err.message : "Failed to add repository.");
    } finally {
      setAddingRepo(false);
    }
  };

  const handleDeleteWatchlist = async (id: number) => {
    setDeletingWlId(id);
    setWatchlistError(null);
    try {
      await deleteWatchlist(id);
      const nextList = watchlists.filter((item) => item.id !== id);
      setWatchlists(nextList);
      const nextSelected = selectedWatchlistId === id ? null : selectedWatchlistId;
      setSelectedWatchlistId(nextSelected);
      if (nextList.length > 0) {
        await loadIssues(nextSelected);
      } else {
        setIssues([]);
        setFilteredNoiseCount(0);
        setRepoMetrics({});
        setRepoErrors([]);
      }
    } catch (err) {
      setWatchlistError(err instanceof Error ? err.message : "Failed to remove repository.");
    } finally {
      setDeletingWlId(null);
      setConfirmDeleteWlId(null);
    }
  };

  const handleSelectWatchlist = (id: number | null) => {
    setSelectedWatchlistId(id);
    if (watchlists.length > 0) {
      void loadIssues(id);
    }
  };

  const toggleScoreBreakdown = (issueUrl: string) => {
    setExpandedScores((prev) => ({ ...prev, [issueUrl]: !prev[issueUrl] }));
  };

  const ensureIssueTracked = async (issue: SniperIssue): Promise<SniperIssue> => {
    if (issue.tracked_issue_id !== null) {
      return issue;
    }
    const tracked = await trackSniperIssue({
      watchlist_id: issue.watchlist_id,
      issue_url: issue.issue_url,
      title: issue.title,
      gsoc_score: issue.gsoc_score,
      gsoc_breakdown: issue.gsoc_breakdown as unknown as Record<string, unknown>,
      status: "new",
    });
    const updated: SniperIssue = {
      ...issue,
      tracked_issue_id: tracked.id,
      status: tracked.status,
      llm_briefing: tracked.llm_briefing ?? issue.llm_briefing,
    };
    setIssues((prev) =>
      prev.map((row) => (row.issue_url === issue.issue_url ? updated : row))
    );
    return updated;
  };

  const handleTrackIssue = async (issue: SniperIssue) => {
    setMutatingUrl(issue.issue_url);
    setFeedError(null);
    try {
      await ensureIssueTracked(issue);
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : "Failed to track issue.");
    } finally {
      setMutatingUrl(null);
    }
  };

  const handleUpdateStatus = async (issue: SniperIssue, nextStatus: TrackedIssueStatus) => {
    setMutatingUrl(issue.issue_url);
    setFeedError(null);
    try {
      const ensured = await ensureIssueTracked(issue);
      if (ensured.tracked_issue_id === null) return;
      const updated = await updateTrackedIssueStatus(ensured.tracked_issue_id, nextStatus);
      setIssues((prev) =>
        prev.map((row) =>
          row.issue_url === issue.issue_url ? { ...row, status: updated.status } : row
        )
      );
      if (briefingIssue?.issue_url === issue.issue_url) {
        setBriefingIssue((prev) => (prev ? { ...prev, status: updated.status } : prev));
      }
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : "Failed to update issue status.");
    } finally {
      setMutatingUrl(null);
    }
  };

  const runBriefingRequest = async (issue: SniperIssue, refresh: boolean) => {
    setBriefingIssue(issue);
    setBriefingOpen(true);
    setBriefingLoading(true);
    setBriefingError(null);
    setBriefingUnconfigured(false);
    if (refresh) {
      setBriefingText(null);
    } else if (issue.llm_briefing) {
      setBriefingText(issue.llm_briefing);
    } else {
      setBriefingText(null);
    }

    try {
      const ensured = await ensureIssueTracked(issue);
      setBriefingIssue(ensured);
      if (ensured.tracked_issue_id === null) {
        throw new Error("Could not register issue for briefing.");
      }
      const resp = await generateIssueBriefing(ensured.tracked_issue_id, refresh);
      setBriefingText(resp.llm_briefing);
      setBriefingModel(resp.model);
      setBriefingCached(resp.cached);
      setIssues((prev) =>
        prev.map((row) =>
          row.issue_url === ensured.issue_url
            ? { ...row, llm_briefing: resp.llm_briefing }
            : row
        )
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) {
        setBriefingUnconfigured(true);
      } else {
        setBriefingError(err instanceof Error ? err.message : "Failed to generate briefing.");
      }
    } finally {
      setBriefingLoading(false);
    }
  };

  const visibleIssues = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return issues.filter((issue) => {
      if (fitFilter === "high" && issue.gsoc_score < 75) return false;
      if (fitFilter === "moderate" && (issue.gsoc_score < 50 || issue.gsoc_score >= 75))
        return false;
      if (fitFilter === "low" && issue.gsoc_score >= 50) return false;

      if (statusFilter === "untracked" && issue.tracked_issue_id !== null) return false;
      if (
        statusFilter !== "all" &&
        statusFilter !== "untracked" &&
        issue.status !== statusFilter
      ) {
        return false;
      }

      if (q) {
        const hay = `${issue.repo_full_name} #${issue.number} ${issue.title} ${issue.labels.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [fitFilter, issues, searchQuery, statusFilter]);

  const highFitCount = useMemo(
    () => issues.filter((issue) => issue.gsoc_score >= 75).length,
    [issues]
  );

  if (authLoading) {
    return (
      <div className="flex min-h-[calc(100vh-3.5rem)] flex-col items-center justify-center gap-3 text-xs text-ink-muted">
        <Loader2 className="h-5 w-5 animate-spin text-emerald-400" />
        <span>Checking GitHub session...</span>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="min-h-[calc(100vh-3.5rem)]">
        <div className="mx-auto max-w-4xl px-4 py-10 sm:px-8 sm:py-16">
          <div className="animate-fade-up max-w-2xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 font-mono text-[10px] font-medium text-emerald-300 sm:text-[11px]">
              <Crosshair className="h-3.5 w-3.5 shrink-0" />
              <GlitchText text="IssueSniper · GitHub OAuth Required" />
            </div>

            <h1 className="mt-4 font-display text-3xl font-bold leading-[1.08] tracking-tight text-ink sm:text-4xl lg:text-[44px]">
              <CipherReveal text="Snipe unclaimed, high-fit issues before the crowd." />
            </h1>

            <p className="mt-3 max-w-xl text-sm leading-relaxed text-ink-muted sm:text-[15px]">
              Sign in with GitHub to unlock personal repo watchlists, 5,000 req/hr authenticated
              GitHub API rate limits (token encrypted at rest), noise filtering, GSoC-Friendly
              scoring, and tracked issue status with Gemini briefings.
            </p>
          </div>

          <div className="animate-fade-up-delay-1 mt-7 rounded-xl border border-white/10 bg-[#0b1015]/[0.88] p-5 shadow-panel backdrop-blur-md sm:p-6">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1.5">
                <h2 className="font-display text-base font-semibold text-ink">
                  Connect GitHub to launch IssueSniper
                </h2>
                <p className="max-w-lg text-xs leading-relaxed text-ink-muted">
                  Anonymous users can keep using the{" "}
                  <span className="font-medium text-ink">Review</span> tab with local browser
                  history. Sniper scopes watchlists, tracked issues, and briefings strictly to your
                  signed-in account.
                </p>
              </div>
              <button
                type="button"
                onClick={onLoginWithGitHub}
                className="hover-lift inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-emerald-400/50 bg-emerald-500/15 px-4 py-2.5 text-sm font-semibold text-emerald-100 shadow-[0_0_0_1px_rgba(16,185,129,0.12),0_10px_28px_-12px_rgba(0,255,186,0.35)] transition-all hover:border-cyan-300/60 hover:bg-emerald-500/25 hover:text-white hover:shadow-[0_0_22px_-4px_rgba(0,255,186,0.45),0_0_12px_-4px_rgba(0,104,255,0.4)]"
              >
                <Github className="h-4 w-4 text-emerald-300" />
                <span>Sign in with GitHub</span>
              </button>
            </div>
          </div>

          <div className="animate-fade-up-delay-2 mt-6 space-y-5">
            <PipelineStrip />

            <div className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-white/10 bg-white/10 backdrop-blur-md sm:grid-cols-3">
              {SNIPER_SPECS.map((spec) => (
                <div key={spec.label} className="bg-[#0b1015]/[0.88] px-5 py-4">
                  <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                    {spec.label}
                  </div>
                  <div className="mt-1.5 flex items-center justify-start">
                    <StrokeText
                      text={spec.value}
                      fontSize={24}
                      fontWeight={700}
                      letterSpacing={-0.5}
                      strokeColor="#34d399"
                      fillColor="#e6ebf2"
                      strokeWidth={1.2}
                      fillMode="wipe"
                      trigger="mount"
                      hoverRedraw={true}
                      className="spec-stroke-text"
                    />
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-ink-muted">{spec.detail}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 px-4 py-5 sm:px-6 sm:py-6">
      {/* Header strip + live stats */}
      <div className="animate-fade-up flex flex-col gap-4 rounded-xl border border-white/10 bg-[#0b1015]/[0.88] p-5 shadow-panel backdrop-blur-md sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <div className="flex items-center gap-2">
            <Crosshair className="h-4 w-4 shrink-0 text-emerald-400" />
            <h1 className="font-display text-lg font-bold tracking-tight text-ink">
              IssueSniper
            </h1>
            <span className="rounded-full border border-emerald-400/30 bg-emerald-500/12 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
              Scoped to You
            </span>
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-ink-muted">
            Actionable open issues filtered for assignments, linked PRs, and claim comments —
            scored on repo activity, maintainer latency, and scope clarity.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="grid grid-cols-4 gap-px overflow-hidden rounded-lg border border-white/10 bg-white/10">
            <div className="bg-[#06090d]/95 px-3.5 py-2 text-center">
              <div className="tabular-nums font-mono text-sm font-semibold text-ink">
                {watchlists.length}
              </div>
              <div className="font-mono text-[9px] uppercase tracking-wider text-ink-faint">
                Repos
              </div>
            </div>
            <div className="bg-[#06090d]/95 px-3.5 py-2 text-center">
              <div className="tabular-nums font-mono text-sm font-semibold text-ink">
                {issues.length}
              </div>
              <div className="font-mono text-[9px] uppercase tracking-wider text-ink-faint">
                Clean
              </div>
            </div>
            <div className="bg-[#06090d]/95 px-3.5 py-2 text-center">
              <div className="tabular-nums font-mono text-sm font-semibold text-emerald-400">
                {highFitCount}
              </div>
              <div className="font-mono text-[9px] uppercase tracking-wider text-ink-faint">
                High Fit
              </div>
            </div>
            <div className="bg-[#06090d]/95 px-3.5 py-2 text-center">
              <div className="tabular-nums font-mono text-sm font-semibold text-amber-300">
                {filteredNoiseCount}
              </div>
              <div className="font-mono text-[9px] uppercase tracking-wider text-ink-faint">
                Skipped
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadIssues(selectedWatchlistId)}
            disabled={issuesLoading || watchlists.length === 0}
            className="hover-lift inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/35 bg-[#081316]/90 px-3.5 py-2 text-xs font-medium text-emerald-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_0_0_1px_rgba(0,255,186,0.08)] transition-all hover:border-cyan-300/60 hover:bg-emerald-500/15 hover:text-white hover:shadow-[0_0_20px_-4px_rgba(0,255,186,0.45),0_0_12px_-4px_rgba(0,104,255,0.4)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-emerald-300 ${issuesLoading ? "animate-spin" : ""}`} />
            <span>Refresh Feed</span>
          </button>
        </div>
      </div>

      {/* Asymmetric split workbench */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[328px_minmax(0,1fr)]">
        {/* Watchlist manager */}
        <section
          aria-label="Repository watchlists"
          className="h-fit space-y-4 rounded-xl border border-white/10 bg-[#0b1015]/[0.88] p-5 shadow-panel backdrop-blur-md"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold tracking-tight text-ink">
              Watchlists
            </h2>
            <span className="tabular-nums rounded-full border border-line bg-surface-elevated px-2 py-0.5 font-mono text-[10px] text-ink-muted">
              {watchlists.length}
            </span>
          </div>

          <form onSubmit={handleAddWatchlist} className="space-y-2.5">
            <div>
              <label
                htmlFor="sniper-repo-input"
                className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-ink-faint"
              >
                GitHub Repo
              </label>
              <input
                id="sniper-repo-input"
                type="text"
                value={repoInput}
                onChange={(e) => {
                  setRepoInput(e.target.value);
                  if (watchlistError) setWatchlistError(null);
                }}
                placeholder="owner/repo (e.g. fastapi/fastapi)"
                required
                className="w-full rounded-lg border border-line-strong bg-canvas px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-faint focus:border-emerald-500/60"
              />
            </div>

            <div>
              <label
                htmlFor="sniper-labels-input"
                className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-ink-faint"
              >
                Labels <span className="normal-case text-ink-faint/80">(optional, comma-sep)</span>
              </label>
              <input
                id="sniper-labels-input"
                type="text"
                value={labelsInput}
                onChange={(e) => setLabelsInput(e.target.value)}
                placeholder="good first issue, help wanted"
                className="w-full rounded-lg border border-line-strong bg-canvas px-3 py-2 text-xs text-ink placeholder:text-ink-faint focus:border-emerald-500/60"
              />
            </div>

            {watchlistError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-200"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span>{watchlistError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={addingRepo || !repoInput.trim()}
              className="hover-lift inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-400/45 bg-gradient-to-r from-[#081a18] via-[#0b1f22] to-[#081726] px-3.5 py-2.5 text-xs font-semibold text-emerald-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_0_0_1px_rgba(0,255,186,0.1)] transition-all hover:border-cyan-300/65 hover:from-[#0c2924] hover:via-[#0f2b30] hover:to-[#0a223a] hover:text-white hover:shadow-[0_0_24px_-4px_rgba(0,255,186,0.45),0_0_14px_-4px_rgba(0,104,255,0.45)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {addingRepo ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-300" />
              ) : (
                <Plus className="h-3.5 w-3.5 text-emerald-300" />
              )}
              <span>Add to Watchlist</span>
            </button>
          </form>

          <div className="border-t border-white/10 pt-4">
            {watchlistsLoading && watchlists.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-ink-muted">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                <span>Loading repos...</span>
              </div>
            ) : watchlists.length === 0 ? (
              <p className="py-4 text-center text-xs text-ink-faint">
                Add a repository above to fetch open, unclaimed issues.
              </p>
            ) : (
              <ul className="space-y-1.5">
                <li>
                  <button
                    type="button"
                    onClick={() => handleSelectWatchlist(null)}
                    className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                      selectedWatchlistId === null
                        ? "border-emerald-500/35 bg-surface-elevated text-emerald-300"
                        : "border-transparent text-ink-muted hover:border-line hover:bg-surface-hover/70 hover:text-ink"
                    }`}
                  >
                    <span>All Watched Repos</span>
                    <span className="tabular-nums font-mono text-[10px] text-ink-faint">
                      {watchlists.length}
                    </span>
                  </button>
                </li>

                {watchlists.map((wl) => {
                  const active = selectedWatchlistId === wl.id;
                  const metrics = repoMetrics[wl.repo_full_name];
                  const isConfirming = confirmDeleteWlId === wl.id;
                  const isDeleting = deletingWlId === wl.id;

                  return (
                    <li
                      key={wl.id}
                      className={`group relative rounded-lg border transition-colors ${
                        active
                          ? "border-emerald-400/40 bg-[#111922]/95 shadow-[inset_2px_0_0_#10b981]"
                          : "border-white/10 bg-[#06090d]/85 hover:border-white/20"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectWatchlist(wl.id)}
                        className="w-full px-3 py-2.5 pr-10 text-left"
                      >
                        <div className="truncate font-mono text-xs font-medium text-ink">
                          {wl.repo_full_name}
                        </div>

                        {wl.labels.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {wl.labels.map((label) => (
                              <span
                                key={label}
                                className="rounded border border-line bg-surface-elevated px-1.5 py-0.5 font-mono text-[9px] text-ink-muted"
                              >
                                {label}
                              </span>
                            ))}
                          </div>
                        )}

                        {metrics && (
                          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-ink-faint">
                            <span className="inline-flex items-center gap-1" title="Days since last merged PR">
                              <GitMerge className="h-3 w-3 text-emerald-400/80" />
                              {metrics.days_since_last_merge !== null &&
                              metrics.days_since_last_merge !== undefined
                                ? `${metrics.days_since_last_merge}d`
                                : "n/a"}
                            </span>
                            <span className="inline-flex items-center gap-1" title="Median time to first review">
                              <Clock className="h-3 w-3 text-sky-400/80" />
                              {metrics.median_time_to_first_review_hours !== null &&
                              metrics.median_time_to_first_review_hours !== undefined
                                ? `${metrics.median_time_to_first_review_hours}h`
                                : "n/a"}
                            </span>
                          </div>
                        )}
                      </button>

                      <div className="absolute right-1.5 top-2">
                        {isDeleting ? (
                          <span className="block p-1 text-ink-faint">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          </span>
                        ) : isConfirming ? (
                          <div className="flex items-center gap-0.5 rounded border border-rose-500/40 bg-canvas px-0.5 py-0.5 shadow-lg">
                            <button
                              type="button"
                              onClick={() => void handleDeleteWatchlist(wl.id)}
                              aria-label={`Confirm remove ${wl.repo_full_name}`}
                              className="rounded p-0.5 text-rose-400 hover:bg-rose-500/20"
                            >
                              <Check className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteWlId(null)}
                              aria-label="Cancel remove"
                              className="rounded p-0.5 text-ink-muted hover:text-ink"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteWlId(wl.id)}
                            aria-label={`Remove ${wl.repo_full_name}`}
                            title="Remove from watchlist"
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
        </section>

        {/* Filtered Issue Feed */}
        <section aria-label="Scored issue feed" className="min-w-0 space-y-3.5">
          {/* Per-repo warnings / errors */}
          {repoErrors.length > 0 && (
            <div className="space-y-2">
              {repoErrors.map((err) => (
                <div
                  key={err.repo_full_name}
                  role="alert"
                  className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <span>
                    <strong className="font-mono font-semibold">{err.repo_full_name}:</strong>{" "}
                    {err.error}
                  </span>
                </div>
              ))}
            </div>
          )}

          {feedError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                <span>{feedError}</span>
              </div>
              <button
                type="button"
                onClick={() => setFeedError(null)}
                aria-label="Dismiss error"
                className="text-rose-300/80 hover:text-rose-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Filter bar */}
          <div className="flex flex-col gap-3 rounded-xl border border-white/10 bg-[#0b1015]/[0.88] p-3.5 shadow-panel backdrop-blur-md sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter issues by title, label, repo..."
                aria-label="Filter sniper issues"
                className="w-full rounded-md border border-line bg-canvas py-1.5 pl-8 pr-7 text-xs text-ink placeholder:text-ink-faint focus:border-emerald-500/50"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear issue filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-faint hover:text-ink"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-0.5 rounded-md border border-line bg-canvas p-0.5">
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "high", label: "High 75+" },
                    { id: "moderate", label: "Mod 50+" },
                    { id: "low", label: "Low <50" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFitFilter(tab.id)}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                      fitFilter === tab.id
                        ? "bg-surface-elevated text-ink ring-1 ring-line-strong"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="inline-flex items-center gap-1 rounded-md border border-line bg-canvas px-2 py-1 text-[11px]">
                <Filter className="h-3 w-3 text-ink-faint" />
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                  aria-label="Filter by tracking status"
                  className="bg-transparent text-xs text-ink focus:outline-none"
                >
                  <option value="all" className="bg-surface text-ink">
                    All status
                  </option>
                  <option value="untracked" className="bg-surface text-ink">
                    Untracked
                  </option>
                  <option value="new" className="bg-surface text-ink">
                    New
                  </option>
                  <option value="working" className="bg-surface text-ink">
                    Working
                  </option>
                  <option value="dismissed" className="bg-surface text-ink">
                    Dismissed
                  </option>
                </select>
              </div>
            </div>
          </div>

          {/* Issue list */}
          {issuesLoading ? (
            <div className="flex flex-col items-center justify-center gap-2.5 rounded-xl border border-white/10 bg-[#0b1015]/[0.88] py-16 text-xs text-ink-muted backdrop-blur-md">
              <Loader2 className="h-5 w-5 animate-spin text-emerald-400" />
              <span>Scanning watched repos & filtering noise...</span>
            </div>
          ) : watchlists.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/15 bg-[#0b1015]/[0.88] px-6 py-14 text-center backdrop-blur-md">
              <Crosshair className="mx-auto h-6 w-6 text-emerald-400/70" />
              <p className="mt-3 font-display text-sm font-semibold text-ink">
                No watched repositories yet
              </p>
              <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-ink-muted">
                Add a repo like{" "}
                <code className="rounded bg-surface-elevated px-1.5 py-0.5 font-mono text-[11px] text-ink">
                  fastapi/fastapi
                </code>{" "}
                in the Watchlists panel to discover unclaimed, GSoC-friendly issues.
              </p>
            </div>
          ) : visibleIssues.length === 0 ? (
            <div className="rounded-xl border border-white/10 bg-[#0b1015]/[0.88] px-6 py-14 text-center backdrop-blur-md">
              <p className="text-sm font-medium text-ink-muted">
                No clean issues match your current filters.
              </p>
              {filteredNoiseCount > 0 && (
                <p className="mt-1 text-xs text-ink-faint">
                  {filteredNoiseCount} noisy issue{filteredNoiseCount === 1 ? "" : "s"} were
                  auto-skipped (assigned, linked PR, or claim comment).
                </p>
              )}
            </div>
          ) : (
            <ul className="space-y-4">
              {visibleIssues.map((issue, idx) => {
                const fitMeta = FIT_BADGE_META[issue.fit_label];
                const bd = issue.gsoc_breakdown;
                const isExpanded = Boolean(expandedScores[issue.issue_url]);
                const isMutating = mutatingUrl === issue.issue_url;
                const isTracked = issue.tracked_issue_id !== null;

                const breakdownRows = [
                  {
                    label: "Active Repo / Recent Merges",
                    score: bd.active_repo_score,
                    max: bd.active_repo_max,
                    detail: bd.active_repo_detail,
                  },
                  {
                    label: "Maintainer Responsiveness",
                    score: bd.responsiveness_score,
                    max: bd.responsiveness_max,
                    detail: bd.responsiveness_detail,
                  },
                  {
                    label: "Unclaimed / No Linked PR",
                    score: bd.unclaimed_score,
                    max: bd.unclaimed_max,
                    detail: bd.unclaimed_detail,
                  },
                  {
                    label: "Clear Scope / Repro Steps",
                    score: bd.scope_score,
                    max: bd.scope_max,
                    detail: bd.scope_detail,
                  },
                ];

                return (
                  <li
                    key={issue.issue_url}
                    style={{ animationDelay: `${Math.min(idx * 45, 360)}ms` }}
                    className={`animate-list-item rounded-xl border bg-[#0b1015]/[0.92] shadow-panel transition-colors ${
                      issue.status === "dismissed"
                        ? "border-white/[0.08] opacity-65"
                        : issue.status === "working"
                        ? "border-emerald-400/40"
                        : "border-white/[0.09] hover:border-white/20"
                    }`}
                  >
                    <div className="space-y-3.5 p-5">
                      {/* Compact repository & activity metadata line */}
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] text-ink-faint">
                        <span className="text-ink-muted">{issue.repo_full_name}</span>
                        <span>#{issue.number}</span>
                        {issue.updated_at && (
                          <span>· updated {formatRelativeTime(issue.updated_at)}</span>
                        )}
                        <span className="inline-flex items-center gap-1">
                          <MessageSquare className="h-3 w-3" />
                          {issue.comments_count}
                        </span>
                        {bd.days_since_last_merge !== null && (
                          <span className="inline-flex items-center gap-1">
                            <GitMerge className="h-3 w-3 text-emerald-400/80" />
                            {bd.days_since_last_merge}d ago
                          </span>
                        )}
                        {bd.median_time_to_first_review_hours !== null && (
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3 text-sky-400/80" />
                            {bd.median_time_to_first_review_hours}h review
                          </span>
                        )}
                      </div>

                      {/* Tightened title + score pill row */}
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                        <div className="min-w-0 flex-1 space-y-2.5">
                          <a
                            href={issue.issue_url}
                            target="_blank"
                            rel="noreferrer"
                            className="group/title inline-flex items-start gap-1.5 text-[15px] font-semibold leading-snug tracking-tight text-ink transition-colors hover:text-emerald-300"
                          >
                            <span>{issue.title}</span>
                            <ExternalLink className="mt-[3px] h-3.5 w-3.5 shrink-0 text-ink-faint transition-colors group-hover/title:text-emerald-400" />
                          </a>

                          {issue.labels.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {issue.labels.map((label) => (
                                <span
                                  key={label}
                                  className="rounded border border-white/10 bg-[#06090d]/90 px-2 py-0.5 font-mono text-[10px] text-ink-muted"
                                >
                                  {label}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* GSoC-Friendly Score Instrument Dial + Expand Toggle */}
                        <button
                          type="button"
                          onClick={() => toggleScoreBreakdown(issue.issue_url)}
                          aria-expanded={isExpanded}
                          className={`inline-flex shrink-0 items-center gap-2.5 self-start rounded-lg border px-2.5 py-1.5 text-left transition-all hover:brightness-110 ${fitMeta.badgeClass}`}
                        >
                          <ScoreDial
                            score={issue.gsoc_score}
                            dialColor={fitMeta.dialColor}
                            trackColor={fitMeta.trackColor}
                          />
                          <div className="flex flex-col pr-0.5">
                            <div className="tabular-nums font-display text-base font-bold leading-tight">
                              {issue.gsoc_score}
                              <span className="ml-0.5 font-mono text-[10px] font-normal opacity-75">
                                /100
                              </span>
                            </div>
                            <div className="font-mono text-[9px] font-medium uppercase tracking-wider opacity-90">
                              {issue.fit_label}
                            </div>
                          </div>
                          {isExpanded ? (
                            <ChevronUp className="h-3.5 w-3.5 shrink-0 opacity-80" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-80" />
                          )}
                        </button>
                      </div>

                      {/* Expandable 4-part score breakdown */}
                      {isExpanded && (
                        <div className="animate-fade-in grid grid-cols-1 gap-3 rounded-lg border border-white/10 bg-[#06090d]/90 p-4 sm:grid-cols-2">
                          {breakdownRows.map((row) => {
                            const pct = row.max > 0 ? Math.round((row.score / row.max) * 100) : 0;
                            return (
                              <div key={row.label} className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2 text-[11px]">
                                  <span className="font-medium text-ink">{row.label}</span>
                                  <span className="tabular-nums font-mono text-ink-muted">
                                    {row.score}/{row.max}
                                  </span>
                                </div>
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                                  <div
                                    className={`h-full rounded-full transition-all duration-300 ${fitMeta.barClass}`}
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                                <p className="text-[10px] leading-snug text-ink-faint">
                                  {row.detail}
                                </p>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Action bar: Track / Status Tracker + Gemini Briefing */}
                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-3.5">
                        <div className="flex flex-wrap items-center gap-2">
                          {!isTracked ? (
                            <button
                              type="button"
                              onClick={() => void handleTrackIssue(issue)}
                              disabled={isMutating}
                              className="inline-flex items-center gap-1.5 rounded-md border border-line-strong bg-canvas px-2.5 py-1.5 text-xs font-medium text-ink-muted transition-colors hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-50"
                            >
                              {isMutating ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <BookmarkPlus className="h-3.5 w-3.5" />
                              )}
                              <span>Track Issue</span>
                            </button>
                          ) : (
                            <div className="inline-flex items-center gap-1">
                              <span className="mr-1 inline-flex items-center gap-1 font-mono text-[10px] text-emerald-400">
                                <BookmarkCheck className="h-3.5 w-3.5" />
                                Tracked
                              </span>
                              <div className="inline-flex items-center gap-0.5 rounded-md border border-line bg-canvas p-0.5">
                                {STATUS_OPTIONS.map((opt) => {
                                  const active = issue.status === opt.value;
                                  return (
                                    <button
                                      key={opt.value}
                                      type="button"
                                      disabled={isMutating}
                                      onClick={() => void handleUpdateStatus(issue, opt.value)}
                                      className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                                        active
                                          ? opt.activeClass
                                          : "text-ink-muted hover:text-ink"
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => void runBriefingRequest(issue, false)}
                          className="hover-lift inline-flex items-center gap-1.5 rounded-md border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>{issue.llm_briefing ? "View Briefing" : "Briefing"}</span>
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <BriefingDrawer
        open={briefingOpen}
        issue={briefingIssue}
        briefing={briefingText}
        model={briefingModel}
        cached={briefingCached}
        loading={briefingLoading}
        error={briefingError}
        isUnconfigured={briefingUnconfigured}
        onClose={() => setBriefingOpen(false)}
        onRegenerate={() => {
          if (briefingIssue) {
            void runBriefingRequest(briefingIssue, true);
          }
        }}
      />
    </div>
  );
}
