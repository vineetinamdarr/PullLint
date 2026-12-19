import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Columns2,
  Eye,
  EyeOff,
  FileCode,
  Info,
  Lightbulb,
  Rows3,
  ShieldAlert,
} from "lucide-react";

import type {
  DiffLine,
  JumpTarget,
  ReviewFile,
  ReviewFinding,
  Severity,
} from "../types/review";
import { CATEGORY_LABELS, FILE_STATUS_META, SEVERITY_META } from "../utils/format";
import { SuppressControl } from "./SuppressControl";

type ViewMode = "unified" | "split";

const LARGE_REVIEW_FILE_THRESHOLD = 8;
const LARGE_REVIEW_LINE_THRESHOLD = 400;
const INITIAL_LINES_PER_FILE = 120;

interface DiffViewerProps {
  files: ReviewFile[];
  findings: ReviewFinding[];
  jumpTarget: JumpTarget | null;
  hideSuppressed: boolean;
  suppressingId: number | null;
  onHideSuppressedChange: (value: boolean) => void;
  onToggleSuppress: (findingId: number, suppress: boolean, reason?: string | null) => Promise<void>;
  onJumpConsumed?: () => void;
}

interface SplitRow {
  key: string;
  left: DiffLine | null;
  right: DiffLine | null;
}

function splitPath(fullPath: string): { dir: string; name: string } {
  const idx = fullPath.lastIndexOf("/");
  if (idx === -1) {
    return { dir: "", name: fullPath };
  }
  return { dir: fullPath.slice(0, idx + 1), name: fullPath.slice(idx + 1) };
}

function lineAnchorId(fileId: number, newLine: number): string {
  return `diff-file-${fileId}-line-${newLine}`;
}

function countFileLines(file: ReviewFile): number {
  return file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
}

function buildSplitRows(lines: DiffLine[], hunkIndex: number): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.type === "context") {
      rows.push({
        key: `${hunkIndex}-ctx-${i}`,
        left: line,
        right: line,
      });
      i += 1;
      continue;
    }

    if (line.type === "remove") {
      const removes: DiffLine[] = [];
      while (i < lines.length && lines[i].type === "remove") {
        removes.push(lines[i]);
        i += 1;
      }
      const adds: DiffLine[] = [];
      while (i < lines.length && lines[i].type === "add") {
        adds.push(lines[i]);
        i += 1;
      }
      const pairCount = Math.max(removes.length, adds.length);
      for (let k = 0; k < pairCount; k += 1) {
        rows.push({
          key: `${hunkIndex}-pair-${i}-${k}`,
          left: removes[k] ?? null,
          right: adds[k] ?? null,
        });
      }
      continue;
    }

    rows.push({
      key: `${hunkIndex}-add-${i}`,
      left: null,
      right: line,
    });
    i += 1;
  }

  return rows;
}

function SeverityIcon({ severity, className }: { severity: Severity; className?: string }) {
  if (severity === "critical") return <ShieldAlert className={className} />;
  if (severity === "warning") return <AlertTriangle className={className} />;
  return <Info className={className} />;
}

interface InlineFindingCardsProps {
  findings: ReviewFinding[];
  suppressingId: number | null;
  onToggleSuppress: (findingId: number, suppress: boolean, reason?: string | null) => Promise<void>;
}

