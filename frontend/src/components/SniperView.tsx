import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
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
  SniperIssuesResponse,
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
  onCheckDiff: () => void;
}

type FitFilter = "all" | "high" | "moderate" | "low";
type StatusFilter = "all" | "untracked" | TrackedIssueStatus;

const FIT_BADGE_META: Record<
  GSoCFitLabel,
  { badgeClass: string; barClass: string; dialColor: string; trackColor: string }
> = {
  "High Fit": {
    badgeClass: "border-[#3DDC97]/35 bg-[#3DDC97]/12 text-[#3DDC97]",
    barClass: "bg-[#3DDC97]",
    dialColor: "#3DDC97",
    trackColor: "rgba(61, 220, 151, 0.18)",
  },
  Moderate: {
    badgeClass: "border-[#F2B84B]/35 bg-[#F2B84B]/12 text-[#F2B84B]",
    barClass: "bg-[#F2B84B]",
    dialColor: "#F2B84B",
    trackColor: "rgba(242, 184, 75, 0.18)",
  },
  "Low / Risky": {
    badgeClass: "border-[#FF6B6B]/35 bg-[#FF6B6B]/12 text-[#FF6B6B]",
    barClass: "bg-[#FF6B6B]",
    dialColor: "#FF6B6B",
    trackColor: "rgba(255, 107, 107, 0.18)",
  },
};

const STATUS_OPTIONS: Array<{ value: TrackedIssueStatus; label: string; activeClass: string }> = [
  {
    value: "new",
    label: "New",
    activeClass: "bg-[#62B6FF]/15 text-[#8AC9FF] ring-1 ring-[#62B6FF]/35",
  },
  {
    value: "working",
    label: "Working",
    activeClass: "bg-[#3DDC97]/15 text-[#3DDC97] ring-1 ring-[#3DDC97]/35",
  },
  {
    value: "dismissed",
    label: "Dismissed",
    activeClass: "bg-white/10 text-ink-muted ring-1 ring-white/20",
  },
];

const SNIPER_SPECS = [
  { label: "Noise Filter", value: "Auto-skip", detail: "Assigned issues, linked PRs & claim comments" },
  { label: "Fit Dial", value: "0–100 pts", detail: "Activity, response time, unclaimed & scope" },
  { label: "Cheat Sheet", value: "5 bullets", detail: "File tree + Gemini briefing on demand" },
];

const SKIP_FILTER_RULES = [
  {
    label: "Already assigned",
    detail: "Issues with an active assignee are skipped so you avoid duplicate work.",
  },
  {
    label: "Linked open or merged PR",
    detail: "Timeline events connected to an open or merged pull request are filtered out.",
  },
  {
    label: "Claim comment detected",
    detail: 'Non-bot comments like "I want to work on this", "can I take this", or "assign me".',
  },
];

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
  const r = 13;
  const circumference = 2 * Math.PI * r;
  const arcLength = (circumference * 240) / 360;
  const filledLength = (arcLength * clamped) / 100;

  return (
    <svg width="28" height="28" viewBox="0 0 34 34" aria-hidden="true" className="shrink-0">
      <g transform="rotate(150 17 17)">
        <circle
          cx="17"
          cy="17"
          r={r}
          fill="none"
          stroke={trackColor}
          strokeWidth="3"
          strokeDasharray={`${arcLength} ${circumference}`}
          strokeLinecap="round"
        />
        <circle
          cx="17"
          cy="17"
          r={r}
          fill="none"
          stroke={dialColor}
          strokeWidth="3"
          strokeDasharray={`${filledLength} ${circumference}`}
          strokeLinecap="round"
          className="transition-[stroke-dasharray] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
        />
      </g>
      <circle cx="17" cy="17" r="1.9" fill={dialColor} opacity="0.9" />
    </svg>
  );
}

