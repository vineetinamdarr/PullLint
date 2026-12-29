import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Code2,
  Crosshair,
  Github,
  KeyRound,
  ListChecks,
  Loader2,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from "lucide-react";

import {
  ApiError,
  claimGuestReviews,
  createDiffReview,
  createGithubReview,
  createReviewJob,
  deleteUserReview,
  getHealth,
  getReview,
  getStoredApiKey,
  getUserReview,
  listUserReviews,
  saveUserReview,
  setStoredApiKey,
  streamReviewJob,
  suppressFinding,
} from "./api/client";
import { AuditDrawer } from "./components/AuditDrawer";
import { CipherReveal } from "./components/CipherReveal";
import { DiffViewer } from "./components/DiffViewer";
import { FindingsList } from "./components/FindingsList";
import { GlitchText } from "./components/GlitchText";
import { HeroDotGrid } from "./components/HeroDotGrid";
import { InputPanel } from "./components/InputPanel";
import { LegalPage } from "./components/LegalPage";
import { PipelineStrip } from "./components/PipelineStrip";
import { SampleDiffPreview } from "./components/SampleDiffPreview";
import { Sidebar } from "./components/Sidebar";
import { SniperView } from "./components/SniperView";
import StrokeText from "./components/StrokeText";
import { SummaryHeader } from "./components/SummaryHeader";
import { useAuth } from "./context/AuthContext";
import { SAMPLE_DIFF_TEXT, SAMPLE_DIFF_TITLE } from "./data/sampleDiff";
import type {
  GuestReviewRecord,
  HistoryItem,
  JumpTarget,
  PullLintReviewRecord,
  ReviewDetail,
  ReviewFinding,
  ReviewJobEvent,
  Severity,
} from "./types/review";
import {
  clearGuestReviews,
  dbRecordToHistoryItem,
  guestRecordToHistoryItem,
  normalizeStoredReviewDetail,
  readGuestReviews,
  removeGuestReview,
  toClaimPayload,
  toGuestReviewRecord,
  upsertGuestReview,
} from "./utils/guestReviews";

type ActiveTab = "diff" | "findings";
type WorkspaceMode = "review" | "sniper";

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

const KNOWN_PATHS = new Set([
  "/",
  "/index.html",
  "/api/auth/github/callback",
  "/privacy",
  "/terms",
]);
const GITHUB_REPO_URL = "https://github.com/vineetinamdarr/PullLint";

function normalizePathname(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/") return "/";
  const withoutTrailing = trimmed.replace(/\/+$/, "");
  return withoutTrailing || "/";
}

function readCurrentPathname(): string {
  if (typeof window === "undefined") return "/";
  return normalizePathname(window.location.pathname);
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
  {
    label: "Secrets Guard",
    value: "Leaked keys",
    detail: "Catches hardcoded API tokens & private keys before merge",
  },
  {
    label: "Dependency Risk",
    value: "Risky deps",
    detail: "Flags unpinned versions & insecure HTTP package installs",
  },
  {
    label: "Team Policy",
    value: "Policy rules",
    detail: "Enforces .pulllint.yml thresholds & SARIF reports",
  },
];

