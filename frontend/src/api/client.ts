import type {
  AuditLogEntry,
  AuthUser,
  BriefingResponse,
  DeleteReviewResponse,
  ExportFormat,
  GuestReviewPayload,
  HealthResponse,
  PullLintReviewRecord,
  ReviewDetail,
  ReviewJob,
  ReviewJobEvent,
  ReviewSummary,
  SniperIssuesResponse,
  SuppressFindingResponse,
  TrackedIssue,
  TrackedIssueStatus,
  Watchlist,
} from "../types/review";

const rawBaseUrl = import.meta.env.VITE_API_BASE_URL ?? "";
export const API_BASE_URL = rawBaseUrl.replace(/\/+$/, "");
const API_KEY_STORAGE_KEY = "pulllint_api_key";

export function getStoredApiKey(): string {
  try {
    return window.localStorage.getItem(API_KEY_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setStoredApiKey(value: string): void {
  try {
    const trimmed = value.trim();
    if (trimmed) {
      window.localStorage.setItem(API_KEY_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(API_KEY_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota/privacy failures.
  }
}

function authHeaders(): Record<string, string> {
  const key = getStoredApiKey().trim();
  return key ? { "X-PullLint-Key": key } : {};
}

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function parseErrorDetail(response: Response): Promise<string> {
  let detail = `Request failed with status ${response.status}.`;
  try {
    const payload = (await response.json()) as { detail?: unknown };
    if (typeof payload.detail === "string" && payload.detail.trim()) {
      detail = payload.detail;
    } else if (Array.isArray(payload.detail) && payload.detail.length > 0) {
      const first = payload.detail[0] as { msg?: string };
      if (first?.msg) {
        detail = first.msg;
      }
    }
  } catch {
    // Keep fallback status message when body is non-JSON.
  }
  return detail;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${API_BASE_URL}${path}`;
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "include",
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(),
        ...init?.headers,
      },
    });
  } catch {
    throw new ApiError(
      "Could not reach the PullLint API. Make sure the FastAPI backend is running on port 8000.",
      0
    );
  }

  if (!response.ok) {
    throw new ApiError(await parseErrorDetail(response), response.status);
  }

  return (await response.json()) as T;
}

export function getHealth(): Promise<HealthResponse> {
  return request<HealthResponse>("/health");
}

export interface ListReviewsParams {
  search?: string;
  minRisk?: number;
}

export function listReviews(params: ListReviewsParams = {}): Promise<ReviewSummary[]> {
  const query = new URLSearchParams();
  if (params.search && params.search.trim()) {
    query.set("search", params.search.trim());
  }
  if (typeof params.minRisk === "number" && params.minRisk > 0) {
    query.set("min_risk", String(params.minRisk));
  }
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return request<ReviewSummary[]>(`/api/v1/reviews${suffix}`);
}

export function getReview(id: number): Promise<ReviewDetail> {
  return request<ReviewDetail>(`/api/v1/reviews/${id}`);
}

export function createGithubReview(prUrl: string): Promise<ReviewDetail> {
  return request<ReviewDetail>("/api/v1/reviews/github", {
    method: "POST",
    body: JSON.stringify({ pr_url: prUrl }),
  });
}

export function createDiffReview(
  title: string | null,
  diffText: string,
  policyYaml?: string | null
): Promise<ReviewDetail> {
  return request<ReviewDetail>("/api/v1/reviews/diff", {
    method: "POST",
    body: JSON.stringify({
      title: title?.trim() || null,
      diff_text: diffText,
      policy_yaml: policyYaml?.trim() || null,
    }),
  });
}

export function deleteReview(id: number): Promise<DeleteReviewResponse> {
  return request<DeleteReviewResponse>(`/api/v1/reviews/${id}`, {
    method: "DELETE",
  });
}

export function suppressFinding(
  findingId: number,
  isSuppressed: boolean,
  suppressionReason?: string | null
): Promise<SuppressFindingResponse> {
  return request<SuppressFindingResponse>(`/api/v1/findings/${findingId}/suppress`, {
    method: "PATCH",
    body: JSON.stringify({
      is_suppressed: isSuppressed,
      suppression_reason: suppressionReason?.trim() || null,
    }),
  });
}

export function getExportUrl(reviewId: number, format: ExportFormat): string {
  return `${API_BASE_URL}/api/v1/reviews/${reviewId}/export?format=${format}`;
}

export async function downloadExport(reviewId: number, format: ExportFormat): Promise<void> {
  const url = getExportUrl(reviewId, format);
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "include",
      headers: { ...authHeaders() },
    });
  } catch {
    throw new ApiError("Could not reach the PullLint API to export this report.", 0);
  }
  if (!response.ok) {
    throw new ApiError(await parseErrorDetail(response), response.status);
  }

  const blob = await response.blob();
  const ext = format === "sarif" ? "sarif.json" : format === "markdown" ? "md" : "json";
  const filename = `pulllint-review-${reviewId}.${ext}`;
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export interface CreateJobPayload {
  source_type: "github" | "diff";
  pr_url?: string | null;
  title?: string | null;
  diff_text?: string | null;
  policy_yaml?: string | null;
}

export function createReviewJob(payload: CreateJobPayload): Promise<ReviewJob> {
  return request<ReviewJob>("/api/v1/reviews/jobs", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getReviewJob(jobId: string): Promise<ReviewJob> {
  return request<ReviewJob>(`/api/v1/reviews/jobs/${jobId}`);
}

/**
 * Fetch-based SSE client so optional X-PullLint-Key headers are supported cleanly.
 */
export async function streamReviewJob(
  jobId: string,
  onEvent: (event: ReviewJobEvent) => void,
  signal?: AbortSignal
): Promise<ReviewJobEvent> {
  const url = `${API_BASE_URL}/api/v1/reviews/jobs/${jobId}/stream`;
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "include",
      headers: {
        Accept: "text/event-stream",
        ...authHeaders(),
      },
      signal,
    });
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }
    throw new ApiError("Lost connection to the review job progress stream.", 0);
  }

  if (!response.ok || !response.body) {
    throw new ApiError(await parseErrorDetail(response), response.status);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let lastEvent: ReviewJobEvent = { id: jobId, status: "running", progress: 0, stage: "queued" };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";

      for (const frame of frames) {
        const lines = frame.split(/\r?\n/);
        let eventType = "message";
        const dataParts: string[] = [];
        for (const line of lines) {
          if (line.startsWith("event:")) {
            eventType = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataParts.push(line.slice(5).trim());
          }
        }
        if (dataParts.length === 0) continue;
        try {
          const parsed = JSON.parse(dataParts.join("\n")) as Partial<ReviewJobEvent>;
          const merged: ReviewJobEvent = {
            id: parsed.id ?? jobId,
            status: (parsed.status ?? (eventType === "completed" ? "completed" : eventType === "failed" ? "failed" : "running")) as ReviewJobEvent["status"],
            progress: parsed.progress,
            stage: parsed.stage,
            review_id: parsed.review_id ?? null,
            error_message: parsed.error_message ?? null,
            updated_at: parsed.updated_at ?? null,
          };
          lastEvent = merged;
          onEvent(merged);
          if (merged.status === "completed" || merged.status === "failed" || merged.status === "timeout") {
            return merged;
          }
        } catch {
          // Ignore malformed SSE frames.
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  return lastEvent;
}

export function listAuditLogs(limit = 50): Promise<AuditLogEntry[]> {
  return request<AuditLogEntry[]>(`/api/v1/audit?limit=${limit}`);
}

// ---------------------------------------------------------------------------
// Auth & Session (/api/auth)
// ---------------------------------------------------------------------------

export function getGitHubLoginUrl(): string {
  return `${API_BASE_URL}/api/auth/github`;
}

export function getMe(): Promise<AuthUser> {
  return request<AuthUser>("/api/auth/me");
}

export function logoutSession(): Promise<{ logged_out: boolean }> {
  return request<{ logged_out: boolean }>("/api/auth/logout", {
    method: "POST",
  });
}

// ---------------------------------------------------------------------------
// User-Scoped Review History (/api/reviews)
// ---------------------------------------------------------------------------

export interface ListUserReviewsParams {
  q?: string;
  limit?: number;
  offset?: number;
}

export function listUserReviews(
  params: ListUserReviewsParams = {}
): Promise<PullLintReviewRecord[]> {
  const query = new URLSearchParams();
  if (params.q && params.q.trim()) {
    query.set("q", params.q.trim());
  }
  if (typeof params.limit === "number") {
    query.set("limit", String(params.limit));
  }
  if (typeof params.offset === "number" && params.offset > 0) {
    query.set("offset", String(params.offset));
  }
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return request<PullLintReviewRecord[]>(`/api/reviews${suffix}`);
}

export function getUserReview(id: number): Promise<PullLintReviewRecord> {
  return request<PullLintReviewRecord>(`/api/reviews/${id}`);
}

export function saveUserReview(payload: GuestReviewPayload): Promise<PullLintReviewRecord> {
  return request<PullLintReviewRecord>("/api/reviews", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function deleteUserReview(id: number): Promise<DeleteReviewResponse> {
  return request<DeleteReviewResponse>(`/api/reviews/${id}`, {
    method: "DELETE",
  });
}

export function claimGuestReviews(
  payloads: GuestReviewPayload[]
): Promise<PullLintReviewRecord[]> {
  return request<PullLintReviewRecord[]>("/api/reviews/claim", {
    method: "POST",
    body: JSON.stringify(payloads),
  });
}

// ---------------------------------------------------------------------------
// IssueSniper Watchlists & Issues (/api/watchlists, /api/sniper)
// ---------------------------------------------------------------------------

export function listWatchlists(): Promise<Watchlist[]> {
  return request<Watchlist[]>("/api/watchlists");
}

export function createWatchlist(
  repoFullName: string,
  labels: string[] = []
): Promise<Watchlist> {
  return request<Watchlist>("/api/watchlists", {
    method: "POST",
    body: JSON.stringify({
      repo_full_name: repoFullName,
      labels,
    }),
  });
}

export function deleteWatchlist(id: number): Promise<DeleteReviewResponse> {
  return request<DeleteReviewResponse>(`/api/watchlists/${id}`, {
    method: "DELETE",
  });
}

export function fetchSniperIssues(watchlistId?: number | null): Promise<SniperIssuesResponse> {
  const suffix =
    typeof watchlistId === "number" ? `?watchlist_id=${encodeURIComponent(String(watchlistId))}` : "";
  return request<SniperIssuesResponse>(`/api/sniper/issues${suffix}`);
}

export interface TrackIssuePayload {
  watchlist_id?: number | null;
  issue_url: string;
  title: string;
  gsoc_score?: number | null;
  gsoc_breakdown?: Record<string, unknown> | null;
  status?: TrackedIssueStatus;
}

export function trackSniperIssue(payload: TrackIssuePayload): Promise<TrackedIssue> {
  return request<TrackedIssue>("/api/sniper/issues/track", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateTrackedIssueStatus(
  issueId: number,
  status: TrackedIssueStatus
): Promise<TrackedIssue> {
  return request<TrackedIssue>(`/api/sniper/issues/${issueId}`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
}

export function generateIssueBriefing(
  issueId: number,
  refresh = false
): Promise<BriefingResponse> {
  const suffix = refresh ? "?refresh=true" : "";
  return request<BriefingResponse>(`/api/sniper/issues/${issueId}/briefing${suffix}`, {
    method: "POST",
  });
}