function MiniScoreBar({
  label,
  score,
  max,
  colorClass,
  title,
}: {
  label: string;
  score: number;
  max: number;
  colorClass: string;
  title: string;
}) {
  const pct = max > 0 ? Math.max(0, Math.min(100, Math.round((score / max) * 100))) : 0;
  return (
    <div className="flex items-center gap-2" title={title}>
      <span className="w-[82px] shrink-0 font-mono text-[11px] text-ink-muted">{label}</span>
      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-white/10">
        <div
          className={`h-full rounded-full transition-[width] duration-300 ${colorClass}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="tabular-nums w-8 shrink-0 text-right font-mono text-[11px] text-ink-faint">
        {score}/{max}
      </span>
    </div>
  );
}

export function SniperView({
  isAuthenticated,
  authLoading,
  onLoginWithGitHub,
  onCheckDiff,
}: SniperViewProps) {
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
  const [skippedIssues, setSkippedIssues] = useState<NonNullable<SniperIssuesResponse["skipped_issues"]>>([]);
  const [showSkippedPanel, setShowSkippedPanel] = useState(false);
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
      setSkippedIssues(Array.isArray(data.skipped_issues) ? data.skipped_issues : []);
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
        setSkippedIssues([]);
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
        setSkippedIssues([]);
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

  const summaryHeadline = issuesLoading
    ? "Scanning watched repositories..."
    : watchlists.length === 0
    ? "Add a repository to start finding issues"
    : `${highFitCount} high-fit issue${highFitCount === 1 ? "" : "s"} ready`;

  if (authLoading) {
    return (
      <div className="flex min-h-[calc(100vh-3.5rem)] flex-col items-center justify-center gap-3 text-xs text-ink-muted">
        <Loader2 className="h-5 w-5 animate-spin text-[#3DDC97]" />
        <span>Checking GitHub session...</span>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="min-h-[calc(100vh-3.5rem)]">
        <div className="mx-auto max-w-5xl px-4 py-10 sm:px-8 sm:py-16">
          <div className="animate-fade-up max-w-2xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-[#3DDC97]/35 bg-[#3DDC97]/10 px-3 py-1 font-mono text-[11px] font-medium text-[#3DDC97]">
              <Crosshair className="h-3.5 w-3.5 shrink-0" />
              <GlitchText text="IssueSniper · GitHub OAuth Required" />
            </div>

            <h1 className="mt-4 font-display text-3xl font-bold leading-[1.08] tracking-tight text-ink sm:text-4xl lg:text-[44px]">
              <CipherReveal text="Snipe unclaimed, high-fit issues before the crowd." />
            </h1>

            <p className="mt-3 max-w-xl text-sm leading-relaxed text-ink-muted sm:text-[15px]">
              Sign in with GitHub to unlock personal repo watchlists, 5,000 req/hr API rate limits
              with your encrypted token, noise filtering, contributor fit scoring, and Gemini
              briefings.
            </p>
          </div>

          <div className="animate-fade-up-delay-1 mt-7 rounded-xl border border-white/10 bg-[#141921] p-5 shadow-panel sm:p-6">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1.5">
                <h2 className="font-display text-base font-semibold text-ink">
                  Connect GitHub to launch IssueSniper
                </h2>
                <p className="max-w-lg text-xs leading-relaxed text-ink-muted">
                  Anonymous visitors can keep using the{" "}
                  <span className="font-medium text-ink">Review</span> tab with local browser
                  history. Sniper scopes watchlists, tracked issues, and briefings strictly to your
                  account.
                </p>
              </div>
              <button
                type="button"
                onClick={onLoginWithGitHub}
                className="hover-lift inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-[#3DDC97] px-4 py-2.5 text-sm font-semibold text-[#0A1410] transition-colors hover:bg-[#52E3A4]"
              >
                <Github className="h-4 w-4" />
                <span>Sign in with GitHub</span>
              </button>
            </div>
          </div>

          <div className="animate-fade-up-delay-2 mt-6 space-y-5">
            <PipelineStrip />

            <div className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-white/10 bg-white/10 sm:grid-cols-3">
              {SNIPER_SPECS.map((spec) => (
                <div key={spec.label} className="bg-[#141921] px-5 py-4">
                  <div className="font-mono text-[11px] uppercase tracking-wider text-ink-faint">
                    {spec.label}
                  </div>
                  <div className="mt-1.5 flex items-center justify-start">
                    <StrokeText
                      text={spec.value}
                      fontSize={24}
                      fontWeight={700}
                      letterSpacing={-0.5}
                      strokeColor="#3DDC97"
                      fillColor="#EDF1F5"
                      strokeWidth={1.2}
                      fillMode="wipe"
                      trigger="mount"
                      hoverRedraw={true}
                      className="spec-stroke-text"
                    />
                  </div>
                  <div className="mt-1 text-xs text-ink-muted">{spec.detail}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-4 px-4 py-5 sm:px-6 sm:py-5">
      {/* Actionable summary header + clickable stat pills */}
      <div className="animate-fade-up rounded-xl border border-white/10 bg-[#141921] p-4 shadow-panel sm:px-5 sm:py-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <Crosshair className="h-4 w-4 shrink-0 text-[#3DDC97]" />
              <h1 className="font-display text-xl font-bold tracking-tight text-ink">
                {summaryHeadline}
              </h1>
              {watchlists.length > 0 && !issuesLoading && (
                <span className="font-mono text-xs text-ink-faint">
                  from {issues.length} clean across {watchlists.length}{" "}
                  {watchlists.length === 1 ? "repo" : "repos"}
                </span>
              )}
            </div>
            <p className="text-xs leading-relaxed text-ink-muted">
              Filtered for assignments, linked PRs, and claim comments — scored on repo activity,
              response time, and scope clarity.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="rounded-lg border border-white/10 bg-[#0E1116] px-3 py-1.5 text-center">
              <div className="tabular-nums font-mono text-sm font-semibold leading-none text-ink">
                {watchlists.length}
              </div>
              <div className="mt-1 font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                Repos
              </div>
            </div>

            <div className="rounded-lg border border-white/10 bg-[#0E1116] px-3 py-1.5 text-center">
              <div className="tabular-nums font-mono text-sm font-semibold leading-none text-ink">
                {issues.length}
              </div>
              <div className="mt-1 font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                Clean
              </div>
            </div>

            {/* Clickable High fit pill */}
            <button
              type="button"
              onClick={() => setFitFilter((prev) => (prev === "high" ? "all" : "high"))}
              aria-pressed={fitFilter === "high"}
              title="Filter to high-fit issues (75+)"
              className={`rounded-lg border px-3 py-1.5 text-center transition-colors ${
                fitFilter === "high"
                  ? "border-[#3DDC97]/60 bg-[#3DDC97]/15 ring-1 ring-[#3DDC97]/35"
                  : "border-white/10 bg-[#0E1116] hover:border-[#3DDC97]/40"
              }`}
            >
              <div className="tabular-nums font-mono text-sm font-semibold leading-none text-[#3DDC97]">
                {highFitCount}
              </div>
              <div className="mt-1 font-mono text-[10px] uppercase tracking-wider text-[#3DDC97]/90">
                High fit
              </div>
            </button>

            {/* Clickable Skipped pill */}
            <button
              type="button"
              onClick={() => setShowSkippedPanel((prev) => !prev)}
              aria-expanded={showSkippedPanel}
              title="Inspect why issues were skipped"
              className={`rounded-lg border px-3 py-1.5 text-center transition-colors ${
                showSkippedPanel
                  ? "border-[#F2B84B]/60 bg-[#F2B84B]/15 ring-1 ring-[#F2B84B]/35"
                  : "border-white/10 bg-[#0E1116] hover:border-[#F2B84B]/40"
              }`}
            >
              <div className="tabular-nums font-mono text-sm font-semibold leading-none text-[#F2B84B]">
                {filteredNoiseCount}
              </div>
              <div className="mt-1 font-mono text-[10px] uppercase tracking-wider text-[#F2B84B]/90">
                Skipped
              </div>
            </button>

            <button
              type="button"
              onClick={() => void loadIssues(selectedWatchlistId)}
              disabled={issuesLoading || watchlists.length === 0}
              className="hover-lift inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#181E27] px-3 py-2.5 text-xs font-medium text-ink transition-colors hover:border-[#3DDC97]/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-[#3DDC97] ${issuesLoading ? "animate-spin" : ""}`}
              />
              <span>Refresh Feed</span>
            </button>
          </div>
        </div>

        {/* Expandable Skipped Noise Reason Breakdown */}
        {showSkippedPanel && (
          <div className="animate-fade-in mt-3.5 rounded-lg border border-[#F2B84B]/30 bg-[#0E1116] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[#F2B84B]">
                {filteredNoiseCount} noisy {filteredNoiseCount === 1 ? "issue" : "issues"} filtered
                out
              </div>
              <button
                type="button"
                onClick={() => setShowSkippedPanel(false)}
                aria-label="Close skipped breakdown"
                className="rounded p-0.5 text-ink-faint hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {skippedIssues.length > 0 ? (
              <ul className="mt-2.5 space-y-1.5">
                {skippedIssues.map((skipped, idx) => (
                  <li
                    key={`${skipped.issue_url ?? skipped.number ?? idx}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-white/[0.08] bg-[#141921] px-2.5 py-1.5 text-xs"
                  >
                    <span className="min-w-0 truncate text-ink">
                      {skipped.repo_full_name && skipped.number
                        ? `${skipped.repo_full_name}#${skipped.number} `
                        : ""}
                      {skipped.title || "Filtered issue"}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-[#F2B84B]">
                      {skipped.reason || "Noise filter matched"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {SKIP_FILTER_RULES.map((rule) => (
                  <div
                    key={rule.label}
                    className="rounded-md border border-white/[0.08] bg-[#141921] px-3 py-2"
                  >
                    <div className="font-mono text-[11px] font-medium text-ink">{rule.label}</div>
                    <p className="mt-0.5 text-xs leading-snug text-ink-muted">{rule.detail}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Split workbench */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[312px_minmax(0,1fr)]">
        {/* Watchlist manager */}
        <section
          aria-label="Repository watchlists"
          className="h-fit space-y-4 rounded-xl border border-white/10 bg-[#141921] p-4 shadow-panel"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold tracking-tight text-ink">
              Watchlists
            </h2>
            <span className="tabular-nums rounded-full border border-white/10 bg-[#181E27] px-2 py-0.5 font-mono text-[11px] text-ink-muted">
              {watchlists.length}
            </span>
          </div>

          <form onSubmit={handleAddWatchlist} className="space-y-2.5">
            <div>
              <label
                htmlFor="sniper-repo-input"
                className="mb-1 block font-mono text-[11px] uppercase tracking-wider text-ink-faint"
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
                className="w-full rounded-lg border border-white/15 bg-[#0E1116] px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-faint focus:border-[#3DDC97]/60"
              />
            </div>

            <div>
              <label
                htmlFor="sniper-labels-input"
                className="mb-1 block font-mono text-[11px] uppercase tracking-wider text-ink-faint"
              >
                Labels <span className="normal-case text-ink-muted">(optional)</span>
              </label>
              <input
                id="sniper-labels-input"
                type="text"
                value={labelsInput}
                onChange={(e) => setLabelsInput(e.target.value)}
                placeholder="good first issue, help wanted"
                className="w-full rounded-lg border border-white/15 bg-[#0E1116] px-3 py-2 text-xs text-ink placeholder:text-ink-faint focus:border-[#3DDC97]/60"
              />
            </div>

            {watchlistError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-[#FF6B6B]/35 bg-[#FF6B6B]/10 px-2.5 py-2 text-xs text-[#FFD4D4]"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FF6B6B]" />
                <span>{watchlistError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={addingRepo || !repoInput.trim()}
              className="hover-lift inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#3DDC97] px-3.5 py-2 text-xs font-semibold text-[#0A1410] transition-colors hover:bg-[#52E3A4] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {addingRepo ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              <span>Add to Watchlist</span>
            </button>
          </form>

          <div className="border-t border-white/10 pt-3">
            {watchlistsLoading && watchlists.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-5 text-xs text-ink-muted">
                <Loader2 className="h-4 w-4 animate-spin text-[#3DDC97]" />
                <span>Loading repos...</span>
              </div>
            ) : watchlists.length === 0 ? (
              <p className="py-3 text-center text-xs text-ink-muted">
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
                        ? "border-[#3DDC97]/40 bg-[#181E27] text-[#3DDC97]"
                        : "border-transparent text-ink-muted hover:border-white/10 hover:bg-[#181E27]/60 hover:text-ink"
                    }`}
                  >
                    <span>All Watched Repos</span>
                    <span className="tabular-nums font-mono text-[11px] text-ink-faint">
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
                          ? "border-[#3DDC97]/40 bg-[#181E27] shadow-[inset_2px_0_0_#3DDC97]"
                          : "border-white/[0.08] bg-[#0E1116] hover:border-white/20"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectWatchlist(wl.id)}
                        className="w-full px-3 py-2.5 pr-9 text-left"
                      >
                        <div className="truncate font-mono text-xs font-medium text-ink">
                          {wl.repo_full_name}
                        </div>

                        {wl.labels.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {wl.labels.map((label) => (
                              <span
                                key={label}
                                className="rounded border border-white/10 bg-[#141921] px-1.5 py-0.5 font-mono text-[10px] text-ink-muted"
                              >
                                {label}
                              </span>
                            ))}
                          </div>
                        )}

                        {metrics && (
                          <div className="mt-2 space-y-0.5 font-mono text-[11px] text-ink-muted">
                            <div className="flex items-center gap-1.5">
                              <GitMerge className="h-3 w-3 shrink-0 text-[#3DDC97]" />
                              <span>
                                Last merge{" "}
                                {metrics.days_since_last_merge !== null &&
                                metrics.days_since_last_merge !== undefined
                                  ? `${metrics.days_since_last_merge}d ago`
                                  : "n/a"}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <Clock className="h-3 w-3 shrink-0 text-[#62B6FF]" />
                              <span>
                                Median review{" "}
                                {metrics.median_time_to_first_review_hours !== null &&
                                metrics.median_time_to_first_review_hours !== undefined
                                  ? `${metrics.median_time_to_first_review_hours}h`
                                  : "n/a"}
                              </span>
                            </div>
                          </div>
                        )}
                      </button>

                      <div className="absolute right-1.5 top-2">
                        {isDeleting ? (
                          <span className="block p-1 text-ink-faint">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          </span>
                        ) : isConfirming ? (
                          <div className="flex items-center gap-0.5 rounded border border-[#FF6B6B]/40 bg-[#141921] px-0.5 py-0.5 shadow-lg">
                            <button
                              type="button"
                              onClick={() => void handleDeleteWatchlist(wl.id)}
                              aria-label={`Confirm remove ${wl.repo_full_name}`}
                              className="rounded p-0.5 text-[#FF6B6B] hover:bg-[#FF6B6B]/20"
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
                            className="rounded p-1 text-ink-faint opacity-0 transition-opacity hover:bg-[#FF6B6B]/15 hover:text-[#FF6B6B] focus-visible:opacity-100 group-hover:opacity-100"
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

        {/* Compact Scored Issue Feed */}
        <section aria-label="Scored issue feed" className="min-w-0 space-y-3">
          {repoErrors.length > 0 && (
            <div className="space-y-2">
              {repoErrors.map((err) => (
                <div
                  key={err.repo_full_name}
                  role="alert"
                  className="flex items-start gap-2.5 rounded-lg border border-[#F2B84B]/35 bg-[#F2B84B]/10 px-3.5 py-2.5 text-xs text-[#FFE8B3]"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#F2B84B]" />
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
              className="flex items-center justify-between gap-2 rounded-lg border border-[#FF6B6B]/35 bg-[#FF6B6B]/10 px-3.5 py-2.5 text-xs text-[#FFD4D4]"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-[#FF6B6B]" />
                <span>{feedError}</span>
              </div>
              <button
                type="button"
                onClick={() => setFeedError(null)}
                aria-label="Dismiss error"
                className="text-[#FFD4D4]/80 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Filter bar */}
          <div className="flex flex-col gap-2.5 rounded-xl border border-white/10 bg-[#141921] p-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter issues by title, label, repo..."
                aria-label="Filter sniper issues"
                className="w-full rounded-md border border-white/10 bg-[#0E1116] py-1.5 pl-8 pr-7 text-xs text-ink placeholder:text-ink-faint focus:border-[#3DDC97]/50"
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
              <div className="inline-flex items-center gap-0.5 rounded-md border border-white/10 bg-[#0E1116] p-0.5">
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
                    className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                      fitFilter === tab.id
                        ? "bg-[#181E27] text-ink ring-1 ring-white/15"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-[#0E1116] px-2.5 py-1 text-xs">
                <Filter className="h-3.5 w-3.5 text-ink-faint" />
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                  aria-label="Filter by tracking status"
                  className="bg-transparent text-xs text-ink focus:outline-none"
                >
                  <option value="all" className="bg-[#141921] text-ink">
                    All status
                  </option>
                  <option value="untracked" className="bg-[#141921] text-ink">
                    Untracked
                  </option>
                  <option value="new" className="bg-[#141921] text-ink">
                    New
                  </option>
                  <option value="working" className="bg-[#141921] text-ink">
                    Working
                  </option>
                  <option value="dismissed" className="bg-[#141921] text-ink">
                    Dismissed
                  </option>
                </select>
              </div>
            </div>
          </div>

          {/* Issue rows */}
          {issuesLoading ? (
            <div className="flex flex-col items-center justify-center gap-2.5 rounded-xl border border-white/10 bg-[#141921] py-14 text-xs text-ink-muted">
              <Loader2 className="h-5 w-5 animate-spin text-[#3DDC97]" />
              <span>Scanning watched repos & filtering noise...</span>
            </div>
          ) : watchlists.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/15 bg-[#141921] px-6 py-12 text-center">
              <Crosshair className="mx-auto h-6 w-6 text-[#3DDC97]/75" />
              <p className="mt-3 font-display text-sm font-semibold text-ink">
                No watched repositories yet
              </p>
              <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-ink-muted">
                Add a repo like{" "}
                <code className="rounded bg-[#181E27] px-1.5 py-0.5 font-mono text-xs text-ink">
                  fastapi/fastapi
                </code>{" "}
                in the Watchlists panel to discover unclaimed, high-fit issues.
              </p>
            </div>
          ) : visibleIssues.length === 0 ? (
            <div className="rounded-xl border border-white/10 bg-[#141921] px-6 py-12 text-center">
              <p className="text-sm font-medium text-ink-muted">
                No clean issues match your current filters.
              </p>
              {filteredNoiseCount > 0 && (
                <p className="mt-1 text-xs text-ink-faint">
                  {filteredNoiseCount} noisy {filteredNoiseCount === 1 ? "issue was" : "issues were"}{" "}
                  skipped (click Skipped above to inspect filter rules).
                </p>
              )}
            </div>
          ) : (
            <ul className="space-y-2">
              {visibleIssues.map((issue, idx) => {
                const fitMeta = FIT_BADGE_META[issue.fit_label];
                const bd = issue.gsoc_breakdown;
                const isExpanded = Boolean(expandedScores[issue.issue_url]);
                const isMutating = mutatingUrl === issue.issue_url;
                const isTracked = issue.tracked_issue_id !== null;
                const showWorkflowStrip = isTracked && issue.status !== "dismissed";

                const breakdownRows = [
                  {
                    label: "Activity / Recent Merges",
                    score: bd.active_repo_score,
                    max: bd.active_repo_max,
                    detail: bd.active_repo_detail,
                  },
                  {
                    label: "Response Time",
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
                    label: "Scope Clarity",
                    score: bd.scope_score,
                    max: bd.scope_max,
                    detail: bd.scope_detail,
                  },
                ];

                return (
                  <li
                    key={issue.issue_url}
                    style={{ animationDelay: `${Math.min(idx * 35, 280)}ms` }}
                    className={`animate-list-item rounded-lg border bg-[#141921] transition-colors ${
                      issue.status === "dismissed"
                        ? "border-white/[0.07] opacity-60"
                        : issue.status === "working"
                        ? "border-[#3DDC97]/40"
                        : "border-white/10 hover:border-white/20"
                    }`}
                  >
                    <div className="px-4 py-3">
                      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
                        {/* Left: Compact meta + title + labels */}
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[11px] text-ink-muted">
                            <span className="font-medium text-ink">
                              {issue.repo_full_name}#{issue.number}
                            </span>
                            {issue.updated_at && (
                              <span className="text-ink-faint">
                                Updated {formatRelativeTime(issue.updated_at)}
                              </span>
                            )}
                            <span className="inline-flex items-center gap-1 text-ink-faint">
                              <MessageSquare className="h-3 w-3" />
                              {issue.comments_count}
                            </span>
                            {bd.days_since_last_merge !== null && (
                              <span className="inline-flex items-center gap-1 text-[#3DDC97]/90">
                                <GitMerge className="h-3 w-3" />
                                Last merge {bd.days_since_last_merge}d ago
                              </span>
                            )}
                            {bd.median_time_to_first_review_hours !== null && (
                              <span className="inline-flex items-center gap-1 text-[#62B6FF]/90">
                                <Clock className="h-3 w-3" />
                                Median review {bd.median_time_to_first_review_hours}h
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <a
                              href={issue.issue_url}
                              target="_blank"
                              rel="noreferrer"
                              className="group/title inline-flex min-w-0 items-center gap-1.5 text-[14px] font-semibold leading-snug text-ink transition-colors hover:text-[#3DDC97]"
                            >
                              <span className="truncate">{issue.title}</span>
                              <ExternalLink className="h-3 w-3 shrink-0 text-ink-faint group-hover/title:text-[#3DDC97]" />
                            </a>

                            {issue.labels.slice(0, 3).map((label) => (
                              <span
                                key={label}
                                className="rounded border border-white/10 bg-[#0E1116] px-1.5 py-0.5 font-mono text-[10px] text-ink-muted"
                              >
                                {label}
                              </span>
                            ))}
                            {issue.labels.length > 3 && (
                              <span className="font-mono text-[10px] text-ink-faint">
                                +{issue.labels.length - 3}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Right: 3 inline mini-bars + radial score + compact controls */}
                        <div className="flex flex-wrap items-center gap-3 xl:shrink-0">
                          <div className="hidden flex-col gap-1 border-r border-white/10 pr-3 sm:flex">
                            <MiniScoreBar
                              label="Activity"
                              score={bd.active_repo_score}
                              max={bd.active_repo_max}
                              colorClass={fitMeta.barClass}
                              title={bd.active_repo_detail}
                            />
                            <MiniScoreBar
                              label="Response"
                              score={bd.responsiveness_score}
                              max={bd.responsiveness_max}
                              colorClass={fitMeta.barClass}
                              title={bd.responsiveness_detail}
                            />
                            <MiniScoreBar
                              label="Scope"
                              score={bd.scope_score}
                              max={bd.scope_max}
                              colorClass={fitMeta.barClass}
                              title={bd.scope_detail}
                            />
                          </div>

                          <button
                            type="button"
                            onClick={() => toggleScoreBreakdown(issue.issue_url)}
                            aria-expanded={isExpanded}
                            title="Toggle full 4-part score breakdown"
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-left transition-all hover:brightness-110 ${fitMeta.badgeClass}`}
                          >
                            <ScoreDial
                              score={issue.gsoc_score}
                              dialColor={fitMeta.dialColor}
                              trackColor={fitMeta.trackColor}
                            />
                            <div className="leading-tight">
                              <div className="tabular-nums font-display text-sm font-bold">
                                {issue.gsoc_score}
                                <span className="font-mono text-[10px] font-normal opacity-75">
                                  /100
                                </span>
                              </div>
                              <div className="font-mono text-[10px] font-medium uppercase tracking-wide">
                                {issue.fit_label}
                              </div>
                            </div>
                            {isExpanded ? (
                              <ChevronUp className="h-3.5 w-3.5 opacity-80" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 opacity-80" />
                            )}
                          </button>

                          <div className="flex items-center gap-1.5">
                            {!isTracked ? (
                              <button
                                type="button"
                                onClick={() => void handleTrackIssue(issue)}
                                disabled={isMutating}
                                className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-[#0E1116] px-2.5 py-1.5 text-xs font-medium text-ink-muted transition-colors hover:border-[#3DDC97]/45 hover:text-[#3DDC97] disabled:opacity-50"
                              >
                                {isMutating ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <BookmarkPlus className="h-3.5 w-3.5" />
                                )}
                                <span>Track</span>
                              </button>
                            ) : (
                              <div className="inline-flex items-center gap-0.5 rounded-md border border-white/10 bg-[#0E1116] p-0.5">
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
                            )}

                            <button
                              type="button"
                              onClick={() => void runBriefingRequest(issue, false)}
                              className="inline-flex items-center gap-1 rounded-md border border-[#3DDC97]/35 bg-[#3DDC97]/10 px-2.5 py-1.5 text-xs font-medium text-[#3DDC97] transition-colors hover:bg-[#3DDC97]/20"
                            >
                              <Sparkles className="h-3.5 w-3.5" />
                              <span>{issue.llm_briefing ? "View Brief" : "Briefing"}</span>
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Workflow status strip for tracked / working issues */}
                      {showWorkflowStrip && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-white/[0.08] pt-2 text-[11px]">
                          <BookmarkCheck className="mr-0.5 h-3.5 w-3.5 text-[#3DDC97]" />
                          <span
                            className={`rounded px-2 py-0.5 font-mono font-medium ${
                              issue.status === "working"
                                ? "bg-[#3DDC97]/15 text-[#3DDC97]"
                                : "bg-white/[0.05] text-ink-muted"
                            }`}
                          >
                            Working
                          </span>
                          <ArrowRight className="h-3 w-3 text-ink-faint" />
                          <button
                            type="button"
                            onClick={onCheckDiff}
                            className="rounded border border-[#3DDC97]/30 bg-[#0E1116] px-2 py-0.5 font-mono font-medium text-[#3DDC97] transition-colors hover:border-[#3DDC97]/60 hover:bg-[#3DDC97]/12"
                          >
                            Check diff
                          </button>
                          <ArrowRight className="h-3 w-3 text-ink-faint" />
                          <span className="rounded bg-white/[0.04] px-2 py-0.5 font-mono text-ink-faint">
                            PR opened
                          </span>
                          <ArrowRight className="h-3 w-3 text-ink-faint" />
                          <span className="rounded bg-white/[0.04] px-2 py-0.5 font-mono text-ink-faint">
                            Merged
                          </span>
                        </div>
                      )}

                      {/* Expandable full 4-part breakdown */}
                      {isExpanded && (
                        <div className="animate-fade-in mt-3 grid grid-cols-1 gap-3 rounded-lg border border-white/10 bg-[#0E1116] p-3.5 sm:grid-cols-2">
                          {breakdownRows.map((row) => {
                            const pct = row.max > 0 ? Math.round((row.score / row.max) * 100) : 0;
                            return (
                              <div key={row.label} className="space-y-1">
                                <div className="flex items-center justify-between gap-2 text-xs">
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
                                <p className="text-[11px] leading-snug text-ink-muted">
                                  {row.detail}
                                </p>
                              </div>
                            );
                          })}
                        </div>
                      )}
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
