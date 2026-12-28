import type {
  GuestReviewPayload,
  GuestReviewRecord,
  HistoryItem,
  PullLintReviewRecord,
  ReviewDetail,
  RiskRating,
  SourceType,
} from "../types/review";

const GUEST_REVIEWS_STORAGE_KEY = "pulllint:guest-reviews:v1";
const MAX_GUEST_REVIEWS = 25;
const MAX_SINGLE_REVIEW_BYTES = 450 * 1024; // stay safely under backend 512 KB cap

function fallbackHash(input: string): string {
  // Deterministic 64-bit style hex fallback when crypto.subtle is unavailable (e.g. non-HTTPS LAN)
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0).toString(16).padStart(8, "0")}`;
}

export async function computeReviewHash(review: ReviewDetail): Promise<string> {
  if (review.source_type === "github" && review.pr_url?.trim()) {
    return review.pr_url.trim();
  }
  const sourceText = review.raw_diff || `${review.title}:${review.created_at}`;
  try {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const encoded = new TextEncoder().encode(sourceText);
      const digest = await crypto.subtle.digest("SHA-256", encoded);
      const hex = Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      return `sha256:${hex}`;
    }
  } catch {
    // Fall through to deterministic non-crypto hash.
  }
  return `fnv:${fallbackHash(sourceText)}`;
}

export function buildReviewSummaryText(review: ReviewDetail): string {
  const parts = [
    `Risk ${review.risk_score} (${review.risk_rating})`,
    `${review.critical_count}C ${review.warning_count}W ${review.info_count}I`,
    `${review.total_files} file${review.total_files === 1 ? "" : "s"}`,
  ];
  return parts.join(" · ");
}

function trimReviewOutputForStorage(
  review: ReviewDetail
): Partial<ReviewDetail> & Record<string, unknown> {
  const serialized = JSON.stringify(review);
  if (new Blob([serialized]).size <= MAX_SINGLE_REVIEW_BYTES) {
    return review as unknown as Partial<ReviewDetail> & Record<string, unknown>;
  }
  // Drop raw_diff if the serialized detail is large so hunks/findings still fit under 512 KB.
  const withoutRawDiff = { ...review, raw_diff: "" };
  if (new Blob([JSON.stringify(withoutRawDiff)]).size <= MAX_SINGLE_REVIEW_BYTES) {
    return withoutRawDiff as unknown as Partial<ReviewDetail> & Record<string, unknown>;
  }
  // Final compact fallback keeping summary metrics intact.
  return {
    id: review.id,
    source_type: review.source_type,
    title: review.title,
    pr_url: review.pr_url,
    repo_owner: review.repo_owner,
    repo_name: review.repo_name,
    pr_number: review.pr_number,
    pr_author: review.pr_author,
    pr_state: review.pr_state,
    pr_base_branch: review.pr_base_branch,
    pr_head_branch: review.pr_head_branch,
    pr_body: review.pr_body,
    risk_score: review.risk_score,
    risk_rating: review.risk_rating,
    total_files: review.total_files,
    total_additions: review.total_additions,
    total_deletions: review.total_deletions,
    critical_count: review.critical_count,
    warning_count: review.warning_count,
    info_count: review.info_count,
    policy_passed: review.policy_passed,
    fail_on_risk_score: review.fail_on_risk_score,
    policy_yaml: review.policy_yaml,
    created_at: review.created_at,
    raw_diff: "",
    files: [],
    findings: review.findings.slice(0, 150),
  };
}

export async function toGuestReviewRecord(review: ReviewDetail): Promise<GuestReviewRecord> {
  return {
    pr_url_or_diff_hash: await computeReviewHash(review),
    title: review.title,
    summary: buildReviewSummaryText(review),
    review_output: trimReviewOutputForStorage(review),
    created_at: review.created_at || new Date().toISOString(),
  };
}

export function toClaimPayload(record: GuestReviewRecord): GuestReviewPayload {
  return {
    pr_url_or_diff_hash: record.pr_url_or_diff_hash,
    title: record.title,
    summary: record.summary ?? null,
    review_output: record.review_output ?? {},
  };
}

export function readGuestReviews(): GuestReviewRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(GUEST_REVIEWS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is GuestReviewRecord =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as GuestReviewRecord).pr_url_or_diff_hash === "string" &&
        typeof (item as GuestReviewRecord).title === "string"
    );
  } catch {
    return [];
  }
}

export function writeGuestReviews(records: GuestReviewRecord[]): void {
  if (typeof window === "undefined") return;
  try {
    const capped = records.slice(0, MAX_GUEST_REVIEWS);
    window.localStorage.setItem(GUEST_REVIEWS_STORAGE_KEY, JSON.stringify(capped));
  } catch {
    // Retry with fewer entries if localStorage quota is tight.
    try {
      window.localStorage.setItem(GUEST_REVIEWS_STORAGE_KEY, JSON.stringify(records.slice(0, 5)));
    } catch {
      // Ignore storage failures silently.
    }
  }
}

export function upsertGuestReview(record: GuestReviewRecord): GuestReviewRecord[] {
  const existing = readGuestReviews().filter(
    (item) => item.pr_url_or_diff_hash !== record.pr_url_or_diff_hash
  );
  const next = [record, ...existing].slice(0, MAX_GUEST_REVIEWS);
  writeGuestReviews(next);
  return next;
}

export function removeGuestReview(hash: string): GuestReviewRecord[] {
  const next = readGuestReviews().filter((item) => item.pr_url_or_diff_hash !== hash);
  writeGuestReviews(next);
  return next;
}

export function clearGuestReviews(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(GUEST_REVIEWS_STORAGE_KEY);
  } catch {
    // Ignore storage failures.
  }
}

function asRiskRating(value: unknown): RiskRating {
  if (value === "High" || value === "Medium" || value === "Low") return value;
  return "Low";
}

function asSourceType(value: unknown, hash: string): SourceType {
  if (value === "github" || value === "diff") return value;
  return hash.startsWith("https://github.com/") ? "github" : "diff";
}

function formatRepoLabel(
  sourceType: SourceType,
  output: Partial<ReviewDetail>,
  hash: string
): string {
  if (sourceType === "github" && output.repo_owner && output.repo_name && output.pr_number) {
    return `${output.repo_owner}/${output.repo_name}#${output.pr_number}`;
  }
  if (sourceType === "github" && hash.startsWith("https://github.com/")) {
    return hash.replace(/^https:\/\/github\.com\//, "");
  }
  return "raw diff";
}

