import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Code2,
  KeyRound,
  ListChecks,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  ScrollText,
  ShieldCheck,
  X,
} from "lucide-react";

import {
  ApiError,
  createDiffReview,
  createGithubReview,
  createReviewJob,
  deleteReview,
  getHealth,
  getReview,
  getStoredApiKey,
  listReviews,
  setStoredApiKey,
  streamReviewJob,
  suppressFinding,
} from "./api/client";
import { AuditDrawer } from "./components/AuditDrawer";
import { CipherReveal } from "./components/CipherReveal";
import { DiffViewer } from "./components/DiffViewer";
import { FallingRays } from "./components/FallingRays";
import { FindingsList } from "./components/FindingsList";
import { GlitchText } from "./components/GlitchText";
import { InputPanel } from "./components/InputPanel";
import { Sidebar } from "./components/Sidebar";
import StrokeText from "./components/StrokeText";
import { SummaryHeader } from "./components/SummaryHeader";
import type {
  JumpTarget,
  ReviewDetail,
  ReviewFinding,
  ReviewJobEvent,
  ReviewSummary,
  Severity,
} from "./types/review";

type ActiveTab = "diff" | "findings";

const HISTORY_OPEN_STORAGE_KEY = "pulllint:history-open";
const DESKTOP_MEDIA_QUERY = "(min-width: 1024px)";

function readDesktopHistoryPreference(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const stored = window.localStorage.getItem(HISTORY_OPEN_STORAGE_KEY);
    if (stored === "true") return true;
    if (stored === "false") return false;
  } catch {
    // Ignore storage access errors.
  }
  return true;
}

