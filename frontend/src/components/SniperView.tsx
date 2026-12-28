import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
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
import { useAuth } from "../context/AuthContext";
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
import { GlyphLottery } from "./GlyphLottery";
import { HeroDotGrid } from "./HeroDotGrid";

interface SniperViewProps {
  isAuthenticated: boolean;
  authLoading: boolean;
  onLoginWithGitHub: () => void;
  onCheckDiff: () => void;
}

type FitFilter = "all" | "high" | "moderate" | "low";
type WorkflowStage = "new" | "working" | "pr_opened" | "merged" | "dismissed";
type StatusFilter = "all" | "untracked" | WorkflowStage;

const WORKFLOW_OPTIONS: Array<{ value: WorkflowStage; label: string }> = [
  { value: "new", label: "New" },
  { value: "working", label: "Working" },
  { value: "pr_opened", label: "PR Opened" },
  { value: "merged", label: "Merged" },
  { value: "dismissed", label: "Dismissed" },
];

const FIT_BADGE_META: Record<
  GSoCFitLabel,
  { badgeClass: string; barClass: string; dialColor: string; trackColor: string }
> = {
  "High Fit": {
    badgeClass: "border-[#3DDC97]/35 bg-[#3DDC97]/10 text-[#3DDC97]",
    barClass: "bg-[#3DDC97]",
    dialColor: "#3DDC97",
    trackColor: "rgba(61, 220, 151, 0.18)",
  },
  Moderate: {
    badgeClass: "border-[#F2B84B]/35 bg-[#F2B84B]/10 text-[#F2B84B]",
    barClass: "bg-[#F2B84B]",
    dialColor: "#F2B84B",
    trackColor: "rgba(242, 184, 75, 0.18)",
  },
  "Low / Risky": {
    badgeClass: "border-[#FF6B6B]/35 bg-[#FF6B6B]/10 text-[#FF6B6B]",
    barClass: "bg-[#FF6B6B]",
    dialColor: "#FF6B6B",
    trackColor: "rgba(255, 107, 107, 0.18)",
  },
};

const SKIP_FILTER_RULES = [
  {
    label: "Already assigned",
    detail: "Issues with an active assignee are skipped to avoid duplicate work.",
  },
  {
    label: "Linked open or merged PR",
    detail: "Issues connected to an open or merged pull request are excluded.",
  },
  {
    label: "Claim comment detected",
    detail: 'Non-bot comments like "I want to work on this" or "assign me" are filtered out.',
  },
];

// Clearly-labeled sample preview shown only to signed-out visitors
const PREVIEW_ISSUES: Array<{
  repo: string;
  number: number;
  title: string;
  updated: string;
  comments: number;
  score: number;
  fit: GSoCFitLabel;
  label: string;
}> = [
  {
    repo: "fastapi/fastapi",
    number: 12481,
    title: "Support custom response_model validation errors in OpenAPI 3.1 schema generation",
    updated: "3h ago",
    comments: 2,
    score: 88,
    fit: "High Fit",
    label: "good first issue",
  },
  {
    repo: "encode/httpx",
    number: 3419,
    title: "Preserve query param ordering when merging base_url with relative request URLs",
    updated: "9h ago",
    comments: 1,
    score: 79,
    fit: "High Fit",
    label: "bug",
  },
  {
    repo: "pydantic/pydantic",
    number: 10942,
    title: "Improve error message when Field(frozen=True) conflicts with model_validator",
    updated: "1d ago",
    comments: 4,
    score: 64,
    fit: "Moderate",
    label: "help wanted",
  },
];

function stageStorageKey(userId: number | null): string {
  return `pulllint:sniper-stages:v1:${userId ?? "anon"}`;
}

function readStageOverrides(userId: number | null): Record<string, WorkflowStage> {
  if (typeof window === "undefined" || userId === null) return {};
  try {
    const raw = window.localStorage.getItem(stageStorageKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, WorkflowStage>)
      : {};
  } catch {
    return {};
  }
}