function InlineFindingCards({
  findings,
  suppressingId,
  onToggleSuppress,
}: InlineFindingCardsProps) {
  return (
    <div className="space-y-1.5 border-y border-line bg-canvas/70 px-3 py-2.5 sm:px-4">
      {findings.map((finding) => {
        const meta = SEVERITY_META[finding.severity];
        return (
          <div
            key={finding.id}
            className={`rounded-lg border border-l-[3px] px-3 py-2.5 transition-opacity ${
              finding.is_suppressed
                ? "border-line border-l-line-strong bg-surface/60 opacity-75"
                : `${meta.calloutBgClass} ${meta.borderLeftClass}`
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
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
                <span className="tabular-nums font-mono text-[11px] text-ink-faint">
                  line {finding.line_number}
                </span>
                {finding.is_suppressed && (
                  <span className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                    <EyeOff className="h-3 w-3" />
                    Muted
                  </span>
                )}
              </div>

              <SuppressControl
                findingId={finding.id}
                isSuppressed={finding.is_suppressed}
                busy={suppressingId === finding.id}
                onToggleSuppress={onToggleSuppress}
              />
            </div>

            <p
              className={`mt-1.5 text-xs font-medium leading-relaxed ${
                finding.is_suppressed ? "text-ink-muted line-through decoration-ink-faint/60" : "text-ink"
              }`}
            >
              {finding.message}
            </p>
            {finding.is_suppressed && finding.suppression_reason && (
              <p className="mt-1 font-mono text-[10px] text-amber-300/80">
                Suppression reason: {finding.suppression_reason}
              </p>
            )}
            <p className="mt-1 flex items-start gap-1.5 text-[11px] leading-relaxed text-ink-muted">
              <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>{finding.suggestion}</span>
            </p>
          </div>
        );
      })}
    </div>
  );
}

export function DiffViewer({
  files,
  findings,
  jumpTarget,
  hideSuppressed,
  suppressingId,
  onHideSuppressedChange,
  onToggleSuppress,
  onJumpConsumed,
}: DiffViewerProps) {
  const [viewMode, setViewMode] = useState<ViewMode>("unified");
  const [selectedFilePath, setSelectedFilePath] = useState<string>("__all__");
  const [collapsedFiles, setCollapsedFiles] = useState<Record<number, boolean>>({});
  const [expandedChunks, setExpandedChunks] = useState<Record<number, boolean>>({});
  const [highlightedAnchor, setHighlightedAnchor] = useState<string | null>(null);

  const visibleFindings = useMemo(
    () => (hideSuppressed ? findings.filter((f) => !f.is_suppressed) : findings),
    [findings, hideSuppressed]
  );

  const suppressedCount = useMemo(
    () => findings.reduce((sum, f) => sum + (f.is_suppressed ? 1 : 0), 0),
    [findings]
  );

  const findingsByLine = useMemo(() => {
    const map = new Map<string, ReviewFinding[]>();
    for (const finding of visibleFindings) {
      const key = `${finding.file_path}::${finding.line_number}`;
      const existing = map.get(key);
      if (existing) {
        existing.push(finding);
      } else {
        map.set(key, [finding]);
      }
    }
    return map;
  }, [visibleFindings]);

  const fileStats = useMemo(() => {
    const stats = new Map<string, { count: number; worst: Severity | null }>();
    for (const finding of visibleFindings) {
      const prev = stats.get(finding.file_path) ?? { count: 0, worst: null };
      prev.count += 1;
      if (!prev.worst || SEVERITY_META[finding.severity].rank < SEVERITY_META[prev.worst].rank) {
        prev.worst = finding.severity;
      }
      stats.set(finding.file_path, prev);
    }
    return stats;
  }, [visibleFindings]);

  // Reset file selection & smart-collapse huge PRs when switching reviews
  useEffect(() => {
    if (
      selectedFilePath !== "__all__" &&
      !files.some((file) => file.display_path === selectedFilePath)
    ) {
      setSelectedFilePath("__all__");
    }

    const totalLines = files.reduce((sum, f) => sum + countFileLines(f), 0);
    const shouldAutoCollapse =
      files.length > LARGE_REVIEW_FILE_THRESHOLD || totalLines > LARGE_REVIEW_LINE_THRESHOLD;

    if (shouldAutoCollapse) {
      const filesWithFindings = new Set(findings.map((f) => f.file_path));
      const initialFirstOpen =
        files.find((f) => filesWithFindings.has(f.display_path))?.id ?? files[0]?.id;
      const nextCollapsed: Record<number, boolean> = {};
      for (const file of files) {
        nextCollapsed[file.id] = file.id !== initialFirstOpen;
      }
      setCollapsedFiles(nextCollapsed);
    } else {
      setCollapsedFiles({});
    }
    setExpandedChunks({});
  }, [files]); // eslint-disable-line react-hooks/exhaustive-deps

  // Handle jump-to-line navigation from FindingsList
  useEffect(() => {
    if (!jumpTarget) return;

    const targetFile = files.find((f) => f.display_path === jumpTarget.filePath);
    if (!targetFile) return;

    setSelectedFilePath((current) =>
      current === "__all__" || current === targetFile.display_path
        ? current
        : targetFile.display_path
    );
    setCollapsedFiles((prev) => ({ ...prev, [targetFile.id]: false }));
    setExpandedChunks((prev) => ({ ...prev, [targetFile.id]: true }));

    const anchor = lineAnchorId(targetFile.id, jumpTarget.lineNumber);
    let timer = 0;
    const raf = requestAnimationFrame(() => {
      const el = document.getElementById(anchor);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        setHighlightedAnchor(anchor);
        timer = window.setTimeout(() => {
          setHighlightedAnchor((curr) => (curr === anchor ? null : curr));
        }, 2300);
      }
      onJumpConsumed?.();
    });

    return () => {
      cancelAnimationFrame(raf);
      if (timer) window.clearTimeout(timer);
    };
  }, [jumpTarget, files, onJumpConsumed]);

  const visibleFiles = useMemo(() => {
    if (selectedFilePath === "__all__") return files;
    return files.filter((file) => file.display_path === selectedFilePath);
  }, [files, selectedFilePath]);

  const toggleCollapse = (fileId: number) => {
    setCollapsedFiles((prev) => ({ ...prev, [fileId]: !prev[fileId] }));
  };

  const setAllCollapsed = (collapsed: boolean) => {
    const next: Record<number, boolean> = {};
    for (const file of files) {
      next[file.id] = collapsed;
    }
    setCollapsedFiles(next);
  };

  if (files.length === 0) {
    return (
      <div className="rounded-xl border border-line bg-surface px-6 py-14 text-center">
        <FileCode className="mx-auto h-7 w-7 text-ink-faint" />
        <p className="mt-3 font-display text-sm font-medium text-ink">
          No changed files in this diff
        </p>
        <p className="mt-1 text-xs text-ink-faint">
          This pull request contains no parseable file hunks to render.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 xl:flex-row xl:items-start">
      {/* Desktop File Tree Rail */}
      <aside className="hidden w-64 shrink-0 overflow-hidden rounded-xl border border-line bg-surface xl:sticky xl:top-20 xl:block">
        <div className="flex items-center justify-between border-b border-line px-3.5 py-2.5">
          <span className="font-display text-xs font-semibold tracking-tight text-ink">
            Changed Files
          </span>
          <span className="tabular-nums font-mono text-[11px] text-ink-faint">
            {files.length}
          </span>
        </div>

        <div className="max-h-[70vh] overflow-y-auto p-1.5">
          <button
            type="button"
            onClick={() => setSelectedFilePath("__all__")}
            className={`mb-1 flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs font-medium transition-colors ${
              selectedFilePath === "__all__"
                ? "bg-surface-elevated text-emerald-300 ring-1 ring-emerald-500/30"
                : "text-ink-muted hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <span>All files</span>
            <span className="tabular-nums font-mono text-[10px] text-ink-faint">
              {visibleFindings.length} {visibleFindings.length === 1 ? "issue" : "issues"}
            </span>
          </button>

          <ul className="space-y-0.5">
            {files.map((file) => {
              const statusMeta = FILE_STATUS_META[file.status];
              const stat = fileStats.get(file.display_path);
              const { dir, name } = splitPath(file.display_path);
              const active = selectedFilePath === file.display_path;
              return (
                <li key={file.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedFilePath(file.display_path)}
                    title={file.display_path}
                    className={`flex w-full items-start gap-2 rounded-md px-2 py-2 text-left transition-colors ${
                      active
                        ? "bg-surface-elevated text-ink ring-1 ring-line-strong"
                        : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[9px] font-bold ${statusMeta.className}`}
                    >
                      {statusMeta.short}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-[11px] font-medium text-ink">
                        {name}
                      </div>
                      {dir && (
                        <div className="truncate font-mono text-[10px] text-ink-faint">
                          {dir}
                        </div>
                      )}
                      <div className="tabular-nums mt-1 flex items-center justify-between font-mono text-[10px]">
                        <span className="space-x-1.5">
                          <span className="text-emerald-400">+{file.additions}</span>
                          <span className="text-rose-400">-{file.deletions}</span>
                        </span>
                        {stat && stat.worst && (
                          <span
                            className={`rounded border px-1 py-px text-[9px] font-semibold ${SEVERITY_META[stat.worst].badgeClass}`}
                          >
                            {stat.count}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </aside>

      {/* Main Diff Column */}
      <div className="min-w-0 flex-1 space-y-4">
        {/* Viewer Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-line bg-surface px-3.5 py-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <select
              value={selectedFilePath}
              onChange={(e) => setSelectedFilePath(e.target.value)}
              aria-label="Filter by changed file"
              className="w-full max-w-xs truncate rounded-md border border-line-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink xl:hidden"
            >
              <option value="__all__">All files ({files.length})</option>
              {files.map((file) => {
                const count = fileStats.get(file.display_path)?.count ?? 0;
                return (
                  <option key={file.id} value={file.display_path}>
                    {file.display_path} {count > 0 ? `(${count})` : ""}
                  </option>
                );
              })}
            </select>

            <span className="hidden truncate font-mono text-xs text-ink-muted xl:inline">
              {selectedFilePath === "__all__"
                ? `Showing ${files.length} changed ${files.length === 1 ? "file" : "files"}`
                : selectedFilePath}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {suppressedCount > 0 && (
              <button
                type="button"
                onClick={() => onHideSuppressedChange(!hideSuppressed)}
                aria-pressed={hideSuppressed}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  hideSuppressed
                    ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                    : "border-line bg-canvas text-ink-muted hover:text-ink"
                }`}
              >
                {hideSuppressed ? (
                  <EyeOff className="h-3.5 w-3.5" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
                {hideSuppressed ? `Muted hidden (${suppressedCount})` : "Hide muted"}
              </button>
            )}

            {files.length > 1 && (
              <div className="hidden items-center gap-1 sm:inline-flex">
                <button
                  type="button"
                  onClick={() => setAllCollapsed(false)}
                  className="rounded-md border border-line bg-canvas px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
                >
                  Expand all
                </button>
                <button
                  type="button"
                  onClick={() => setAllCollapsed(true)}
                  className="rounded-md border border-line bg-canvas px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
                >
                  Collapse all
                </button>
              </div>
            )}

            <div
              role="group"
              aria-label="Diff layout mode"
              className="inline-flex shrink-0 rounded-lg border border-line bg-canvas p-0.5"
            >
              <button
                type="button"
                onClick={() => setViewMode("unified")}
                aria-pressed={viewMode === "unified"}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-all ${
                  viewMode === "unified"
                    ? "bg-surface-elevated text-ink shadow-sm ring-1 ring-line-strong"
                    : "text-ink-muted hover:text-ink"
                }`}
              >
                <Rows3 className="h-3.5 w-3.5" />
                Unified
              </button>
              <button
                type="button"
                onClick={() => setViewMode("split")}
                aria-pressed={viewMode === "split"}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-all ${
                  viewMode === "split"
                    ? "bg-surface-elevated text-ink shadow-sm ring-1 ring-line-strong"
                    : "text-ink-muted hover:text-ink"
                }`}
              >
                <Columns2 className="h-3.5 w-3.5" />
                Split
              </button>
            </div>
          </div>
        </div>

        {/* File Diff Cards */}
        {visibleFiles.map((file) => {
          const statusMeta = FILE_STATUS_META[file.status];
          const stat = fileStats.get(file.display_path);
          const isCollapsed = Boolean(collapsedFiles[file.id]);
          const totalFileLines = countFileLines(file);
          const isChunkExpanded = Boolean(expandedChunks[file.id]);
          const hasHiddenTail = !isChunkExpanded && totalFileLines > INITIAL_LINES_PER_FILE;
          let renderedLinesBudget = isChunkExpanded ? Number.POSITIVE_INFINITY : INITIAL_LINES_PER_FILE;

          return (
            <article
              key={file.id}
              className="overflow-hidden rounded-xl border border-line bg-surface shadow-panel"
            >
              <button
                type="button"
                onClick={() => toggleCollapse(file.id)}
                className="flex w-full items-center justify-between gap-3 border-b border-line bg-surface-elevated/70 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-hover"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {isCollapsed ? (
                    <ChevronRight className="h-4 w-4 shrink-0 text-ink-faint" />
                  ) : (
                    <ChevronDown className="h-4 w-4 shrink-0 text-ink-faint" />
                  )}
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${statusMeta.className}`}
                  >
                    {statusMeta.short}
                  </span>
                  <span className="truncate font-mono text-xs font-medium text-ink">
                    {file.status === "renamed" && file.old_path
                      ? `${file.old_path} → ${file.display_path}`
                      : file.display_path}
                  </span>
                </div>

                <div className="tabular-nums flex shrink-0 items-center gap-2.5 font-mono text-xs">
                  {stat && stat.worst && (
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${SEVERITY_META[stat.worst].badgeClass}`}
                    >
                      <SeverityIcon severity={stat.worst} className="h-3 w-3" />
                      {stat.count}
                    </span>
                  )}
                  <span className="text-emerald-400">+{file.additions}</span>
                  <span className="text-rose-400">-{file.deletions}</span>
                </div>
              </button>

              {!isCollapsed && (
                <div>
                  {file.is_binary ? (
                    <div className="px-4 py-6 text-center font-mono text-xs text-ink-faint">
                      Binary file changed — diff preview unavailable.
                    </div>
                  ) : file.hunks.length === 0 ? (
                    <div className="px-4 py-6 text-center font-mono text-xs text-ink-faint">
                      No line changes (metadata or file rename only).
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      {file.hunks.map((hunk, hunkIdx) => {
                        if (renderedLinesBudget <= 0) return null;
                        const slice = hunk.lines.slice(0, renderedLinesBudget);
                        renderedLinesBudget -= slice.length;

                        return (
                          <div key={`${file.id}-hunk-${hunkIdx}`}>
                            <div className="border-y border-line bg-[#111722] px-4 py-1.5 font-mono text-[11px] text-sky-300/80 first:border-t-0">
                              {hunk.header}
                            </div>

                            {viewMode === "unified" ? (
                              <div className="min-w-[600px] font-mono text-xs leading-[1.6]">
                                {slice.map((line, lineIdx) => {
                                  const lineFindings =
                                    line.type === "add" && line.new_line !== null
                                      ? findingsByLine.get(`${file.display_path}::${line.new_line}`) ?? []
                                      : [];
                                  const anchor =
                                    line.type === "add" && line.new_line !== null
                                      ? lineAnchorId(file.id, line.new_line)
                                      : undefined;
                                  const isHighlighted = Boolean(anchor && anchor === highlightedAnchor);

                                  const rowBg =
                                    line.type === "add"
                                      ? "bg-[var(--diff-add-bg)]"
                                      : line.type === "remove"
                                      ? "bg-[var(--diff-remove-bg)]"
                                      : "bg-transparent hover:bg-white/[0.018]";
                                  const gutterBg =
                                    line.type === "add"
                                      ? "bg-[var(--diff-add-gutter)] text-emerald-300/90"
                                      : line.type === "remove"
                                      ? "bg-[var(--diff-remove-gutter)] text-rose-300/90"
                                      : "text-ink-faint";
                                  const marker =
                                    line.type === "add" ? "+" : line.type === "remove" ? "-" : " ";
                                  const markerColor =
                                    line.type === "add"
                                      ? "text-emerald-400"
                                      : line.type === "remove"
                                      ? "text-rose-400"
                                      : "text-ink-faint/40";

                                  return (
                                    <div key={`${hunkIdx}-${lineIdx}`}>
                                      <div
                                        id={anchor}
                                        className={`flex items-stretch ${rowBg} ${
                                          isHighlighted ? "animate-line-target" : ""
                                        }`}
                                      >
                                        <span
                                          className={`tabular-nums w-11 shrink-0 select-none border-r border-line/60 px-2 text-right text-[11px] leading-[1.7] ${gutterBg}`}
                                        >
                                          {line.old_line ?? ""}
                                        </span>
                                        <span
                                          className={`tabular-nums w-11 shrink-0 select-none border-r border-line/60 px-2 text-right text-[11px] leading-[1.7] ${gutterBg}`}
                                        >
                                          {line.new_line ?? ""}
                                        </span>
                                        <span
                                          className={`w-6 shrink-0 select-none text-center font-semibold leading-[1.7] ${markerColor}`}
                                        >
                                          {marker}
                                        </span>
                                        <pre className="flex-1 whitespace-pre pr-4 leading-[1.7] text-ink">
                                          {line.content || " "}
                                        </pre>
                                        {lineFindings.length > 0 && (
                                          <span className="mr-2 flex shrink-0 items-center self-center">
                                            <span
                                              className={`h-2 w-2 rounded-full ${SEVERITY_META[lineFindings[0].severity].dotClass}`}
                                              title={`${lineFindings.length} finding(s) on this line`}
                                            />
                                          </span>
                                        )}
                                      </div>
                                      {lineFindings.length > 0 && (
                                        <InlineFindingCards
                                          findings={lineFindings}
                                          suppressingId={suppressingId}
                                          onToggleSuppress={onToggleSuppress}
                                        />
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              <div className="min-w-[820px] font-mono text-xs leading-[1.6]">
                                {buildSplitRows(slice, hunkIdx).map((row) => {
                                  const rightFindings =
                                    row.right &&
                                    row.right.type === "add" &&
                                    row.right.new_line !== null
                                      ? findingsByLine.get(
                                          `${file.display_path}::${row.right.new_line}`
                                        ) ?? []
                                      : [];
                                  const anchor =
                                    row.right &&
                                    row.right.type === "add" &&
                                    row.right.new_line !== null
                                      ? lineAnchorId(file.id, row.right.new_line)
                                      : undefined;
                                  const isHighlighted = Boolean(anchor && anchor === highlightedAnchor);

                                  return (
                                    <div key={row.key}>
                                      <div
                                        id={anchor}
                                        className={`grid grid-cols-2 divide-x divide-line ${
                                          isHighlighted ? "animate-line-target" : ""
                                        }`}
                                      >
                                        {/* Left (Old) */}
                                        <div
                                          className={`flex min-w-0 items-stretch ${
                                            !row.left
                                              ? "diff-empty-cell"
                                              : row.left.type === "remove"
                                              ? "bg-[var(--diff-remove-bg)]"
                                              : "bg-transparent"
                                          }`}
                                        >
                                          <span
                                            className={`tabular-nums w-11 shrink-0 select-none border-r border-line/60 px-2 text-right text-[11px] leading-[1.7] ${
                                              row.left?.type === "remove"
                                                ? "bg-[var(--diff-remove-gutter)] text-rose-300/90"
                                                : "text-ink-faint"
                                            }`}
                                          >
                                            {row.left?.old_line ?? ""}
                                          </span>
                                          <span
                                            className={`w-5 shrink-0 select-none text-center font-semibold leading-[1.7] ${
                                              row.left?.type === "remove"
                                                ? "text-rose-400"
                                                : "text-ink-faint/40"
                                            }`}
                                          >
                                            {row.left?.type === "remove" ? "-" : " "}
                                          </span>
                                          <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre pr-3 leading-[1.7] text-ink">
                                            {row.left ? row.left.content || " " : " "}
                                          </pre>
                                        </div>

                                        {/* Right (New) */}
                                        <div
                                          className={`flex min-w-0 items-stretch ${
                                            !row.right
                                              ? "diff-empty-cell"
                                              : row.right.type === "add"
                                              ? "bg-[var(--diff-add-bg)]"
                                              : "bg-transparent"
                                          }`}
                                        >
                                          <span
                                            className={`tabular-nums w-11 shrink-0 select-none border-r border-line/60 px-2 text-right text-[11px] leading-[1.7] ${
                                              row.right?.type === "add"
                                                ? "bg-[var(--diff-add-gutter)] text-emerald-300/90"
                                                : "text-ink-faint"
                                            }`}
                                          >
                                            {row.right?.new_line ?? ""}
                                          </span>
                                          <span
                                            className={`w-5 shrink-0 select-none text-center font-semibold leading-[1.7] ${
                                              row.right?.type === "add"
                                                ? "text-emerald-400"
                                                : "text-ink-faint/40"
                                            }`}
                                          >
                                            {row.right?.type === "add" ? "+" : " "}
                                          </span>
                                          <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre pr-3 leading-[1.7] text-ink">
                                            {row.right ? row.right.content || " " : " "}
                                          </pre>
                                        </div>
                                      </div>
                                      {rightFindings.length > 0 && (
                                        <InlineFindingCards
                                          findings={rightFindings}
                                          suppressingId={suppressingId}
                                          onToggleSuppress={onToggleSuppress}
                                        />
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {hasHiddenTail && (
                        <div className="border-t border-line bg-surface-elevated/60 px-4 py-2.5 text-center">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedChunks((prev) => ({ ...prev, [file.id]: true }))
                            }
                            className="rounded-md border border-line-strong bg-canvas px-3 py-1.5 font-mono text-xs text-emerald-300 hover:bg-surface-hover"
                          >
                            Show remaining {totalFileLines - INITIAL_LINES_PER_FILE} lines
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