export function guestRecordToHistoryItem(record: GuestReviewRecord): HistoryItem {
  const out = record.review_output ?? {};
  const sourceType = asSourceType(out.source_type, record.pr_url_or_diff_hash);
  return {
    key: `guest:${record.pr_url_or_diff_hash}`,
    dbId: null,
    hash: record.pr_url_or_diff_hash,
    sourceType,
    title: record.title,
    repoLabel: formatRepoLabel(sourceType, out, record.pr_url_or_diff_hash),
    riskScore: typeof out.risk_score === "number" ? out.risk_score : 0,
    riskRating: asRiskRating(out.risk_rating),
    totalAdditions: typeof out.total_additions === "number" ? out.total_additions : 0,
    totalDeletions: typeof out.total_deletions === "number" ? out.total_deletions : 0,
    criticalCount: typeof out.critical_count === "number" ? out.critical_count : 0,
    warningCount: typeof out.warning_count === "number" ? out.warning_count : 0,
    infoCount: typeof out.info_count === "number" ? out.info_count : 0,
    createdAt: typeof out.created_at === "string" ? out.created_at : record.created_at,
    isGuest: true,
    summaryText: record.summary,
  };
}

export function dbRecordToHistoryItem(record: PullLintReviewRecord): HistoryItem {
  const out = record.review_output ?? {};
  const sourceType = asSourceType(out.source_type, record.pr_url_or_diff_hash);
  return {
    key: `db:${record.id}`,
    dbId: record.id,
    hash: record.pr_url_or_diff_hash,
    sourceType,
    title: record.title,
    repoLabel: formatRepoLabel(sourceType, out, record.pr_url_or_diff_hash),
    riskScore: typeof out.risk_score === "number" ? out.risk_score : 0,
    riskRating: asRiskRating(out.risk_rating),
    totalAdditions: typeof out.total_additions === "number" ? out.total_additions : 0,
    totalDeletions: typeof out.total_deletions === "number" ? out.total_deletions : 0,
    criticalCount: typeof out.critical_count === "number" ? out.critical_count : 0,
    warningCount: typeof out.warning_count === "number" ? out.warning_count : 0,
    infoCount: typeof out.info_count === "number" ? out.info_count : 0,
    createdAt: record.created_at,
    isGuest: false,
    summaryText: record.summary,
  };
}

export function normalizeStoredReviewDetail(
  output: Partial<ReviewDetail> & Record<string, unknown>,
  fallback: { id: number; title: string; created_at: string; hash: string }
): ReviewDetail {
  const sourceType = asSourceType(output.source_type, fallback.hash);
  return {
    id: typeof output.id === "number" ? output.id : fallback.id,
    source_type: sourceType,
    title: typeof output.title === "string" && output.title ? output.title : fallback.title,
    pr_url: typeof output.pr_url === "string" ? output.pr_url : null,
    repo_owner: typeof output.repo_owner === "string" ? output.repo_owner : null,
    repo_name: typeof output.repo_name === "string" ? output.repo_name : null,
    pr_number: typeof output.pr_number === "number" ? output.pr_number : null,
    pr_author: typeof output.pr_author === "string" ? output.pr_author : null,
    pr_state: typeof output.pr_state === "string" ? output.pr_state : null,
    pr_base_branch: typeof output.pr_base_branch === "string" ? output.pr_base_branch : null,
    pr_head_branch: typeof output.pr_head_branch === "string" ? output.pr_head_branch : null,
    pr_body: typeof output.pr_body === "string" ? output.pr_body : null,
    policy_yaml: typeof output.policy_yaml === "string" ? output.policy_yaml : null,
    policy_passed: typeof output.policy_passed === "boolean" ? output.policy_passed : true,
    fail_on_risk_score:
      typeof output.fail_on_risk_score === "number" ? output.fail_on_risk_score : null,
    risk_score: typeof output.risk_score === "number" ? output.risk_score : 0,
    risk_rating: asRiskRating(output.risk_rating),
    total_files: typeof output.total_files === "number" ? output.total_files : 0,
    total_additions: typeof output.total_additions === "number" ? output.total_additions : 0,
    total_deletions: typeof output.total_deletions === "number" ? output.total_deletions : 0,
    critical_count: typeof output.critical_count === "number" ? output.critical_count : 0,
    warning_count: typeof output.warning_count === "number" ? output.warning_count : 0,
    info_count: typeof output.info_count === "number" ? output.info_count : 0,
    raw_diff: typeof output.raw_diff === "string" ? output.raw_diff : "",
    files: Array.isArray(output.files) ? output.files : [],
    findings: Array.isArray(output.findings) ? output.findings : [],
    created_at:
      typeof output.created_at === "string" && output.created_at
        ? output.created_at
        : fallback.created_at,
  };
}
