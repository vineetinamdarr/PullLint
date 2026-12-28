export type Severity = "critical" | "warning" | "info";
export type Category = "secrets" | "security" | "hygiene" | "complexity";
export type RiskRating = "Low" | "Medium" | "High";
export type FileStatus = "added" | "modified" | "deleted" | "renamed";
export type DiffLineType = "add" | "remove" | "context";
export type SourceType = "github" | "diff";
export type JobStatus = "queued" | "running" | "completed" | "failed";
export type ExportFormat = "sarif" | "markdown" | "json";

export interface DiffLine {
  type: DiffLineType;
  content: string;
  old_line: number | null;
  new_line: number | null;
}

export interface DiffHunk {
  header: string;
  old_start: number;
  old_count: number;
  new_start: number;
  new_count: number;
  lines: DiffLine[];
}

export interface ReviewFile {
  id: number;
  old_path: string | null;
  new_path: string | null;
  display_path: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  is_binary: boolean;
  hunks: DiffHunk[];
}

export interface ReviewFinding {
  id: number;
  file_id: number | null;
  rule_id: string;
  severity: Severity;
  category: Category;
  file_path: string;
  line_number: number;
  line_content: string;
  message: string;
  suggestion: string;
  fingerprint: string;
  is_suppressed: boolean;
  suppression_reason: string | null;
}

export interface SuppressFindingResponse extends ReviewFinding {
  review_id: number;
  review_risk_score: number;
  review_risk_rating: RiskRating;
  review_policy_passed: boolean;
  review_critical_count: number;
  review_warning_count: number;
  review_info_count: number;
}

export interface ReviewSummary {
  id: number;
  source_type: SourceType;
  title: string;
  pr_url: string | null;
  repo_owner: string | null;
  repo_name: string | null;
  pr_number: number | null;
  pr_author: string | null;
  pr_state: string | null;
  pr_base_branch: string | null;
  pr_head_branch: string | null;
  risk_score: number;
  risk_rating: RiskRating;
  total_files: number;
  total_additions: number;
  total_deletions: number;
  critical_count: number;
  warning_count: number;
  info_count: number;
  policy_passed: boolean;
  fail_on_risk_score: number | null;
  created_at: string;
}

export interface ReviewDetail extends ReviewSummary {
  pr_body: string | null;
  policy_yaml: string | null;
  raw_diff: string;
  files: ReviewFile[];
  findings: ReviewFinding[];
}

export interface ReviewJob {
  id: string;
  source_type: SourceType;
  status: JobStatus;
  progress: number;
  stage: string;
  pr_url: string | null;
  title: string | null;
  review_id: number | null;
  error_message: string | null;
  delivery_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReviewJobEvent {
  id: string;
  source_type?: SourceType;
  status: JobStatus | "timeout";
  progress?: number;
  stage?: string;
  review_id?: number | null;
  error_message?: string | null;
  updated_at?: string | null;
}

export interface AuditLogEntry {
  id: number;
  action: string;
  actor: string;
  resource_type: string;
  resource_id: string;
  details: string | null;
  created_at: string;
}

export interface HealthResponse {
  status: string;
  service: string;
  version: string;
}

export interface DeleteReviewResponse {
  deleted: boolean;
  id: number;
}

export interface JumpTarget {
  filePath: string;
  lineNumber: number;
  nonce: number;
}

export interface AuthUser {
  id: number;
  github_id: number;
  username: string;
  avatar_url: string | null;
  created_at: string;
}

export interface PullLintReviewRecord {
  id: number;
  user_id: number;
  pr_url_or_diff_hash: string;
  title: string;
  summary: string | null;
  review_output: Partial<ReviewDetail> & Record<string, unknown>;
  created_at: string;
}

export interface GuestReviewPayload {
  pr_url_or_diff_hash: string;
  title: string;
  summary: string | null;
  review_output: Partial<ReviewDetail> & Record<string, unknown>;
}

export interface GuestReviewRecord extends GuestReviewPayload {
  created_at: string;
}

export interface HistoryItem {
  key: string;
  dbId: number | null;
  hash: string;
  sourceType: SourceType;
  title: string;
  repoLabel: string;
  riskScore: number;
  riskRating: RiskRating;
  totalAdditions: number;
  totalDeletions: number;
  criticalCount: number;
  warningCount: number;
  infoCount: number;
  createdAt: string;
  isGuest: boolean;
  summaryText?: string | null;
}

export type GSoCFitLabel = "High Fit" | "Moderate" | "Low / Risky";
export type TrackedIssueStatus = "new" | "working" | "dismissed";

export interface Watchlist {
  id: number;
  user_id: number;
  repo_full_name: string;
  labels: string[];
  created_at: string;
}

export interface GSoCScoreBreakdown {
  active_repo_score: number;
  active_repo_max: number;
  active_repo_detail: string;
  responsiveness_score: number;
  responsiveness_max: number;
  responsiveness_detail: string;
  unclaimed_score: number;
  unclaimed_max: number;
  unclaimed_detail: string;
  scope_score: number;
  scope_max: number;
  scope_detail: string;
  total_score: number;
  fit_label: GSoCFitLabel;
  days_since_last_merge: number | null;
  recent_merges_count: number;
  median_time_to_first_review_hours: number | null;
  is_assigned: boolean;
  has_linked_pr: boolean;
  has_claim_comment: boolean;
}

export interface RepoMetrics {
  has_merged_prs?: boolean;
  days_since_last_merge?: number | null;
  recent_merges_count?: number;
  median_time_to_first_review_hours?: number | null;
  last_merged_at?: string | null;
}

export interface SniperIssue {
  repo_full_name: string;
  watchlist_id: number;
  number: number;
  issue_url: string;
  title: string;
  body: string;
  labels: string[];
  comments_count: number;
  created_at: string | null;
  updated_at: string | null;
  gsoc_score: number;
  fit_label: GSoCFitLabel;
  gsoc_breakdown: GSoCScoreBreakdown;
  tracked_issue_id: number | null;
  status: TrackedIssueStatus | null;
  llm_briefing: string | null;
}

export interface SniperIssuesResponse {
  issues: SniperIssue[];
  filtered_noise_count: number;
  repo_metrics: Record<string, RepoMetrics>;
  errors: Array<{ repo_full_name: string; error: string }>;
  skipped_issues?: Array<{
    repo_full_name?: string;
    number?: number;
    title?: string;
    issue_url?: string;
    reason?: string;
  }>;
}

export interface TrackedIssue {
  id: number;
  user_id: number;
  watchlist_id: number | null;
  issue_url: string;
  title: string;
  gsoc_score: number | null;
  gsoc_breakdown: GSoCScoreBreakdown | Record<string, unknown> | null;
  llm_briefing: string | null;
  status: TrackedIssueStatus;
  created_at: string;
}

export interface BriefingResponse {
  issue_id: number;
  issue_url: string;
  llm_briefing: string;
  model: string;
  cached: boolean;
}