export default function App() {
  const { user, isAuthenticated, loading: authLoading, loginWithGitHub, logout } = useAuth();

  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>("review");
  const [currentPath, setCurrentPath] = useState<string>(() => readCurrentPathname());
  const isLegalPage = currentPath === "/privacy" || currentPath === "/terms";
  const isNotFound = !KNOWN_PATHS.has(currentPath);
  const isReviewView = !isNotFound && !isLegalPage && workspaceMode === "review";
  const isSniperView = !isNotFound && !isLegalPage && workspaceMode === "sniper";

  const navigatePath = useCallback((path: "/privacy" | "/terms") => {
    if (typeof window !== "undefined" && normalizePathname(window.location.pathname) !== path) {
      window.history.pushState({}, "", path);
    }
    setCurrentPath(path);
    window.scrollTo({ top: 0 });
  }, []);

  const navigateHome = useCallback((mode: WorkspaceMode) => {
    if (typeof window !== "undefined" && normalizePathname(window.location.pathname) !== "/") {
      window.history.pushState({}, "", "/");
    }
    setCurrentPath("/");
    setWorkspaceMode(mode);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setCurrentPath(readCurrentPathname());
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Guest (localStorage) + Authenticated (DB /api/reviews) history state
  const [guestRecords, setGuestRecords] = useState<GuestReviewRecord[]>(() => readGuestReviews());
  const [dbRecords, setDbRecords] = useState<PullLintReviewRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [claimNotice, setClaimNotice] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [minRisk, setMinRisk] = useState(0);

  const [activeReview, setActiveReview] = useState<ReviewDetail | null>(null);
  const [activeReviewKey, setActiveReviewKey] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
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
  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const [showAuditDrawer, setShowAuditDrawer] = useState(false);
  const [showKeyModal, setShowKeyModal] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState(() => getStoredApiKey());
  const [hasApiKey, setHasApiKey] = useState(() => Boolean(getStoredApiKey()));
  const [authRequiredAlert, setAuthRequiredAlert] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);

  const [isDesktop, setIsDesktop] = useState<boolean>(() => readInitialIsDesktop());
  const [historyOpen, setHistoryOpen] = useState<boolean>(() => {
    if (!readInitialIsDesktop()) return false;
    return readGuestReviews().length > 0 ? readDesktopHistoryPreference() : false;
  });
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [apiStatus, setApiStatus] = useState<"checking" | "online" | "offline">("checking");

  const activeRequestRef = useRef(0);
  const listRequestRef = useRef(0);
  const jumpNonceRef = useRef(0);
  const streamAbortRef = useRef<AbortController | null>(null);
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);
  const initialModeSetRef = useRef(false);
  const historyUserToggledRef = useRef(false);

  // Default signed-in users into IssueSniper on initial auth resolution (unless on 404 or legal path)
  useEffect(() => {
    if (authLoading || initialModeSetRef.current) return;
    initialModeSetRef.current = true;
    if (isAuthenticated && !isNotFound && !isLegalPage) {
      setWorkspaceMode("sniper");
    }
  }, [authLoading, isAuthenticated, isLegalPage, isNotFound]);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user?.avatar_url]);

  const handleApiError = useCallback((err: unknown, fallback: string): string => {
    if (err instanceof ApiError && err.status === 401) {
      if (err.message.toLowerCase().includes("x-pulllint-key")) {
        setAuthRequiredAlert(true);
      }
    }
    return err instanceof Error ? err.message : fallback;
  }, []);

  const fetchDbReviews = useCallback(
    async (searchTerm: string) => {
      const reqId = ++listRequestRef.current;
      setHistoryLoading(true);
      try {
        const items = await listUserReviews({ q: searchTerm, limit: 100 });
        if (reqId !== listRequestRef.current) return items;
        setDbRecords(items);
        setAuthRequiredAlert(false);
        return items;
      } catch (err) {
        if (reqId !== listRequestRef.current) return [];
        setGlobalError(handleApiError(err, "Failed to load saved reviews."));
        return [];
      } finally {
        if (reqId === listRequestRef.current) {
          setHistoryLoading(false);
        }
      }
    },
    [handleApiError]
  );

  // Clean up ?auth=success|error query param after GitHub OAuth redirect
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authResult = params.get("auth");
    if (!authResult) return;

    params.delete("auth");
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", nextUrl);

    if (authResult === "error") {
      setGlobalError("GitHub sign-in was cancelled or failed. You can continue as a guest.");
    } else if (authResult === "success" && readGuestReviews().length > 0) {
      if (window.matchMedia(DESKTOP_MEDIA_QUERY).matches) {
        setHistoryOpen(true);
      } else {
        setMobileSidebarOpen(true);
      }
    }
  }, []);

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

  // Load strictly user-scoped DB reviews when logged in; read localStorage when guest
  useEffect(() => {
    if (authLoading) return;
    if (!isAuthenticated) {
      setDbRecords([]);
      setGuestRecords(readGuestReviews());
      setHistoryLoading(false);
      return;
    }

    const timer = window.setTimeout(() => {
      void fetchDbReviews(search);
    }, search ? 240 : 0);

    return () => window.clearTimeout(timer);
  }, [authLoading, isAuthenticated, search, fetchDbReviews]);

  const allHistoryItems = useMemo<HistoryItem[]>(() => {
    const rawItems = isAuthenticated
      ? dbRecords.map(dbRecordToHistoryItem)
      : guestRecords.map(guestRecordToHistoryItem);

    const q = search.trim().toLowerCase();
    return rawItems.filter((item) => {
      if (item.riskScore < minRisk) return false;
      if (!isAuthenticated && q) {
        const hay = `${item.title} ${item.repoLabel} ${item.summaryText ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [dbRecords, guestRecords, isAuthenticated, minRisk, search]);

  const totalHistoryCount = isAuthenticated ? dbRecords.length : guestRecords.length;

  const toggleHistory = useCallback(() => {
    historyUserToggledRef.current = true;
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

  // Keep History sidebar closed when empty unless user explicitly opened it
  useEffect(() => {
    if (authLoading || historyLoading || historyUserToggledRef.current) return;
    if (totalHistoryCount === 0 && historyOpen) {
      setHistoryOpen(false);
    }
  }, [authLoading, historyLoading, historyOpen, totalHistoryCount]);

  useEffect(() => {
    const mql = window.matchMedia(DESKTOP_MEDIA_QUERY);
    const onChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches);
      if (event.matches) {
        setMobileSidebarOpen(false);
        setHistoryOpen(totalHistoryCount > 0 ? readDesktopHistoryPreference() : false);
      } else {
        setHistoryOpen(false);
      }
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [totalHistoryCount]);

  useEffect(() => {
    if (!showToolsMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (toolsMenuRef.current && !toolsMenuRef.current.contains(event.target as Node)) {
        setShowToolsMenu(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [showToolsMenu]);

  useEffect(() => {
    if (!isReviewView) {
      setShowToolsMenu(false);
      setMobileSidebarOpen(false);
    }
  }, [isReviewView]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowNewModal(false);
        setShowToolsMenu(false);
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
        !isEditableElement(event.target) &&
        isReviewView
      ) {
        event.preventDefault();
        toggleHistory();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isReviewView, toggleHistory]);

  const handleSelectHistoryItem = useCallback(
    async (item: HistoryItem) => {
      setWorkspaceMode("review");
      setGlobalError(null);
      setClaimNotice(null);

      if (item.isGuest || item.dbId === null) {
        const record = guestRecords.find((r) => r.pr_url_or_diff_hash === item.hash);
        if (!record) return;
        const normalized = normalizeStoredReviewDetail(record.review_output, {
          id: 0,
          title: record.title,
          created_at: record.created_at,
          hash: record.pr_url_or_diff_hash,
        });
        activeRequestRef.current += 1;
        setDetailLoading(false);
        setActiveReview(normalized);
        setActiveReviewKey(item.key);
        setActiveTab("diff");
        setSeverityFilter("all");
        setJumpTarget(null);
        return;
      }

      const reqId = ++activeRequestRef.current;
      setDetailLoading(true);
      try {
        const saved = await getUserReview(item.dbId);
        if (reqId !== activeRequestRef.current) return;
        const normalized = normalizeStoredReviewDetail(saved.review_output, {
          id: saved.id,
          title: saved.title,
          created_at: saved.created_at,
          hash: saved.pr_url_or_diff_hash,
        });
        setActiveReview(normalized);
        setActiveReviewKey(`db:${saved.id}`);
        setActiveTab("diff");
        setSeverityFilter("all");
        setJumpTarget(null);
      } catch (err) {
        if (reqId !== activeRequestRef.current) return;
        if (err instanceof ApiError && err.status === 404) {
          setActiveReview(null);
          setActiveReviewKey(null);
        } else {
          setGlobalError(handleApiError(err, "Failed to load saved review."));
        }
      } finally {
        if (reqId === activeRequestRef.current) {
          setDetailLoading(false);
        }
      }
    },
    [guestRecords, handleApiError]
  );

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
      setWorkspaceMode("review");
      setClaimNotice(null);

      const guestRecord = await toGuestReviewRecord(created);
      if (isAuthenticated) {
        try {
          const saved = await saveUserReview(toClaimPayload(guestRecord));
          setActiveReviewKey(`db:${saved.id}`);
          await fetchDbReviews(search);
        } catch (err) {
          setActiveReviewKey(null);
          setGlobalError(
            handleApiError(
              err,
              "Review completed, but saving to your account history failed."
            )
          );
        }
      } else {
        const updated = upsertGuestReview(guestRecord);
        setGuestRecords(updated);
        setActiveReviewKey(`guest:${guestRecord.pr_url_or_diff_hash}`);
      }

      if (minRisk > created.risk_score) {
        setMinRisk(0);
      }
    },
    [fetchDbReviews, handleApiError, isAuthenticated, minRisk, search]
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
        const nextDetail: ReviewDetail | null =
          activeReview && activeReview.id === updated.review_id
            ? {
                ...activeReview,
                risk_score: updated.review_risk_score,
                risk_rating: updated.review_risk_rating,
                policy_passed: updated.review_policy_passed,
                critical_count: updated.review_critical_count,
                warning_count: updated.review_warning_count,
                info_count: updated.review_info_count,
                findings: activeReview.findings.map((item) =>
                  item.id === updated.id
                    ? {
                        ...item,
                        is_suppressed: updated.is_suppressed,
                        suppression_reason: updated.suppression_reason,
                      }
                    : item
                ),
              }
            : null;

        if (nextDetail) {
          setActiveReview(nextDetail);
          if (!isAuthenticated) {
            const guestRecord = await toGuestReviewRecord(nextDetail);
            setGuestRecords(upsertGuestReview(guestRecord));
          }
        }
      } catch (err) {
        setGlobalError(handleApiError(err, "Failed to update finding suppression."));
      } finally {
        setSuppressingId(null);
      }
    },
    [activeReview, handleApiError, isAuthenticated]
  );

  const handleDeleteReview = async (item: HistoryItem) => {
    setDeletingKey(item.key);
    setGlobalError(null);
    try {
      if (item.isGuest || item.dbId === null) {
        const nextGuest = removeGuestReview(item.hash);
        setGuestRecords(nextGuest);
      } else {
        await deleteUserReview(item.dbId);
        setDbRecords((prev) => prev.filter((row) => row.id !== item.dbId));
      }

      if (activeReviewKey === item.key) {
        activeRequestRef.current += 1;
        setActiveReview(null);
        setActiveReviewKey(null);
        setJumpTarget(null);
        setSeverityFilter("all");
        setDetailLoading(false);
      }
    } catch (err) {
      setGlobalError(handleApiError(err, "Failed to delete review."));
    } finally {
      setDeletingKey(null);
    }
  };

  const handleClaimGuestReviews = async () => {
    if (!isAuthenticated || guestRecords.length === 0 || claiming) return;
    setClaiming(true);
    setGlobalError(null);
    setClaimNotice(null);
    try {
      const saved = await claimGuestReviews(guestRecords.map(toClaimPayload));
      clearGuestReviews();
      setGuestRecords([]);
      await fetchDbReviews(search);
      setClaimNotice(
        saved.length > 0
          ? `Claimed ${saved.length} guest ${saved.length === 1 ? "review" : "reviews"} to your account.`
          : "All guest reviews were already saved in your account."
      );
    } catch (err) {
      setGlobalError(handleApiError(err, "Failed to claim guest reviews."));
    } finally {
      setClaiming(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    setDbRecords([]);
    setClaimNotice(null);
    setGuestRecords(readGuestReviews());
    if (activeReviewKey?.startsWith("db:")) {
      setActiveReview(null);
      setActiveReviewKey(null);
    }
  };

  const handleSaveApiKey = () => {
    setStoredApiKey(apiKeyDraft);
    setHasApiKey(Boolean(apiKeyDraft.trim()));
    setShowKeyModal(false);
    setAuthRequiredAlert(false);
    if (isAuthenticated) {
      void fetchDbReviews(search);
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
    setJobProgress(null);
    setMobileSidebarOpen(false);
    setWorkspaceMode("review");
    if (activeReview) {
      setShowNewModal(true);
    }
  };

  const activeFindingsCount = activeReview
    ? activeReview.findings.filter((f) => !f.is_suppressed).length
    : 0;

  const userInitial = user?.username?.slice(0, 1).toUpperCase() || "G";

  return (
    <div className="relative min-h-screen bg-[#0E1116] text-ink">
      <div className="relative flex min-h-screen flex-col">
        {/* Solid sticky top header bar — single h-14 row, never wraps */}
        <header className="sticky top-0 z-30 flex h-14 flex-nowrap items-center justify-between gap-1 overflow-visible border-b border-white/10 bg-[#0E1116] px-1.5 sm:gap-2 sm:px-4">
          <div className="flex min-w-0 flex-nowrap items-center gap-1 sm:gap-3">
            <button
              type="button"
              onClick={() => {
                navigateHome("review");
                setActiveReview(null);
                setActiveReviewKey(null);
                setJumpTarget(null);
                setSubmitError(null);
              }}
              aria-label="PullLint home"
              title="PullLint home"
              className="flex h-10 w-10 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg text-left sm:h-auto sm:w-auto sm:justify-start"
            >
              <BrandMark />
              <div className="hidden items-baseline gap-2 sm:flex">
                <span className="font-display text-base font-bold tracking-tight text-ink">
                  PullLint
                </span>
                <span className="hidden text-[11px] font-medium uppercase tracking-wider text-ink-faint xl:inline">
                  Workbench
                </span>
              </div>
            </button>

            {/* Compact top-level mode switcher: Review | Sniper */}
            <nav
              aria-label="PullLint modules"
              className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-white/10 bg-[#141921] p-0.5"
            >
              <button
                type="button"
                onClick={() => navigateHome("review")}
                aria-current={isReviewView ? "page" : undefined}
                aria-label="Review"
                title="Review"
                className={`inline-flex h-10 w-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-xs font-medium transition-colors sm:h-auto sm:w-auto sm:px-2.5 sm:py-1 ${
                  isReviewView
                    ? "bg-[#181E27] text-ink ring-1 ring-white/15"
                    : "text-ink-muted hover:text-ink"
                }`}
              >
                <Code2
                  className={`h-3.5 w-3.5 shrink-0 ${
                    isReviewView ? "text-[#3DDC97]" : "text-ink-faint"
                  }`}
                />
                <span className="hidden sm:inline">Review</span>
              </button>
              <button
                type="button"
                onClick={() => navigateHome("sniper")}
                aria-current={isSniperView ? "page" : undefined}
                aria-label="Sniper"
                title="Sniper"
                className={`inline-flex h-10 w-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-xs font-medium transition-colors sm:h-auto sm:w-auto sm:px-2.5 sm:py-1 ${
                  isSniperView
                    ? "bg-[#181E27] text-ink ring-1 ring-white/15"
                    : "text-ink-muted hover:text-ink"
                }`}
              >
                <Crosshair
                  className={`h-3.5 w-3.5 shrink-0 ${
                    isSniperView ? "text-[#3DDC97]" : "text-ink-faint"
                  }`}
                />
                <span className="hidden sm:inline">Sniper</span>
              </button>
            </nav>

            {isReviewView && (
              <button
                type="button"
                onClick={toggleHistory}
                aria-label={`Toggle History (${totalHistoryCount})`}
                aria-expanded={isDesktop ? historyOpen : mobileSidebarOpen}
                aria-controls="pulllint-history-sidebar"
                title="Toggle History sidebar (Ctrl/Cmd + B)"
                className={`relative inline-flex h-10 w-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border text-xs font-medium transition-colors sm:h-8 sm:w-auto sm:px-2.5 ${
                  (isDesktop ? historyOpen : mobileSidebarOpen)
                    ? "border-[#3DDC97]/40 bg-[#3DDC97]/12 text-[#3DDC97] hover:bg-[#3DDC97]/20"
                    : "border-white/10 bg-[#141921] text-ink-muted hover:border-white/20 hover:text-ink"
                }`}
              >
                {(isDesktop ? historyOpen : mobileSidebarOpen) ? (
                  <PanelLeftClose className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <PanelLeftOpen className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="hidden sm:inline">History</span>
                <span className="tabular-nums absolute right-0.5 top-0.5 min-w-[14px] rounded bg-[#181E27] px-1 py-px text-center font-mono text-[9px] leading-none text-ink-muted sm:static sm:min-w-0 sm:px-1.5 sm:py-0.5 sm:text-[10px]">
                  {totalHistoryCount}
                </span>
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            {isReviewView && (
              <div ref={toolsMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setShowToolsMenu((prev) => !prev)}
                  title="Tools & Settings"
                  aria-label="Tools & Settings"
                  aria-expanded={showToolsMenu}
                  aria-haspopup="menu"
                  className={`relative inline-flex h-10 w-10 items-center justify-center rounded-lg border transition-colors sm:h-8 sm:w-8 ${
                    authRequiredAlert
                      ? "border-rose-500/45 bg-rose-500/15 text-rose-200 hover:bg-rose-500/20"
                      : showToolsMenu
                      ? "border-emerald-400/45 bg-emerald-500/12 text-emerald-300"
                      : "border-line bg-canvas text-ink-muted hover:border-line-strong hover:text-ink"
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  {(authRequiredAlert || hasApiKey) && (
                    <span
                      aria-hidden="true"
                      className={`absolute right-1 top-1 h-1.5 w-1.5 rounded-full ${
                        authRequiredAlert ? "bg-rose-400" : "bg-emerald-400"
                      }`}
                    />
                  )}
                </button>

                {showToolsMenu && (
                  <div
                    role="menu"
                    aria-label="Tools & Settings"
                    className="animate-modal-enter absolute right-0 top-full z-40 mt-2 w-64 rounded-xl border border-white/10 bg-[#0b1015]/[0.94] p-1.5 shadow-2xl backdrop-blur-xl"
                  >
                    <div className="px-2.5 pb-1.5 pt-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                      Tools & Settings
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowToolsMenu(false);
                        setShowAuditDrawer(true);
                      }}
                      className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-white/[0.06]"
                    >
                      <ScrollText className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-ink">Audit Log</div>
                        <div className="text-[11px] text-ink-faint">
                          Inspect review & webhook events
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowToolsMenu(false);
                        setApiKeyDraft(getStoredApiKey());
                        setShowKeyModal(true);
                      }}
                      className="mt-0.5 flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-white/[0.06]"
                    >
                      <KeyRound
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          authRequiredAlert
                            ? "text-rose-400"
                            : hasApiKey
                            ? "text-emerald-400"
                            : "text-ink-muted"
                        }`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-ink">API Key</span>
                          <span
                            className={`rounded border px-1.5 py-px font-mono text-[9px] uppercase tracking-wider ${
                              authRequiredAlert
                                ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                                : hasApiKey
                                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                                : "border-white/10 bg-white/[0.04] text-ink-faint"
                            }`}
                          >
                            {authRequiredAlert ? "Required" : hasApiKey ? "Set" : "Optional"}
                          </span>
                        </div>
                        <div className="text-[11px] text-ink-faint">
                          Configure X-PullLint-Key header
                        </div>
                      </div>
                    </button>
                  </div>
                )}
              </div>
            )}

            <div
              className="hidden shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-white/10 bg-[#141921] px-2.5 py-1 text-[11px] font-medium xl:inline-flex"
              title="FastAPI backend status"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  apiStatus === "online"
                    ? "bg-[#3DDC97]"
                    : apiStatus === "offline"
                    ? "bg-[#FF6B6B]"
                    : "bg-[#F2B84B]"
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

            {/* GitHub Sign-In / Authenticated User Pill */}
            {authLoading ? (
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#141921] text-ink-faint sm:h-8 sm:w-8">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              </span>
            ) : isAuthenticated && user ? (
              <div className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-white/10 bg-[#141921] p-0 sm:gap-1.5 sm:py-1 sm:pl-1.5 sm:pr-1.5">
                {user.avatar_url && !avatarFailed ? (
                  <img
                    src={user.avatar_url}
                    alt={`${user.username} avatar`}
                    onError={() => setAvatarFailed(true)}
                    className="hidden h-5 w-5 rounded-full border border-white/15 object-cover sm:block"
                  />
                ) : (
                  <span className="hidden h-5 w-5 items-center justify-center rounded-full bg-[#3DDC97]/20 text-[10px] font-semibold text-[#3DDC97] sm:flex">
                    {userInitial}
                  </span>
                )}
                <span className="hidden max-w-[112px] truncate text-xs font-medium text-ink sm:inline">
                  {user.username}
                </span>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  aria-label="Sign out"
                  title="Sign out"
                  className="inline-flex h-10 w-10 items-center justify-center gap-1 whitespace-nowrap rounded text-[11px] font-medium text-ink-muted transition-colors hover:bg-[#181E27] hover:text-[#FF6B6B] sm:h-auto sm:w-auto sm:px-1.5 sm:py-0.5"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">Sign out</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={loginWithGitHub}
                aria-label="Sign in with GitHub"
                title="Sign in with GitHub"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#3DDC97]/40 bg-[#3DDC97]/12 text-xs font-medium text-[#3DDC97] transition-colors hover:bg-[#3DDC97]/20 sm:h-8 sm:w-auto sm:px-2.5"
              >
                <Github className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden sm:inline">Sign in with GitHub</span>
              </button>
            )}

            {isReviewView && activeReview && (
              <button
                type="button"
                onClick={openNewReview}
                aria-label="New Review"
                title="New Review"
                className="hover-lift inline-flex h-10 w-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#3DDC97] text-xs font-semibold text-[#0A1410] hover:bg-[#52E3A4] sm:h-8 sm:w-auto sm:px-3"
              >
                <Plus className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">New Review</span>
              </button>
            )}
          </div>
        </header>

        <div className="flex min-h-0 flex-1">
          {/* Desktop Full-Height Collapsible Sidebar (Review mode only) */}
          {isReviewView && (
            <div
              id="pulllint-history-sidebar"
              aria-hidden={!historyOpen}
              className={`sticky top-14 hidden h-[calc(100vh-3.5rem)] shrink-0 self-start overflow-hidden transition-[width,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none lg:block ${
                historyOpen
                  ? "w-[290px] opacity-100"
                  : "pointer-events-none invisible w-0 opacity-0"
              }`}
            >
              <div className="h-full w-[290px]">
                <Sidebar
                  reviews={allHistoryItems}
                  activeReviewKey={activeReviewKey}
                  loading={historyLoading}
                  isAuthenticated={isAuthenticated}
                  guestClaimCount={guestRecords.length}
                  claiming={claiming}
                  claimNotice={claimNotice}
                  search={search}
                  minRisk={minRisk}
                  deletingKey={deletingKey}
                  onSearchChange={setSearch}
                  onMinRiskChange={setMinRisk}
                  onSelectReview={(item) => void handleSelectHistoryItem(item)}
                  onDeleteReview={(item) => void handleDeleteReview(item)}
                  onClaimGuestReviews={() => void handleClaimGuestReviews()}
                  onNewReview={openNewReview}
                />
              </div>
            </div>
          )}

          {/* Mobile Sidebar Drawer (Review mode only) */}
          {isReviewView && mobileSidebarOpen && (
            <div className="fixed inset-0 top-14 z-40 flex lg:hidden">
              <div
                className="fixed inset-0 top-14 bg-black/70"
                onClick={() => setMobileSidebarOpen(false)}
              />
              <div className="relative z-10 h-[calc(100vh-3.5rem)] w-80 max-w-[88vw] shadow-2xl">
                <Sidebar
                  reviews={allHistoryItems}
                  activeReviewKey={activeReviewKey}
                  loading={historyLoading}
                  isAuthenticated={isAuthenticated}
                  guestClaimCount={guestRecords.length}
                  claiming={claiming}
                  claimNotice={claimNotice}
                  search={search}
                  minRisk={minRisk}
                  deletingKey={deletingKey}
                  onSearchChange={setSearch}
                  onMinRiskChange={setMinRisk}
                  onSelectReview={(item) => {
                    setMobileSidebarOpen(false);
                    void handleSelectHistoryItem(item);
                  }}
                  onDeleteReview={(item) => void handleDeleteReview(item)}
                  onClaimGuestReviews={() => void handleClaimGuestReviews()}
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

            {isLegalPage ? (
              <LegalPage
                page={currentPath === "/privacy" ? "privacy" : "terms"}
                onBack={() => navigateHome("review")}
                onNavigate={navigatePath}
              />
            ) : isNotFound ? (
              <div className="flex min-h-[calc(100vh-3.5rem)] items-center justify-center px-4 py-16">
                <div className="w-full max-w-md rounded-xl border border-white/10 bg-[#141921] p-6 text-center shadow-panel">
                  <span className="inline-flex items-center rounded-full border border-[#F2B84B]/35 bg-[#F2B84B]/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-[#F2B84B]">
                    404
                  </span>
                  <h1 className="mt-3 font-display text-2xl font-bold tracking-tight text-ink">
                    Page not found
                  </h1>
                  <p className="mt-2 text-xs leading-relaxed text-ink-muted">
                    No route matches{" "}
                    <code className="rounded bg-[#0E1116] px-1.5 py-0.5 font-mono text-[11px] text-ink">
                      {currentPath}
                    </code>
                    . Head back to the Review workbench
                    {isAuthenticated ? " or IssueSniper." : "."}
                  </p>
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => navigateHome("review")}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#3DDC97] px-4 py-2 text-xs font-semibold text-[#0A1410] transition-colors hover:bg-[#52E3A4]"
                    >
                      <Code2 className="h-3.5 w-3.5" />
                      <span>Back to Review</span>
                    </button>
                    {isAuthenticated && (
                      <button
                        type="button"
                        onClick={() => navigateHome("sniper")}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#181E27] px-4 py-2 text-xs font-medium text-ink transition-colors hover:border-[#3DDC97]/45"
                      >
                        <Crosshair className="h-3.5 w-3.5 text-[#3DDC97]" />
                        <span>Open Sniper</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : workspaceMode === "sniper" ? (
              <SniperView
                isAuthenticated={isAuthenticated}
                authLoading={authLoading}
                onLoginWithGitHub={loginWithGitHub}
                onCheckDiff={() => setWorkspaceMode("review")}
              />
            ) : detailLoading ? (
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
                  <div
                    role="tablist"
                    aria-label="Review workspace tabs"
                    className="flex items-center gap-1"
                  >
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
              <div className="relative min-h-[calc(100vh-3.5rem)] w-full overflow-x-clip">
                <HeroDotGrid />
                <div className="relative z-10 mx-auto max-w-6xl px-4 py-10 sm:px-8 sm:py-12">
                  {/* Focal hero: Headline + URL/Diff input directly underneath; Sample preview on right */}
                  <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
                    <div className="animate-fade-up space-y-5">
                      <div className="space-y-3">
                        <div className="group inline-flex max-w-full items-center gap-2 rounded-full border border-[#3DDC97]/30 bg-[#3DDC97]/10 px-3 py-1 text-xs font-medium text-[#3DDC97]">
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                          <GlitchText text="Catches secrets, risky deps & policy breaks" />
                        </div>

                        <h1 className="font-display text-3xl font-bold leading-[1.08] tracking-tight text-ink sm:text-4xl lg:text-[42px]">
                          <CipherReveal text="Catch PR risk before code lands on main." />
                        </h1>

                        <p className="max-w-xl text-sm leading-relaxed text-ink-muted sm:text-[15px]">
                          Paste a public GitHub PR or raw{" "}
                          <code className="rounded bg-[#181E27] px-1.5 py-0.5 font-mono text-xs text-ink">
                            git diff
                          </code>{" "}
                          to flag leaked credentials, unsafe code paths, and{" "}
                          <code className="rounded bg-[#181E27] px-1.5 py-0.5 font-mono text-xs text-ink">
                            .pulllint.yml
                          </code>{" "}
                          policy issues.
                        </p>
                      </div>

                      <InputPanel
                        showSampleButton={false}
                        submitting={submitting}
                        error={submitError}
                        jobProgress={jobProgress}
                        onClearError={() => setSubmitError(null)}
                        onSubmitGithub={handleSubmitGithub}
                        onSubmitDiff={handleSubmitDiff}
                      />
                    </div>

                    <div className="animate-fade-up-delay-1 lg:pt-8">
                      <SampleDiffPreview
                        disabled={submitting}
                        onTrySample={() => {
                          void handleSubmitDiff(SAMPLE_DIFF_TITLE, SAMPLE_DIFF_TEXT, null, true);
                        }}
                      />
                    </div>
                  </div>

                  {/* Guest-only Pipeline & Outcome summary (decluttered when signed in) */}
                  {!isAuthenticated && (
                    <div className="animate-fade-up-delay-2 mt-10 space-y-6 border-t border-white/10 pt-8">
                      <PipelineStrip />

                      <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
                        {ENGINE_SPECS.map((spec) => (
                          <div key={spec.label} className="border-t border-white/10 pt-4">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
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
                            <div className="mt-1 text-xs leading-relaxed text-ink-muted">
                              {spec.detail}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </main>
        </div>

        {/* Quiet single-line footer */}
        <footer className="border-t border-white/10 bg-[#0E1116] px-4 py-3 text-xs text-ink-faint sm:px-6">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2">
            <span>PullLint · PR Risk &amp; IssueSniper</span>
            <nav aria-label="Legal and repository links" className="flex items-center gap-4">
              <a
                href="/privacy"
                onClick={(e) => {
                  e.preventDefault();
                  navigatePath("/privacy");
                }}
                className={`transition-colors hover:text-[#3DDC97] ${
                  currentPath === "/privacy" ? "text-ink" : ""
                }`}
              >
                Privacy
              </a>
              <a
                href="/terms"
                onClick={(e) => {
                  e.preventDefault();
                  navigatePath("/terms");
                }}
                className={`transition-colors hover:text-[#3DDC97] ${
                  currentPath === "/terms" ? "text-ink" : ""
                }`}
              >
                Terms
              </a>
              <a
                href={GITHUB_REPO_URL}
                target="_blank"
                rel="noreferrer"
                className="transition-colors hover:text-[#3DDC97]"
              >
                GitHub
              </a>
            </nav>
          </div>
        </footer>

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
                    if (isAuthenticated) {
                      void fetchDbReviews(search);
                    }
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