function readInitialIsDesktop(): boolean {
  if (typeof window === "undefined") return true;
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function BrandMark() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect width="24" height="24" rx="6" fill="#0e1f1a" stroke="#10b981" strokeOpacity="0.45" />
      <path
        d="M8.25 7.5H6.5V16.5H8.25"
        stroke="#34d399"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M15.75 7.5H17.5V16.5H15.75"
        stroke="#34d399"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M9.5 12.25L11.25 14L14.75 9.75"
        stroke="#e6ebf2"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const ENGINE_SPECS = [
  { label: "Rule Suites", value: "6 modules", detail: "SCR · SEC · HYG · CMP · AST · DEP" },
  { label: "Policy & Export", value: ".pulllint.yml", detail: "SARIF 2.1.0 · Markdown · JSON" },
  { label: "Ingestion", value: "Jobs + SSE", detail: "ETag cache · HMAC webhooks" },
];

export default function App() {
  const [reviews, setReviews] = useState<ReviewSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [minRisk, setMinRisk] = useState(0);

  const [activeReview, setActiveReview] = useState<ReviewDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [suppressingId, setSuppressingId] = useState<number | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [jobProgress, setJobProgress] = useState<ReviewJobEvent | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>("diff");
  const [severityFilter, setSeverityFilter] = useState<Severity | "all">("all");
  const [hideSuppressed, setHideSuppressed] = useState(false);
  const [jumpTarget, setJumpTarget] = useState<JumpTarget | null>(null);

  const [showNewModal, setShowNewModal] = useState(false);
  const [showAuditDrawer, setShowAuditDrawer] = useState(false);
  const [showKeyModal, setShowKeyModal] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState(() => getStoredApiKey());
  const [hasApiKey, setHasApiKey] = useState(() => Boolean(getStoredApiKey()));
  const [authRequiredAlert, setAuthRequiredAlert] = useState(false);

  const [isDesktop, setIsDesktop] = useState<boolean>(() => readInitialIsDesktop());
  const [historyOpen, setHistoryOpen] = useState<boolean>(() =>
    readInitialIsDesktop() ? readDesktopHistoryPreference() : false
  );
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [apiStatus, setApiStatus] = useState<"checking" | "online" | "offline">("checking");

  const activeRequestRef = useRef(0);
  const listRequestRef = useRef(0);
  const jumpNonceRef = useRef(0);
  const initialSelectionDoneRef = useRef(false);
  const streamAbortRef = useRef<AbortController | null>(null);

  const handleApiError = useCallback((err: unknown, fallback: string): string => {
    if (err instanceof ApiError && err.status === 401) {
      setAuthRequiredAlert(true);
    }
    return err instanceof Error ? err.message : fallback;
  }, []);

  const fetchReviewsList = useCallback(
    async (searchTerm: string, riskFloor: number) => {
      const reqId = ++listRequestRef.current;
      setHistoryLoading(true);
      try {
        const items = await listReviews({ search: searchTerm, minRisk: riskFloor });
        if (reqId !== listRequestRef.current) return items;
        setReviews(items);
        setGlobalError(null);
        setAuthRequiredAlert(false);
        return items;
      } catch (err) {
        if (reqId !== listRequestRef.current) return [];
        setGlobalError(handleApiError(err, "Failed to load review history."));
        return [];
      } finally {
        if (reqId === listRequestRef.current) {
          setHistoryLoading(false);
        }
      }
    },
    [handleApiError]
  );

  const loadReviewDetail = useCallback(
    async (id: number) => {
      const reqId = ++activeRequestRef.current;
      setDetailLoading(true);
      setGlobalError(null);
      try {
        const detail = await getReview(id);
        if (reqId !== activeRequestRef.current) return;
        setActiveReview(detail);
        setActiveTab("diff");
        setSeverityFilter("all");
        setJumpTarget(null);
      } catch (err) {
        if (reqId !== activeRequestRef.current) return;
        if (err instanceof ApiError && err.status === 404) {
          setActiveReview(null);
        } else {
          setGlobalError(handleApiError(err, "Failed to load review details."));
        }
      } finally {
        if (reqId === activeRequestRef.current) {
          setDetailLoading(false);
        }
      }
    },
    [handleApiError]
  );

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    let active = true;
    getHealth()
      .then(() => {
        if (active) setApiStatus("online");
      })
      .catch(() => {
        if (active) setApiStatus("offline");
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(async () => {
      const items = await fetchReviewsList(search, minRisk);
      if (!initialSelectionDoneRef.current) {
        initialSelectionDoneRef.current = true;
        if (items.length > 0 && !search && minRisk === 0) {
          void loadReviewDetail(items[0].id);
        }
      }
    }, search ? 240 : 0);

    return () => window.clearTimeout(timer);
  }, [search, minRisk, fetchReviewsList, loadReviewDetail]);

  const toggleHistory = useCallback(() => {
    if (window.matchMedia(DESKTOP_MEDIA_QUERY).matches) {
      setHistoryOpen((prev) => {
        const next = !prev;
        try {
          window.localStorage.setItem(HISTORY_OPEN_STORAGE_KEY, String(next));
        } catch {
          // Ignore storage access errors.
        }
        return next;
      });
    } else {
      setMobileSidebarOpen((prev) => !prev);
    }
  }, []);

  useEffect(() => {
    const mql = window.matchMedia(DESKTOP_MEDIA_QUERY);
    const onChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches);
      if (event.matches) {
        setMobileSidebarOpen(false);
        setHistoryOpen(readDesktopHistoryPreference());
      } else {
        setHistoryOpen(false);
      }
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowNewModal(false);
        setShowAuditDrawer(false);
        setShowKeyModal(false);
        setMobileSidebarOpen(false);
        return;
      }

      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "b" &&
        !isEditableElement(event.target)
      ) {
        event.preventDefault();
        toggleHistory();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleHistory]);

  const handleReviewCreated = useCallback(
    async (created: ReviewDetail) => {
      activeRequestRef.current += 1;
      setDetailLoading(false);
      setActiveReview(created);
      setActiveTab("diff");
      setSeverityFilter("all");
      setJumpTarget(null);
      setShowNewModal(false);
      setMobileSidebarOpen(false);
      setApiStatus("online");

      if (search || minRisk > created.risk_score) {
        setSearch("");
        setMinRisk(0);
      } else {
        await fetchReviewsList(search, minRisk);
      }
    },
    [fetchReviewsList, minRisk, search]
  );

  const runBackgroundJob = async (
    payload: Parameters<typeof createReviewJob>[0]
  ): Promise<ReviewDetail> => {
    streamAbortRef.current?.abort();
    const controller = new AbortController();
    streamAbortRef.current = controller;

    const job = await createReviewJob(payload);
    setJobProgress({
      id: job.id,
      status: job.status,
      progress: job.progress,
      stage: job.stage,
      review_id: job.review_id,
    });

    const finalEvent = await streamReviewJob(
      job.id,
      (event) => setJobProgress(event),
      controller.signal
    );

    if (finalEvent.status === "failed") {
      throw new Error(finalEvent.error_message || "Background analysis job failed.");
    }
    if (finalEvent.status !== "completed" || !finalEvent.review_id) {
      throw new Error("Job stream ended before completion.");
    }

    return getReview(finalEvent.review_id);
  };

  const handleSubmitGithub = async (prUrl: string, useBackgroundJob: boolean) => {
    setSubmitting(true);
    setSubmitError(null);
    setJobProgress(null);
    try {
      const created = useBackgroundJob
        ? await runBackgroundJob({ source_type: "github", pr_url: prUrl })
        : await createGithubReview(prUrl);
      await handleReviewCreated(created);
    } catch (err) {
      setSubmitError(handleApiError(err, "Failed to analyze GitHub PR."));
    } finally {
      setSubmitting(false);
      setJobProgress(null);
    }
  };

  const handleSubmitDiff = async (
    title: string | null,
    diffText: string,
    policyYaml: string | null,
    useBackgroundJob: boolean
  ) => {
    setSubmitting(true);
    setSubmitError(null);
    setJobProgress(null);
    try {
      const created = useBackgroundJob
        ? await runBackgroundJob({
            source_type: "diff",
            title,
            diff_text: diffText,
            policy_yaml: policyYaml,
          })
        : await createDiffReview(title, diffText, policyYaml);
      await handleReviewCreated(created);
    } catch (err) {
      setSubmitError(handleApiError(err, "Failed to analyze raw diff."));
    } finally {
      setSubmitting(false);
      setJobProgress(null);
    }
  };

  const handleToggleSuppress = useCallback(
    async (findingId: number, suppress: boolean, reason?: string | null) => {
      setSuppressingId(findingId);
      setGlobalError(null);
      try {
        const updated = await suppressFinding(findingId, suppress, reason);
        setActiveReview((prev) => {
          if (!prev || prev.id !== updated.review_id) return prev;
          return {
            ...prev,
            risk_score: updated.review_risk_score,
            risk_rating: updated.review_risk_rating,
            policy_passed: updated.review_policy_passed,
            critical_count: updated.review_critical_count,
            warning_count: updated.review_warning_count,
            info_count: updated.review_info_count,
            findings: prev.findings.map((item) =>
              item.id === updated.id
                ? {
                    ...item,
                    is_suppressed: updated.is_suppressed,
                    suppression_reason: updated.suppression_reason,
                  }
                : item
            ),
          };
        });
        setReviews((prev) =>
          prev.map((row) =>
            row.id === updated.review_id
              ? {
                  ...row,
                  risk_score: updated.review_risk_score,
                  risk_rating: updated.review_risk_rating,
                  policy_passed: updated.review_policy_passed,
                  critical_count: updated.review_critical_count,
                  warning_count: updated.review_warning_count,
                  info_count: updated.review_info_count,
                }
              : row
          )
        );
      } catch (err) {
        setGlobalError(handleApiError(err, "Failed to update finding suppression."));
      } finally {
        setSuppressingId(null);
      }
    },
    [handleApiError]
  );

  const handleDeleteReview = async (id: number) => {
    setDeletingId(id);
    setGlobalError(null);
    try {
      await deleteReview(id);
      const remaining = reviews.filter((item) => item.id !== id);
      setReviews(remaining);

      if (activeReview?.id === id) {
        activeRequestRef.current += 1;
        setJumpTarget(null);
        setSeverityFilter("all");
        if (remaining.length > 0) {
          void loadReviewDetail(remaining[0].id);
        } else {
          setActiveReview(null);
          setDetailLoading(false);
        }
      }
    } catch (err) {
      setGlobalError(handleApiError(err, "Failed to delete review."));
    } finally {
      setDeletingId(null);
    }
  };

  const handleSaveApiKey = () => {
    setStoredApiKey(apiKeyDraft);
    setHasApiKey(Boolean(apiKeyDraft.trim()));
    setShowKeyModal(false);
    setAuthRequiredAlert(false);
    void fetchReviewsList(search, minRisk);
  };

  const handleJumpToFinding = useCallback((finding: ReviewFinding) => {
    jumpNonceRef.current += 1;
    setActiveTab("diff");
    setJumpTarget({
      filePath: finding.file_path,
      lineNumber: finding.line_number,
      nonce: jumpNonceRef.current,
    });
  }, []);

  const handleJumpConsumed = useCallback(() => {
    setJumpTarget(null);
  }, []);

  const handleJumpToSeverity = useCallback((severity: Severity) => {
    setSeverityFilter(severity);
    setActiveTab("findings");
  }, []);

  const openNewReview = () => {
    setSubmitError(null);
    setJobProgress(null);
    setMobileSidebarOpen(false);
    if (activeReview) {
      setShowNewModal(true);
    }
  };

  const activeFindingsCount = activeReview
    ? activeReview.findings.filter((f) => !f.is_suppressed).length
    : 0;

  return (
    <div className="relative min-h-screen bg-[#05070a] text-ink">
      <FallingRays
        rayWidth={0.0065}
        motionBlur={0.4}
        stagger={0.125}
        color1="#0068ff"
        color2="#00ffba"
        className="fixed inset-0 z-0 opacity-75"
      />
      <div className="relative z-10 flex min-h-screen flex-col">
      {/* Top header bar */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-surface/95 px-4 backdrop-blur-sm">
        <div className="flex items-center gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={() => {
              setActiveReview(null);
              setJumpTarget(null);
              setSubmitError(null);
            }}
            className="flex items-center gap-2.5 text-left"
          >
            <BrandMark />
            <div className="flex items-baseline gap-2">
              <span className="font-display text-base font-bold tracking-tight text-ink">
                PullLint
              </span>
              <span className="hidden font-mono text-[10px] uppercase tracking-widest text-ink-faint sm:inline">
                AST & Policy Workbench
              </span>
            </div>
          </button>

          <button
            type="button"
            onClick={toggleHistory}
            aria-expanded={isDesktop ? historyOpen : mobileSidebarOpen}
            aria-controls="pulllint-history-sidebar"
            title="Toggle History sidebar (Ctrl/Cmd + B)"
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              (isDesktop ? historyOpen : mobileSidebarOpen)
                ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-300 hover:bg-emerald-500/20"
                : "border-line bg-canvas text-ink-muted hover:border-line-strong hover:text-ink"
            }`}
          >
            {(isDesktop ? historyOpen : mobileSidebarOpen) ? (
              <PanelLeftClose className="h-3.5 w-3.5" />
            ) : (
              <PanelLeftOpen className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">History</span>
            <span className="tabular-nums rounded bg-surface-elevated px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
              {reviews.length}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAuditDrawer(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs font-medium text-ink-muted transition-colors hover:border-line-strong hover:text-ink"
          >
            <ScrollText className="h-3.5 w-3.5 text-sky-400" />
            <span className="hidden sm:inline">Audit Log</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setApiKeyDraft(getStoredApiKey());
              setShowKeyModal(true);
            }}
            title="Configure optional X-PullLint-Key header"
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              authRequiredAlert
                ? "border-rose-500/45 bg-rose-500/15 text-rose-200"
                : hasApiKey
                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                : "border-line bg-canvas text-ink-muted hover:border-line-strong hover:text-ink"
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">
              {authRequiredAlert ? "Key Required" : hasApiKey ? "Key Set" : "API Key"}
            </span>
          </button>

          <div
            className="hidden items-center gap-1.5 rounded-full border border-line bg-canvas px-2.5 py-1 font-mono text-[11px] md:inline-flex"
            title="FastAPI backend status"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                apiStatus === "online"
                  ? "bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]"
                  : apiStatus === "offline"
                  ? "bg-rose-400"
                  : "bg-amber-400"
              }`}
            />
            <span className="text-ink-muted">
              {apiStatus === "online"
                ? "API Online"
                : apiStatus === "offline"
                ? "API Offline"
                : "Checking"}
            </span>
          </div>

          {activeReview && (
            <button
              type="button"
              onClick={openNewReview}
              className="hover-lift inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">New Review</span>
            </button>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Desktop Collapsible Sidebar */}
        <div
          id="pulllint-history-sidebar"
          aria-hidden={!historyOpen}
          className={`hidden shrink-0 overflow-hidden transition-[width,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none lg:block ${
            historyOpen
              ? "w-[290px] opacity-100"
              : "pointer-events-none invisible w-0 opacity-0"
          }`}
        >
          <div className="sticky top-14 h-[calc(100vh-3.5rem)] w-[290px]">
            <Sidebar
              reviews={reviews}
              activeReviewId={activeReview?.id ?? null}
              loading={historyLoading}
              search={search}
              minRisk={minRisk}
              deletingId={deletingId}
              onSearchChange={setSearch}
              onMinRiskChange={setMinRisk}
              onSelectReview={(id) => void loadReviewDetail(id)}
              onDeleteReview={(id) => void handleDeleteReview(id)}
              onNewReview={openNewReview}
            />
          </div>
        </div>

        {/* Floating left-edge reopen pill when desktop History is collapsed */}
        {!historyOpen && (
          <button
            type="button"
            onClick={toggleHistory}
            aria-expanded={false}
            aria-controls="pulllint-history-sidebar"
            title="Open History sidebar (Ctrl/Cmd + B)"
            className="hover-lift fixed bottom-5 left-4 z-20 hidden items-center gap-1.5 rounded-full border border-line-strong bg-surface/90 px-3 py-1.5 text-xs font-medium text-ink shadow-panel backdrop-blur-sm hover:border-emerald-500/45 hover:text-emerald-300 lg:inline-flex"
          >
            <PanelLeftOpen className="h-3.5 w-3.5 text-emerald-400" />
            <span>History ({reviews.length})</span>
          </button>
        )}

        {/* Mobile Sidebar Drawer */}
        {mobileSidebarOpen && (
          <div className="fixed inset-0 z-40 flex lg:hidden">
            <div
              className="fixed inset-0 bg-black/70 backdrop-blur-[1px]"
              onClick={() => setMobileSidebarOpen(false)}
            />
            <div className="relative z-10 h-full w-80 max-w-[88vw] shadow-2xl">
              <Sidebar
                reviews={reviews}
                activeReviewId={activeReview?.id ?? null}
                loading={historyLoading}
                search={search}
                minRisk={minRisk}
                deletingId={deletingId}
                onSearchChange={setSearch}
                onMinRiskChange={setMinRisk}
                onSelectReview={(id) => {
                  setMobileSidebarOpen(false);
                  void loadReviewDetail(id);
                }}
                onDeleteReview={(id) => void handleDeleteReview(id)}
                onNewReview={openNewReview}
                onCloseMobile={() => setMobileSidebarOpen(false)}
              />
            </div>
          </div>
        )}

        {/* Main Workspace */}
        <main className="min-w-0 flex-1">
          {globalError && (
            <div className="mx-auto max-w-[1440px] px-4 pt-4 sm:px-6">
              <div
                role="alert"
                className="flex items-center justify-between gap-3 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
              >
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                  <span>{globalError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setGlobalError(null)}
                  aria-label="Dismiss error"
                  className="text-rose-300/80 hover:text-rose-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {detailLoading ? (
            <div className="flex h-[calc(100vh-3.5rem)] flex-col items-center justify-center gap-3 text-sm text-ink-muted">
              <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
              <span>Loading diff & static findings...</span>
            </div>
          ) : activeReview ? (
            <div className="mx-auto max-w-[1440px] space-y-5 px-4 py-5 sm:px-6 sm:py-6">
              <SummaryHeader
                review={activeReview}
                onJumpToSeverity={handleJumpToSeverity}
                onExportError={(msg) => setGlobalError(msg)}
              />

              {/* Workspace Tabs */}
              <div className="flex items-center justify-between border-b border-line">
                <div role="tablist" aria-label="Review workspace tabs" className="flex items-center gap-1">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "diff"}
                    onClick={() => setActiveTab("diff")}
                    className={`relative inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium transition-colors ${
                      activeTab === "diff" ? "text-ink" : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    <Code2 className="h-4 w-4" />
                    Diff View
                    <span className="tabular-nums rounded bg-surface-elevated px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                      {activeReview.total_files}
                    </span>
                    {activeTab === "diff" && (
                      <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-emerald-400" />
                    )}
                  </button>

                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "findings"}
                    onClick={() => setActiveTab("findings")}
                    className={`relative inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium transition-colors ${
                      activeTab === "findings" ? "text-ink" : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    <ListChecks className="h-4 w-4" />
                    All Findings
                    <span
                      className={`tabular-nums rounded px-1.5 py-0.5 font-mono text-[10px] ${
                        activeFindingsCount > 0
                          ? "bg-rose-500/15 text-rose-300"
                          : "bg-emerald-500/15 text-emerald-300"
                      }`}
                    >
                      {activeFindingsCount}
                    </span>
                    {activeTab === "findings" && (
                      <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-emerald-400" />
                    )}
                  </button>
                </div>
              </div>

              {activeTab === "diff" ? (
                <DiffViewer
                  files={activeReview.files}
                  findings={activeReview.findings}
                  jumpTarget={jumpTarget}
                  hideSuppressed={hideSuppressed}
                  suppressingId={suppressingId}
                  onHideSuppressedChange={setHideSuppressed}
                  onToggleSuppress={handleToggleSuppress}
                  onJumpConsumed={handleJumpConsumed}
                />
              ) : (
                <FindingsList
                  findings={activeReview.findings}
                  severityFilter={severityFilter}
                  hideSuppressed={hideSuppressed}
                  suppressingId={suppressingId}
                  onSeverityFilterChange={setSeverityFilter}
                  onHideSuppressedChange={setHideSuppressed}
                  onToggleSuppress={handleToggleSuppress}
                  onJumpToFinding={handleJumpToFinding}
                />
              )}
            </div>
          ) : (
            <div className="bg-engineering-grid min-h-[calc(100vh-3.5rem)]">
              <div className="mx-auto max-w-4xl px-4 py-10 sm:px-8 sm:py-14">
                <div className="animate-fade-up max-w-2xl">
                  <div className="group inline-flex max-w-full items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 font-mono text-[10px] font-medium text-emerald-300 transition-colors hover:border-emerald-400/50 sm:text-[11px]">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    <GlitchText text="AST + policy static analysis · FastAPI + SSE" />
                  </div>

                  <h1 className="mt-4 font-display text-3xl font-bold leading-[1.08] tracking-tight text-ink sm:text-4xl lg:text-[44px]">
                    <CipherReveal text="Inspect PR risk before code lands on main." />
                  </h1>

                  <p className="mt-3 max-w-xl text-sm leading-relaxed text-ink-muted sm:text-[15px]">
                    Analyze any public GitHub Pull Request or raw{" "}
                    <code className="rounded bg-surface-elevated px-1.5 py-0.5 font-mono text-xs text-ink">
                      git diff
                    </code>{" "}
                    with optional{" "}
                    <code className="rounded bg-surface-elevated px-1.5 py-0.5 font-mono text-xs text-ink">
                      .pulllint.yml
                    </code>{" "}
                    policies, Python AST checks, dependency drift detection, live SSE jobs, and
                    SARIF/Markdown exports.
                  </p>
                </div>

                <div className="animate-fade-up-delay-1 mt-7">
                  <InputPanel
                    submitting={submitting}
                    error={submitError}
                    jobProgress={jobProgress}
                    onClearError={() => setSubmitError(null)}
                    onSubmitGithub={handleSubmitGithub}
                    onSubmitDiff={handleSubmitDiff}
                  />
                </div>

                <div className="animate-fade-up-delay-2 mt-6 grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-3">
                  {ENGINE_SPECS.map((spec) => (
                    <div key={spec.label} className="bg-surface/90 px-4 py-3.5">
                      <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                        {spec.label}
                      </div>
                      <div className="mt-1.5 flex items-center justify-start">
                        <StrokeText
                          text={spec.value}
                          fontSize={26}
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
                      <div className="mt-1 font-mono text-[11px] text-ink-muted">
                        {spec.detail}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* New Review Modal */}
      {showNewModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Run a new review"
          onClick={() => setShowNewModal(false)}
        >
          <div
            className="animate-modal-enter w-full max-w-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between px-1">
              <h2 className="font-display text-base font-semibold text-ink">
                Run a New Review
              </h2>
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                aria-label="Close modal"
                className="rounded-md p-1 text-ink-muted hover:bg-surface-elevated hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <InputPanel
              compact
              submitting={submitting}
              error={submitError}
              jobProgress={jobProgress}
              onClearError={() => setSubmitError(null)}
              onSubmitGithub={handleSubmitGithub}
              onSubmitDiff={handleSubmitDiff}
            />
          </div>
        </div>
      )}

      {/* API Key Modal */}
      {showKeyModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Configure PullLint API key"
          onClick={() => setShowKeyModal(false)}
        >
          <div
            className="animate-modal-enter w-full max-w-md rounded-xl border border-line bg-surface p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-emerald-400" />
                <h2 className="font-display text-sm font-semibold text-ink">
                  Workspace API Key
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowKeyModal(false)}
                aria-label="Close API key settings"
                className="rounded-md p-1 text-ink-muted hover:bg-surface-elevated hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-ink-muted">
              Only required when the backend runs with{" "}
              <code className="rounded bg-surface-elevated px-1 py-0.5 font-mono text-[11px] text-ink">
                REQUIRE_AUTH=true
              </code>
              . Stored locally in your browser and sent via{" "}
              <code className="rounded bg-surface-elevated px-1 py-0.5 font-mono text-[11px] text-ink">
                X-PullLint-Key
              </code>
              .
            </p>
            <input
              type="password"
              value={apiKeyDraft}
              onChange={(e) => setApiKeyDraft(e.target.value)}
              placeholder="Enter API key (leave blank to clear)"
              className="mt-3 w-full rounded-lg border border-line-strong bg-canvas px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-faint focus:border-emerald-500/60"
            />
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setApiKeyDraft("");
                  setStoredApiKey("");
                  setHasApiKey(false);
                  setShowKeyModal(false);
                  void fetchReviewsList(search, minRisk);
                }}
                className="rounded-md border border-line bg-canvas px-3 py-1.5 text-xs text-ink-muted hover:text-ink"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={handleSaveApiKey}
                className="rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400"
              >
                Save Key
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Audit Log Slide-Over Drawer */}
      <AuditDrawer
        open={showAuditDrawer}
        onClose={() => setShowAuditDrawer(false)}
        onAuthError={() => setAuthRequiredAlert(true)}
      />
      </div>
    </div>
  );
}