function writeStageOverrides(
  userId: number | null,
  overrides: Record<string, WorkflowStage>
): void {
  if (typeof window === "undefined" || userId === null) return;
  try {
    window.localStorage.setItem(stageStorageKey(userId), JSON.stringify(overrides));
  } catch {
    // Ignore storage failures.
  }
}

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
  const r = 12;
  const circumference = 2 * Math.PI * r;
  const arcLength = (circumference * 240) / 360;
  const filledLength = (arcLength * clamped) / 100;

  return (
    <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true" className="shrink-0">
      <g transform="rotate(150 16 16)">
        <circle
          cx="16"
          cy="16"
          r={r}
          fill="none"
          stroke={trackColor}
          strokeWidth="2.8"
          strokeDasharray={`${arcLength} ${circumference}`}
          strokeLinecap="round"
        />
        <circle
          cx="16"
          cy="16"
          r={r}
          fill="none"
          stroke={dialColor}
          strokeWidth="2.8"
          strokeDasharray={`${filledLength} ${circumference}`}
          strokeLinecap="round"
          className="transition-[stroke-dasharray] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
        />
      </g>
      <circle cx="16" cy="16" r="1.7" fill={dialColor} opacity="0.9" />
    </svg>
  );
}

export function SniperView({
  isAuthenticated,
  authLoading,
  onLoginWithGitHub,
  onCheckDiff,
}: SniperViewProps) {
  const { user } = useAuth();
  const userId = user?.id ?? null;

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
  const [skippedIssues, setSkippedIssues] = useState<
    NonNullable<SniperIssuesResponse["skipped_issues"]>
  >([]);
  const [showSkippedPanel, setShowSkippedPanel] = useState(false);
  const [repoMetrics, setRepoMetrics] = useState<Record<string, RepoMetrics>>({});
  const [repoErrors, setRepoErrors] = useState<Array<{ repo_full_name: string; error: string }>>(
    []
  );
  const [issuesLoading, setIssuesLoading] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);

  const [stageOverrides, setStageOverrides] = useState<Record<string, WorkflowStage>>(() =>
    readStageOverrides(userId)
  );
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

  useEffect(() => {
    setStageOverrides(readStageOverrides(userId));
  }, [userId]);

  const getEffectiveStage = useCallback(
    (issue: SniperIssue): WorkflowStage | null => {
      if (issue.tracked_issue_id === null) return null;
      const override = stageOverrides[issue.issue_url];
      if (override && issue.status === "working") {
        return override;
      }
      return issue.status ?? "new";
    },
    [stageOverrides]
  );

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

  const ensureIssueTracked = async (
    issue: SniperIssue,
    initialStatus: TrackedIssueStatus = "new"
  ): Promise<SniperIssue> => {
    if (issue.tracked_issue_id !== null) {
      return issue;
    }
    const tracked = await trackSniperIssue({
      watchlist_id: issue.watchlist_id,
      issue_url: issue.issue_url,
      title: issue.title,
      gsoc_score: issue.gsoc_score,
      gsoc_breakdown: issue.gsoc_breakdown as unknown as Record<string, unknown>,
      status: initialStatus,
    });
    const updated: SniperIssue = {
      ...issue,
      tracked_issue_id: tracked.id,
      status: tracked.status,
      llm_briefing: tracked.llm_briefing ?? issue.llm_briefing,
    };
    setIssues((prev) => prev.map((row) => (row.issue_url === issue.issue_url ? updated : row)));
    return updated;
  };

  const handleChangeWorkflowStage = async (issue: SniperIssue, nextStage: WorkflowStage) => {
    const dbStatus: TrackedIssueStatus =
      nextStage === "pr_opened" || nextStage === "merged" ? "working" : nextStage;

    setMutatingUrl(issue.issue_url);
    setFeedError(null);
    try {
      const ensured = await ensureIssueTracked(issue, dbStatus);
      if (ensured.tracked_issue_id === null) return;
      if (ensured.status !== dbStatus) {
        const updated = await updateTrackedIssueStatus(ensured.tracked_issue_id, dbStatus);
        setIssues((prev) =>
          prev.map((row) =>
            row.issue_url === issue.issue_url ? { ...row, status: updated.status } : row
          )
        );
      }

      setStageOverrides((prev) => {
        const next = { ...prev };
        if (nextStage === "pr_opened" || nextStage === "merged") {
          next[issue.issue_url] = nextStage;
        } else {
          delete next[issue.issue_url];
        }
        writeStageOverrides(userId, next);
        return next;
      });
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
    setBriefingText(refresh ? null : issue.llm_briefing);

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
          row.issue_url === ensured.issue_url ? { ...row, llm_briefing: resp.llm_briefing } : row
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

      const stage = getEffectiveStage(issue);
      if (statusFilter === "untracked" && stage !== null) return false;
      if (statusFilter !== "all" && statusFilter !== "untracked" && stage !== statusFilter) {
        return false;
      }

      if (q) {
        const hay =
          `${issue.repo_full_name} #${issue.number} ${issue.title} ${issue.labels.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [fitFilter, getEffectiveStage, issues, searchQuery, statusFilter]);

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

  // Signed-out Sniper Preview (3 realistic sample issues + Sign in CTA)
  if (!authLoading && !isAuthenticated) {
    return (
      <div className="relative min-h-[calc(100vh-3.5rem)] w-full overflow-x-clip">
        <HeroDotGrid />
        <div className="relative z-10 mx-auto max-w-4xl px-4 py-10 sm:px-8 sm:py-14">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
            <div className="max-w-xl space-y-2.5">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#141921] px-2.5 py-0.5 text-[11px] font-medium text-[#3DDC97]">
                <Crosshair className="h-3.5 w-3.5" />
                Preview · Sample issues
              </span>
              <h1 className="font-display text-3xl font-bold leading-tight tracking-tight text-ink sm:text-4xl">
                <GlyphLottery
                  text="Find unclaimed issues worth your time."
                  accentColor="#57ffc1"
                  direction="center"
                />
              </h1>
              <p className="text-sm leading-relaxed text-ink-muted">
                PullLint filters out assigned issues, linked PRs, and claim noise — then scores
                what remains so you can pick the best one first.
              </p>
            </div>

            <button
              type="button"
              onClick={onLoginWithGitHub}
              className="hover-lift inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-[#3DDC97] px-4 py-2.5 text-sm font-semibold text-[#0A1410] transition-colors hover:bg-[#52E3A4]"
            >
              <Github className="h-4 w-4" />
              <span>Sign in with GitHub</span>
            </button>
          </div>

          <div className="mt-8 divide-y divide-white/10 border-y border-white/10">
            {PREVIEW_ISSUES.map((sample) => {
              const fitMeta = FIT_BADGE_META[sample.fit];
              return (
                <div
                  key={`${sample.repo}#${sample.number}`}
                  className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="line-clamp-2 text-[15px] font-semibold leading-snug text-ink">
                      {sample.title}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-muted">
                      <span className="font-mono text-ink-faint">
                        {sample.repo}#{sample.number}
                      </span>
                      <span>· {sample.updated}</span>
                      <span className="inline-flex items-center gap-1">
                        <MessageSquare className="h-3 w-3" />
                        <span className="font-mono">{sample.comments}</span>
                      </span>
                      <span className="rounded border border-white/10 px-1.5 py-px text-[11px] text-ink-muted">
                        {sample.label}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    <div
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 ${fitMeta.badgeClass}`}
                    >
                      <ScoreDial
                        score={sample.score}
                        dialColor={fitMeta.dialColor}
                        trackColor={fitMeta.trackColor}
                      />
                      <div className="leading-tight">
                        <div className="tabular-nums font-mono text-sm font-semibold">
                          {sample.score}/100
                        </div>
                        <div className="text-[11px] font-medium">{sample.fit}</div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={onLoginWithGitHub}
                      className="rounded-md border border-white/10 px-3 py-1.5 text-xs font-medium text-ink-muted transition-colors hover:border-[#3DDC97]/40 hover:text-[#3DDC97]"
                    >
                      Briefing
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <p className="mt-4 text-xs text-ink-faint">
            Sample data shown above. Sign in with GitHub to add your own repo watchlists and
            generate real Gemini briefings.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 px-4 py-6 sm:px-6">
      {/* Summary header — clean flat divider instead of stacked box */}
      <div className="flex flex-col gap-4 border-b border-white/10 pb-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
              {summaryHeadline}
            </h1>
            {watchlists.length > 0 && !issuesLoading && (
              <span className="text-xs text-ink-muted">
                <span className="font-mono">{issues.length}</span> clean across{" "}
                <span className="font-mono">{watchlists.length}</span>{" "}
                {watchlists.length === 1 ? "repo" : "repos"}
              </span>
            )}
          </div>
          <p className="text-xs text-ink-muted">
            Assigned issues, linked PRs, and claim comments are filtered out automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setFitFilter((prev) => (prev === "high" ? "all" : "high"))}
            aria-pressed={fitFilter === "high"}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
              fitFilter === "high"
                ? "border-[#3DDC97]/55 bg-[#3DDC97]/15 text-[#3DDC97]"
                : "border-white/10 bg-[#141921] text-ink-muted hover:border-[#3DDC97]/40 hover:text-ink"
            }`}
          >
            <span className="tabular-nums font-mono font-semibold text-[#3DDC97]">
              {highFitCount}
            </span>
            <span>High fit</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSkippedPanel((prev) => !prev)}
            aria-expanded={showSkippedPanel}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
              showSkippedPanel
                ? "border-[#F2B84B]/55 bg-[#F2B84B]/15 text-[#F2B84B]"
                : "border-white/10 bg-[#141921] text-ink-muted hover:border-[#F2B84B]/40 hover:text-ink"
            }`}
          >
            <span className="tabular-nums font-mono font-semibold text-[#F2B84B]">
              {filteredNoiseCount}
            </span>
            <span>Skipped</span>
          </button>

          <button
            type="button"
            onClick={() => void loadIssues(selectedWatchlistId)}
            disabled={issuesLoading || watchlists.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#141921] px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:border-[#3DDC97]/45 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 text-[#3DDC97] ${issuesLoading ? "animate-spin" : ""}`}
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Expandable Skipped Breakdown */}
      {showSkippedPanel && (
        <div className="animate-fade-in rounded-lg border border-[#F2B84B]/30 bg-[#141921] p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-[#F2B84B]">
              <span className="font-mono">{filteredNoiseCount}</span> noisy{" "}
              {filteredNoiseCount === 1 ? "issue" : "issues"} filtered out
            </p>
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
            <ul className="mt-3 divide-y divide-white/[0.08]">
              {skippedIssues.map((skipped, idx) => (
                <li
                  key={`${skipped.issue_url ?? skipped.number ?? idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
                >
                  <span className="min-w-0 flex-1 text-ink">
                    {skipped.repo_full_name && skipped.number && (
                      <span className="mr-1.5 font-mono text-ink-faint">
                        {skipped.repo_full_name}#{skipped.number}
                      </span>
                    )}
                    {skipped.title || "Filtered issue"}
                  </span>
                  <span className="shrink-0 text-[#F2B84B]">
                    {skipped.reason || "Noise filter matched"}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <ul className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              {SKIP_FILTER_RULES.map((rule) => (
                <li key={rule.label} className="border-t border-white/10 pt-2">
                  <div className="text-xs font-semibold text-ink">{rule.label}</div>
                  <p className="mt-0.5 text-xs leading-snug text-ink-muted">{rule.detail}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Split workbench */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[296px_minmax(0,1fr)]">
        {/* Left: Watchlists (single source of repo-level metrics) */}
        <aside aria-label="Repository watchlists" className="h-fit space-y-5">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-ink">Watchlists</h2>
              <span className="tabular-nums font-mono text-xs text-ink-faint">
                {watchlists.length}
              </span>
            </div>

            <form onSubmit={handleAddWatchlist} className="space-y-2.5">
              <input
                id="sniper-repo-input"
                type="text"
                value={repoInput}
                onChange={(e) => {
                  setRepoInput(e.target.value);
                  if (watchlistError) setWatchlistError(null);
                }}
                placeholder="owner/repo (e.g. fastapi/fastapi)"
                aria-label="GitHub repository owner/repo"
                required
                className="w-full rounded-lg border border-white/10 bg-[#141921] px-3 py-2 font-mono text-xs text-ink placeholder:font-sans placeholder:text-ink-faint focus:border-[#3DDC97]/60"
              />
              <input
                id="sniper-labels-input"
                type="text"
                value={labelsInput}
                onChange={(e) => setLabelsInput(e.target.value)}
                placeholder="Labels (optional, comma-separated)"
                aria-label="Optional issue labels"
                className="w-full rounded-lg border border-white/10 bg-[#141921] px-3 py-2 text-xs text-ink placeholder:text-ink-faint focus:border-[#3DDC97]/60"
              />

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
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#3DDC97] px-3.5 py-2 text-xs font-semibold text-[#0A1410] transition-colors hover:bg-[#52E3A4] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {addingRepo ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                <span>Add to Watchlist</span>
              </button>
            </form>
          </div>

          <div className="border-t border-white/10 pt-3">
            {watchlistsLoading && watchlists.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-5 text-xs text-ink-muted">
                <Loader2 className="h-4 w-4 animate-spin text-[#3DDC97]" />
                <span>Loading repos...</span>
              </div>
            ) : watchlists.length === 0 ? (
              <p className="py-3 text-xs text-ink-muted">
                Add a repository above to start scanning open issues.
              </p>
            ) : (
              <ul className="divide-y divide-white/[0.07]">
                <li className="pb-1.5">
                  <button
                    type="button"
                    onClick={() => handleSelectWatchlist(null)}
                    className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs font-medium transition-colors ${
                      selectedWatchlistId === null
                        ? "bg-[#181E27] text-[#3DDC97]"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    <span>All watched repos</span>
                    <span className="tabular-nums font-mono text-xs text-ink-faint">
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
                      className={`group relative py-1.5 ${
                        active ? "border-l-2 border-[#3DDC97] pl-2" : ""
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectWatchlist(wl.id)}
                        className="w-full rounded-md px-2 py-1.5 pr-9 text-left transition-colors hover:bg-[#141921]"
                      >
                        <div className="truncate font-mono text-xs font-medium text-ink">
                          {wl.repo_full_name}
                        </div>

                        {wl.labels.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {wl.labels.map((label) => (
                              <span
                                key={label}
                                className="rounded bg-[#181E27] px-1.5 py-0.5 text-[11px] text-ink-muted"
                              >
                                {label}
                              </span>
                            ))}
                          </div>
                        )}

                        {/* Repo-level timing metrics shown once here */}
                        {metrics && (
                          <div className="mt-1.5 space-y-0.5 text-[11px] text-ink-muted">
                            <div className="flex items-center gap-1.5">
                              <GitMerge className="h-3 w-3 shrink-0 text-[#3DDC97]" />
                              <span>
                                Last merge{" "}
                                <span className="font-mono text-ink">
                                  {metrics.days_since_last_merge !== null &&
                                  metrics.days_since_last_merge !== undefined
                                    ? `${metrics.days_since_last_merge}d`
                                    : "n/a"}
                                </span>
                                {metrics.days_since_last_merge !== null &&
                                  metrics.days_since_last_merge !== undefined &&
                                  " ago"}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <Clock className="h-3 w-3 shrink-0 text-[#62B6FF]" />
                              <span>
                                Median review{" "}
                                <span className="font-mono text-ink">
                                  {metrics.median_time_to_first_review_hours !== null &&
                                  metrics.median_time_to_first_review_hours !== undefined
                                    ? `${metrics.median_time_to_first_review_hours}h`
                                    : "n/a"}
                                </span>
                              </span>
                            </div>
                          </div>
                        )}
                      </button>

                      <div className="absolute right-1 top-3">
                        {isDeleting ? (
                          <span className="block p-1 text-ink-faint">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          </span>
                        ) : isConfirming ? (
                          <div className="flex items-center gap-0.5 rounded border border-[#FF6B6B]/40 bg-[#141921] p-0.5">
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
                            className="rounded p-1 text-ink-faint opacity-0 transition-opacity hover:text-[#FF6B6B] focus-visible:opacity-100 group-hover:opacity-100"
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

        {/* Right: Minimal Scannable Issue List */}
        <section aria-label="Scored issue feed" className="min-w-0 space-y-4">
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

          {/* Calm single-row filter bar */}
          <div className="flex flex-col gap-2.5 border-b border-white/10 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter issues by title, label, or repo..."
                aria-label="Filter sniper issues"
                className="w-full rounded-lg border border-white/10 bg-[#141921] py-1.5 pl-8 pr-7 text-xs text-ink placeholder:text-ink-faint focus:border-[#3DDC97]/50"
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
              <div className="inline-flex items-center gap-0.5 rounded-lg border border-white/10 bg-[#141921] p-0.5">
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
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      fitFilter === tab.id
                        ? "bg-[#181E27] text-ink ring-1 ring-white/15"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#141921] px-2.5 py-1.5 text-xs">
                <Filter className="h-3.5 w-3.5 text-ink-faint" />
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                  aria-label="Filter by workflow status"
                  className="bg-transparent text-xs text-ink focus:outline-none"
                >
                  <option value="all" className="bg-[#141921] text-ink">
                    All status
                  </option>
                  <option value="untracked" className="bg-[#141921] text-ink">
                    Untracked
                  </option>
                  {WORKFLOW_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value} className="bg-[#141921] text-ink">
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {issuesLoading ? (
            <div className="flex flex-col items-center justify-center gap-2.5 py-14 text-xs text-ink-muted">
              <Loader2 className="h-5 w-5 animate-spin text-[#3DDC97]" />
              <span>Scanning watched repos & filtering noise...</span>
            </div>
          ) : watchlists.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/15 px-6 py-12 text-center">
              <Crosshair className="mx-auto h-6 w-6 text-[#3DDC97]/75" />
              <p className="mt-3 font-display text-sm font-semibold text-ink">
                No watched repositories yet
              </p>
              <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-ink-muted">
                Add a repo like{" "}
                <code className="rounded bg-[#181E27] px-1.5 py-0.5 font-mono text-xs text-ink">
                  fastapi/fastapi
                </code>{" "}
                to see unclaimed, high-fit issues.
              </p>
            </div>
          ) : visibleIssues.length === 0 ? (
            <div className="py-12 text-center">
              <p className="text-sm font-medium text-ink-muted">
                No clean issues match your current filters.
              </p>
              {filteredNoiseCount > 0 && (
                <p className="mt-1 text-xs text-ink-faint">
                  <span className="font-mono">{filteredNoiseCount}</span> noisy{" "}
                  {filteredNoiseCount === 1 ? "issue was" : "issues were"} skipped — click Skipped
                  above for details.
                </p>
              )}
            </div>
          ) : (
            <ul className="divide-y divide-white/10 border-b border-white/10">
              {visibleIssues.map((issue, idx) => {
                const fitMeta = FIT_BADGE_META[issue.fit_label];
                const bd = issue.gsoc_breakdown;
                const isExpanded = Boolean(expandedScores[issue.issue_url]);
                const isMutating = mutatingUrl === issue.issue_url;
                const stage = getEffectiveStage(issue);

                const breakdownRows = [
                  {
                    label: "Activity / Recent merges",
                    score: bd.active_repo_score,
                    max: bd.active_repo_max,
                    detail: bd.active_repo_detail,
                  },
                  {
                    label: "Response time",
                    score: bd.responsiveness_score,
                    max: bd.responsiveness_max,
                    detail: bd.responsiveness_detail,
                  },
                  {
                    label: "Unclaimed / No linked PR",
                    score: bd.unclaimed_score,
                    max: bd.unclaimed_max,
                    detail: bd.unclaimed_detail,
                  },
                  {
                    label: "Scope clarity",
                    score: bd.scope_score,
                    max: bd.scope_max,
                    detail: bd.scope_detail,
                  },
                ];

                return (
                  <li
                    key={issue.issue_url}
                    style={{ animationDelay: `${Math.min(idx * 30, 240)}ms` }}
                    className={`animate-list-item py-4 transition-colors ${
                      stage === "dismissed" ? "opacity-55" : ""
                    }`}
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-5">
                      {/* Left: Full-width title (up to 2 lines) + one concise metadata line */}
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <a
                          href={issue.issue_url}
                          target="_blank"
                          rel="noreferrer"
                          className="group/title block text-[15px] font-semibold leading-snug text-ink transition-colors hover:text-[#3DDC97]"
                        >
                          <span className="line-clamp-2">{issue.title}</span>
                        </a>

                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-muted">
                          <span className="font-mono text-ink-faint">
                            {issue.repo_full_name}#{issue.number}
                          </span>
                          {issue.updated_at && (
                            <span>· updated {formatRelativeTime(issue.updated_at)}</span>
                          )}
                          <span className="inline-flex items-center gap-1">
                            <MessageSquare className="h-3 w-3 text-ink-faint" />
                            <span className="font-mono">{issue.comments_count}</span>
                          </span>
                          {stage === "working" && (
                            <button
                              type="button"
                              onClick={onCheckDiff}
                              className="inline-flex items-center gap-1 font-medium text-[#3DDC97] underline-offset-4 hover:underline"
                            >
                              <span>Check diff</span>
                              <ArrowRight className="h-3 w-3" />
                            </button>
                          )}
                          <a
                            href={issue.issue_url}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Open issue #${issue.number} on GitHub`}
                            className="inline-flex items-center text-ink-faint hover:text-[#3DDC97]"
                          >
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      </div>

                      {/* Right: Score pill (expands all 4 parts) + single workflow selector + primary Briefing button */}
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => toggleScoreBreakdown(issue.issue_url)}
                          aria-expanded={isExpanded}
                          title="Show all 4 score components"
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-left transition-all hover:brightness-110 ${fitMeta.badgeClass}`}
                        >
                          <ScoreDial
                            score={issue.gsoc_score}
                            dialColor={fitMeta.dialColor}
                            trackColor={fitMeta.trackColor}
                          />
                          <span className="tabular-nums font-mono text-sm font-semibold leading-none">
                            {issue.gsoc_score}
                          </span>
                          {isExpanded ? (
                            <ChevronUp className="h-3.5 w-3.5 opacity-80" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 opacity-80" />
                          )}
                        </button>

                        <select
                          aria-label={`Workflow status for ${issue.repo_full_name}#${issue.number}`}
                          value={stage ?? ""}
                          disabled={isMutating}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (!val) return;
                            void handleChangeWorkflowStage(issue, val as WorkflowStage);
                          }}
                          className={`h-8 rounded-lg border px-2 text-xs font-medium transition-colors focus:border-[#3DDC97]/60 disabled:opacity-50 ${
                            stage === "working"
                              ? "border-[#3DDC97]/40 bg-[#3DDC97]/10 text-[#3DDC97]"
                              : stage === "pr_opened" || stage === "merged"
                              ? "border-[#62B6FF]/40 bg-[#62B6FF]/10 text-[#8AC9FF]"
                              : "border-white/10 bg-[#141921] text-ink-muted hover:text-ink"
                          }`}
                        >
                          {stage === null && (
                            <option value="" className="bg-[#141921] text-ink">
                              Track...
                            </option>
                          )}
                          {WORKFLOW_OPTIONS.map((opt) => (
                            <option
                              key={opt.value}
                              value={opt.value}
                              className="bg-[#141921] text-ink"
                            >
                              {opt.label}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          onClick={() => void runBriefingRequest(issue, false)}
                          className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#3DDC97] px-3 text-xs font-semibold text-[#0A1410] transition-colors hover:bg-[#52E3A4]"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>{issue.llm_briefing ? "View Briefing" : "Briefing"}</span>
                        </button>
                      </div>
                    </div>

                    {/* Expandable full 4-part score breakdown so math explicitly adds up */}
                    {isExpanded && (
                      <div className="animate-fade-in mt-3 rounded-lg border border-white/10 bg-[#141921] p-4">
                        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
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
                                    className={`h-full rounded-full transition-[width] duration-300 ${fitMeta.barClass}`}
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                                <p className="text-xs leading-snug text-ink-muted">{row.detail}</p>
                              </div>
                            );
                          })}
                        </div>

                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 text-xs">
                          <span className="text-ink-muted">
                            <span className="font-mono text-ink">{bd.active_repo_score}</span>{" "}
                            Activity +{" "}
                            <span className="font-mono text-ink">{bd.responsiveness_score}</span>{" "}
                            Response +{" "}
                            <span className="font-mono text-ink">{bd.unclaimed_score}</span>{" "}
                            Unclaimed +{" "}
                            <span className="font-mono text-ink">{bd.scope_score}</span> Scope
                          </span>
                          <span className="tabular-nums font-mono font-semibold text-ink">
                            = {bd.total_score}/100 ({issue.fit_label})
                          </span>
                        </div>
                      </div>
                    )}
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
