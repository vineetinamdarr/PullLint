import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Info,
  Lightbulb,
  Search,
  ShieldAlert,
  X,
} from "lucide-react";

import type { Category, ReviewFinding, Severity } from "../types/review";
import { CATEGORY_LABELS, SEVERITY_META } from "../utils/format";
import { SuppressControl } from "./SuppressControl";

interface FindingsListProps {
  findings: ReviewFinding[];
  severityFilter: Severity | "all";
  hideSuppressed: boolean;
  suppressingId: number | null;
  onSeverityFilterChange: (value: Severity | "all") => void;
  onHideSuppressedChange: (value: boolean) => void;
  onToggleSuppress: (findingId: number, suppress: boolean, reason?: string | null) => Promise<void>;
  onJumpToFinding: (finding: ReviewFinding) => void;
}

const SEVERITY_OPTIONS: Array<{ value: Severity | "all"; label: string }> = [
  { value: "all", label: "All" },
  { value: "critical", label: "Critical" },
  { value: "warning", label: "Warning" },
  { value: "info", label: "Info" },
];

const CATEGORY_OPTIONS: Array<{ value: Category | "all"; label: string }> = [
  { value: "all", label: "All categories" },
  { value: "secrets", label: "Secrets" },
  { value: "security", label: "Security" },
  { value: "hygiene", label: "Hygiene" },
  { value: "complexity", label: "Complexity" },
];

function SeverityIcon({ severity, className }: { severity: Severity; className?: string }) {
  if (severity === "critical") return <ShieldAlert className={className} />;
  if (severity === "warning") return <AlertTriangle className={className} />;
  return <Info className={className} />;
}

