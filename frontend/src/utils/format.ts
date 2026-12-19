import type { Category, FileStatus, RiskRating, Severity } from "../types/review";

export function formatRelativeTime(isoString: string): string {
  const date = new Date(isoString);
  const diffSeconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (Number.isNaN(diffSeconds)) return "";
  if (diffSeconds < 45) return "just now";
  const minutes = Math.floor(diffSeconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatFullDate(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const SEVERITY_META: Record<
  Severity,
  {
    label: string;
    rank: number;
    badgeClass: string;
    dotClass: string;
    borderLeftClass: string;
    calloutBgClass: string;
    textClass: string;
  }
> = {
  critical: {
    label: "Critical",
    rank: 0,
    badgeClass: "bg-rose-500/15 text-rose-300 border-rose-500/30",
    dotClass: "bg-rose-400",
    borderLeftClass: "border-l-rose-500",
    calloutBgClass: "bg-rose-500/[0.06] border-rose-500/25",
    textClass: "text-rose-300",
  },
  warning: {
    label: "Warning",
    rank: 1,
    badgeClass: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    dotClass: "bg-amber-400",
    borderLeftClass: "border-l-amber-500",
    calloutBgClass: "bg-amber-500/[0.06] border-amber-500/25",
    textClass: "text-amber-300",
  },
  info: {
    label: "Info",
    rank: 2,
    badgeClass: "bg-sky-500/15 text-sky-300 border-sky-500/30",
    dotClass: "bg-sky-400",
    borderLeftClass: "border-l-sky-500",
    calloutBgClass: "bg-sky-500/[0.06] border-sky-500/25",
    textClass: "text-sky-300",
  },
};

export const CATEGORY_LABELS: Record<Category, string> = {
  secrets: "Secrets",
  security: "Security",
  hygiene: "Hygiene",
  complexity: "Complexity",
};

export const RISK_META: Record<
  RiskRating,
  {
    stroke: string;
    glow: string;
    badgeClass: string;
    textClass: string;
    description: string;
  }
> = {
  Low: {
    stroke: "#10b981",
    glow: "rgba(16, 185, 129, 0.25)",
    badgeClass: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    textClass: "text-emerald-400",
    description: "Clean change surface with minimal static risk.",
  },
  Medium: {
    stroke: "#f59e0b",
    glow: "rgba(245, 158, 11, 0.24)",
    badgeClass: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    textClass: "text-amber-400",
    description: "Notable warnings or a critical finding to inspect before merging.",
  },
  High: {
    stroke: "#f43f5e",
    glow: "rgba(244, 63, 94, 0.26)",
    badgeClass: "bg-rose-500/15 text-rose-300 border-rose-500/30",
    textClass: "text-rose-400",
    description: "Elevated risk from secrets, security patterns, or dense changes.",
  },
};

export const FILE_STATUS_META: Record<
  FileStatus,
  { short: string; label: string; className: string }
> = {
  added: {
    short: "A",
    label: "Added",
    className: "text-emerald-300 bg-emerald-500/15 border-emerald-500/30",
  },
  modified: {
    short: "M",
    label: "Modified",
    className: "text-amber-300 bg-amber-500/15 border-amber-500/30",
  },
  deleted: {
    short: "D",
    label: "Deleted",
    className: "text-rose-300 bg-rose-500/15 border-rose-500/30",
  },
  renamed: {
    short: "R",
    label: "Renamed",
    className: "text-sky-300 bg-sky-500/15 border-sky-500/30",
  },
};
