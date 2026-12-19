export type Severity = "critical" | "warning" | "info";
export type Category = "secrets" | "security" | "hygiene" | "complexity";
export type RiskRating = "Low" | "Medium" | "High";
export type FileStatus = "added" | "modified" | "deleted" | "renamed";
export type DiffLineType = "add" | "remove" | "context";
export type SourceType = "github" | "diff";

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
  created_at: string;
}

export interface ReviewDetail extends ReviewSummary {
  pr_body: string | null;
  raw_diff: string;
  files: ReviewFile[];
  findings: ReviewFinding[];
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