export function FindingsList({
  findings,
  severityFilter,
  hideSuppressed,
  suppressingId,
  onSeverityFilterChange,
  onHideSuppressedChange,
  onToggleSuppress,
  onJumpToFinding,
}: FindingsListProps) {
  const [categoryFilter, setCategoryFilter] = useState<Category | "all">("all");
  const [query, setQuery] = useState("");

  const suppressedCount = useMemo(
    () => findings.reduce((sum, f) => sum + (f.is_suppressed ? 1 : 0), 0),
    [findings]
  );

  const pool = useMemo(
    () => (hideSuppressed ? findings.filter((f) => !f.is_suppressed) : findings),
    [findings, hideSuppressed]
  );

  const counts = useMemo(() => {
    const bySev = { all: pool.length, critical: 0, warning: 0, info: 0 };
    for (const f of pool) {
      bySev[f.severity] += 1;
    }
    return bySev;
  }, [pool]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return pool.filter((item) => {
      if (severityFilter !== "all" && item.severity !== severityFilter) return false;
      if (categoryFilter !== "all" && item.category !== categoryFilter) return false;
      if (needle) {
        const hay = `${item.rule_id} ${item.file_path} ${item.message} ${item.line_content} ${item.category} ${item.fingerprint}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [pool, severityFilter, categoryFilter, query]);

  if (findings.length === 0) {
    return (
      <div className="animate-fade-up rounded-xl border border-emerald-500/25 bg-emerald-500/[0.04] px-6 py-14 text-center">
        <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-400" />
        <h3 className="mt-3 font-display text-base font-semibold text-ink">
          Zero findings detected
        </h3>
        <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-ink-muted">
          No secrets, security issues, hygiene warnings, AST bugs, or dependency risks were found
          on added lines in this diff.
        </p>
      </div>
    );
  }

  return (
    <div className="animate-fade-up space-y-4">
      {/* Filter bar */}
      <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap gap-1 rounded-lg border border-line bg-canvas p-0.5">
            {SEVERITY_OPTIONS.map((opt) => {
              const active = severityFilter === opt.value;
              const count = counts[opt.value];
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onSeverityFilterChange(opt.value)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-all ${
                    active
                      ? "bg-surface-elevated text-ink shadow-sm ring-1 ring-line-strong"
                      : "text-ink-muted hover:text-ink"
                  }`}
                >
                  <span>{opt.label}</span>
                  <span className="tabular-nums font-mono text-[10px] text-ink-faint">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as Category | "all")}
            aria-label="Filter findings by category"
            className="rounded-lg border border-line-strong bg-canvas px-2.5 py-1.5 text-xs text-ink"
          >
            {CATEGORY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => onHideSuppressedChange(!hideSuppressed)}
            aria-pressed={hideSuppressed}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              hideSuppressed
                ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                : "border-line-strong bg-canvas text-ink-muted hover:text-ink"
            }`}
          >
            {hideSuppressed ? (
              <EyeOff className="h-3.5 w-3.5" />
            ) : (
              <Eye className="h-3.5 w-3.5" />
            )}
            Hide muted
            {suppressedCount > 0 && (
              <span className="tabular-nums font-mono text-[10px] opacity-80">
                ({suppressedCount})
              </span>
            )}
          </button>
        </div>

        <div className="relative w-full lg:w-64">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter rule, path, message..."
            aria-label="Filter findings text"
            className="w-full rounded-lg border border-line-strong bg-canvas py-1.5 pl-8 pr-7 text-xs text-ink placeholder:text-ink-faint focus:border-emerald-500/60"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear finding filter"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-faint hover:text-ink"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Findings list */}
      {filtered.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface px-6 py-12 text-center">
          <p className="text-xs font-medium text-ink-muted">
            No findings match the active filters.
          </p>
          <button
            type="button"
            onClick={() => {
              onSeverityFilterChange("all");
              setCategoryFilter("all");
              onHideSuppressedChange(false);
              setQuery("");
            }}
            className="mt-2.5 rounded-md border border-line-strong bg-surface-elevated px-3 py-1.5 text-xs text-emerald-300 hover:bg-surface-hover"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-panel">
          <ul className="divide-y divide-line">
            {filtered.map((finding) => {
              const meta = SEVERITY_META[finding.severity];
              return (
                <li
                  key={finding.id}
                  onClick={() => onJumpToFinding(finding)}
                  className={`group flex cursor-pointer flex-col gap-3 border-l-[3px] px-4 py-3.5 transition-colors hover:bg-surface-hover/80 sm:flex-row sm:items-start sm:justify-between ${
                    finding.is_suppressed
                      ? "border-l-line-strong bg-surface/50 opacity-75"
                      : meta.borderLeftClass
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${meta.badgeClass}`}
                      >
                        <SeverityIcon severity={finding.severity} className="h-3 w-3" />
                        {meta.label}
                      </span>
                      <span className="rounded border border-line-strong bg-canvas px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink">
                        {finding.rule_id}
                      </span>
                      <span className="rounded bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-ink-muted">
                        {CATEGORY_LABELS[finding.category]}
                      </span>
                      <span className="tabular-nums truncate font-mono text-[11px] text-emerald-400/90 group-hover:text-emerald-300">
                        {finding.file_path}:{finding.line_number}
                      </span>
                      {finding.is_suppressed && (
                        <span className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                          <EyeOff className="h-3 w-3" />
                          Muted
                        </span>
                      )}
                    </div>

                    <p
                      className={`text-[13px] font-medium leading-snug ${
                        finding.is_suppressed
                          ? "text-ink-muted line-through decoration-ink-faint/60"
                          : "text-ink"
                      }`}
                    >
                      {finding.message}
                    </p>

                    {finding.is_suppressed && finding.suppression_reason && (
                      <p className="font-mono text-[10px] text-amber-300/80">
                        Suppression reason: {finding.suppression_reason}
                      </p>
                    )}

                    <pre className="overflow-x-auto rounded-md border border-line bg-canvas px-2.5 py-1.5 font-mono text-[11px] text-ink-muted">
                      {finding.line_content}
                    </pre>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-ink-faint">
                        <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400/80" />
                        <span>{finding.suggestion}</span>
                      </p>
                      {finding.fingerprint && (
                        <span
                          className="font-mono text-[10px] text-ink-faint/70"
                          title={`Fingerprint: ${finding.fingerprint}`}
                        >
                          #{finding.fingerprint.slice(0, 8)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-end">
                    <span className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-elevated px-2.5 py-1 text-[11px] font-medium text-ink-muted transition-all group-hover:border-emerald-500/40 group-hover:text-emerald-300">
                      Jump to line
                      <ArrowUpRight className="h-3.5 w-3.5 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                    </span>
                    <SuppressControl
                      findingId={finding.id}
                      isSuppressed={finding.is_suppressed}
                      busy={suppressingId === finding.id}
                      onToggleSuppress={onToggleSuppress}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
