import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Code2,
  ListChecks,
  Loader2,
  Menu,
  Plus,
  ShieldCheck,
  X,
} from "lucide-react";

import {
  ApiError,
  createDiffReview,
  createGithubReview,
  deleteReview,
  getHealth,
  getReview,
  listReviews,
} from "./api/client";
import { DiffViewer } from "./components/DiffViewer";
import { FindingsList } from "./components/FindingsList";
import { InputPanel } from "./components/InputPanel";
import { Sidebar } from "./components/Sidebar";
import { SummaryHeader } from "./components/SummaryHeader";
import type {
  JumpTarget,
  ReviewDetail,
  ReviewFinding,
  ReviewSummary,
  Severity,
} from "./types/review";

type ActiveTab = "diff" | "findings";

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
  { label: "Rule Suites", value: "4 modules", detail: "SCR · SEC · HYG · CMP" },
  { label: "Scope", value: "+Added only", detail: "Zero legacy line blame" },
  { label: "Risk Model", value: "0–100 score", detail: "Deterministic weights" },
];

export default function App() {
  const [reviews, setReviews] = useState<ReviewSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [minRisk, setMinRisk] = useState(0);

  const [activeReview, setActiveReview] = useState<ReviewDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>("diff");
  const [severityFilter, setSeverityFilter] = useState<Severity | "all">("all");
  const [jumpTarget, setJumpTarget] = useState<JumpTarget | null>(null);

  const [showNewModal, setShowNewModal] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [apiStatus, setApiStatus] = useState<"checking" | "online" | "offline">("checking");

  const activeRequestRef = useRef(0);
  const listRequestRef = useRef(0);
  const jumpNonceRef = useRef(0);
  const initialSelectionDoneRef = useRef(false);

  const fetchReviewsList = useCallback(async (searchTerm: string, riskFloor: number) => {
    const reqId = ++listRequestRef.current;
    setHistoryLoading(true);
    try {
      const items = await listReviews({ search: searchTerm, minRisk: riskFloor });
      if (reqId !== listRequestRef.current) return items;
      setReviews(items);
      setGlobalError(null);
      return items;
    } catch (err) {
      if (reqId !== listRequestRef.current) return [];
      const message = err instanceof ApiError ? err.message : "Failed to load review history.";
      setGlobalError(message);
      return [];
    } finally {
      if (reqId === listRequestRef.current) {
        setHistoryLoading(false);
      }
    }
  }, []);

  const loadReviewDetail = useCallback(async (id: number) => {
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
        setGlobalError(err instanceof Error ? err.message : "Failed to load review details.");
      }
    } finally {
      if (reqId === activeRequestRef.current) {
        setDetailLoading(false);
      }
    }
  }, []);

  // Backend health probe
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

  // Debounced history fetch on mount + filter changes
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

  // Escape closes overlays
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowNewModal(false);
        setMobileSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleReviewCreated = useCallback(
    async (created: ReviewDetail) => {
      // Cancel any stale detail load and activate immediately
      activeRequestRef.current += 1;
      setDetailLoading(false);
      setActiveReview(created);
      setActiveTab("diff");
      setSeverityFilter("all");
      setJumpTarget(null);
      setShowNewModal(false);
      setMobileSidebarOpen(false);
      setApiStatus("online");

      // Refresh sidebar list; clear restrictive filters if the new review would be hidden
      if (search || minRisk > created.risk_score) {
        setSearch("");
        setMinRisk(0);
      } else {
        await fetchReviewsList(search, minRisk);
      }
    },
    [fetchReviewsList, minRisk, search]
  );

  const handleSubmitGithub = async (prUrl: string) => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const created = await createGithubReview(prUrl);
      await handleReviewCreated(created);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Failed to analyze GitHub PR.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitDiff = async (title: string | null, diffText: string) => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const created = await createDiffReview(title, diffText);
      await handleReviewCreated(created);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Failed to analyze raw diff.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteReview = async (id: number) => {
    setDeletingId(id);
    setGlobalError(null);
    try {
      await deleteReview(id);
      const remaining = reviews.filter((item) => item.id !== id);
      setReviews(remaining);

      // If deleting the active review, cleanly switch to next or clear detail pane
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
      setGlobalError(err instanceof Error ? err.message : "Failed to delete review.");
    } finally {
      setDeletingId(null);
    }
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
    setMobileSidebarOpen(false);
    if (activeReview) {
      setShowNewModal(true);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      {/* Top header bar */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-surface/95 px-4 backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            aria-label="Open review history"
            className="rounded-md border border-line bg-surface-elevated p-1.5 text-ink-muted hover:text-ink lg:hidden"
          >
            <Menu className="h-4 w-4" />
          </button>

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
                Static PR Review
              </span>
            </div>
          </button>
        </div>

        <div className="flex items-center gap-3">
          <div
            className="hidden items-center gap-1.5 rounded-full border border-line bg-canvas px-2.5 py-1 font-mono text-[11px] sm:inline-flex"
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
              New Review
            </button>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Desktop Sidebar */}
        <div className="hidden w-[290px] shrink-0 lg:block">
          <div className="sticky top-14 h-[calc(100vh-3.5rem)]">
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
              <SummaryHeader review={activeReview} onJumpToSeverity={handleJumpToSeverity} />

              {/* Workspace Tabs */}
              <div className="flex items-center justify-between border-b border-line">
                <div role="tablist" aria-label="Review workspace tabs" className="flex items-center gap-1">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "diff"}
                    onClick={() => setActiveTab("diff")}
                    className={`relative inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium transition-colors ${
                      activeTab === "diff"
                        ? "text-ink"
                        : "text-ink-muted hover:text-ink"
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
                      activeTab === "findings"
                        ? "text-ink"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    <ListChecks className="h-4 w-4" />
                    All Findings
                    <span
                      className={`tabular-nums rounded px-1.5 py-0.5 font-mono text-[10px] ${
                        activeReview.findings.length > 0
                          ? "bg-rose-500/15 text-rose-300"
                          : "bg-emerald-500/15 text-emerald-300"
                      }`}
                    >
                      {activeReview.findings.length}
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
                  onJumpConsumed={handleJumpConsumed}
                />
              ) : (
                <FindingsList
                  findings={activeReview.findings}
                  severityFilter={severityFilter}
                  onSeverityFilterChange={setSeverityFilter}
                  onJumpToFinding={handleJumpToFinding}
                />
              )}
            </div>
          ) : (
            /* Empty / Workbench Landing View */
            <div className="bg-engineering-grid min-h-[calc(100vh-3.5rem)]">
              <div className="mx-auto max-w-4xl px-4 py-10 sm:px-8 sm:py-14">
                <div className="animate-fade-up max-w-2xl">
                  <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 font-mono text-[11px] font-medium text-emerald-300">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Deterministic static analysis · Python + FastAPI
                  </div>

                  <h1 className="mt-4 font-display text-3xl font-bold leading-[1.08] tracking-tight text-ink sm:text-4xl lg:text-[44px]">
                    Inspect PR risk before code lands on main.
                  </h1>

                  <p className="mt-3 max-w-xl text-sm leading-relaxed text-ink-muted sm:text-[15px]">
                    Paste any public GitHub Pull Request URL or raw{" "}
                    <code className="rounded bg-surface-elevated px-1.5 py-0.5 font-mono text-xs text-ink">
                      git diff
                    </code>
                    . PullLint parses every hunk, flags secrets, security sinks, hygiene debt, and
                    complexity spikes on added lines only, and scores risk from 0 to 100.
                  </p>
                </div>

                <div className="animate-fade-up-delay-1 mt-7">
                  <InputPanel
                    submitting={submitting}
                    error={submitError}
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
                      <div className="mt-1 font-display text-sm font-semibold text-ink">
                        {spec.value}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-ink-muted">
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

      {/* New Review Modal (when viewing an existing review) */}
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
              onClearError={() => setSubmitError(null)}
              onSubmitGithub={handleSubmitGithub}
              onSubmitDiff={handleSubmitDiff}
            />
          </div>
        </div>
      )}
    </div>
  );
}
