import type {
  DeleteReviewResponse,
  HealthResponse,
  ReviewDetail,
  ReviewSummary,
} from "../types/review";

const rawBaseUrl = import.meta.env.VITE_API_BASE_URL ?? "";
const API_BASE_URL = rawBaseUrl.replace(/\/+$/, "");

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${API_BASE_URL}${path}`;
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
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
    throw new ApiError(detail, response.status);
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

export function createDiffReview(title: string | null, diffText: string): Promise<ReviewDetail> {
  return request<ReviewDetail>("/api/v1/reviews/diff", {
    method: "POST",
    body: JSON.stringify({ title: title?.trim() || null, diff_text: diffText }),
  });
}

export function deleteReview(id: number): Promise<DeleteReviewResponse> {
  return request<DeleteReviewResponse>(`/api/v1/reviews/${id}`, {
    method: "DELETE",
  });
}
