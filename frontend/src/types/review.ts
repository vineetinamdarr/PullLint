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
