import { useEffect, useMemo, useState } from "react";
import { AlertCircle, Loader2, RefreshCw, ScrollText, X } from "lucide-react";

import { listAuditLogs } from "../api/client";
import type { AuditLogEntry } from "../types/review";
import { formatRelativeTime } from "../utils/format";

interface AuditDrawerProps {
  open: boolean;
  onClose: () => void;
  onAuthError?: () => void;
}

type AuditScope = "all" | "review" | "finding" | "job" | "webhook";

const SCOPES: Array<{ value: AuditScope; label: string }> = [
  { value: "all", label: "All" },
  { value: "review", label: "Reviews" },
  { value: "finding", label: "Findings" },
  { value: "job", label: "Jobs" },
  { value: "webhook", label: "Webhooks" },
];

function actionBadgeClass(action: string): string {
  if (action.startsWith("review.deleted")) {
    return "bg-rose-500/15 text-rose-300 border-rose-500/30";
  }
  if (action.startsWith("review.")) {
    return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
  }
  if (action.startsWith("finding.")) {
    return "bg-amber-500/15 text-amber-300 border-amber-500/30";
  }
  if (action.startsWith("webhook.")) {
    return "bg-sky-500/15 text-sky-300 border-sky-500/30";
  }
  return "bg-surface-elevated text-ink-muted border-line-strong";
}

export function AuditDrawer({ open, onClose, onAuthError }: AuditDrawerProps) {
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scope, setScope] = useState<AuditScope>("all");

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listAuditLogs(80);
      setEntries(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to load audit logs.";
      setError(msg);
      if (msg.toLowerCase().includes("x-pulllint-key")) {
        onAuthError?.();
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void load();
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    if (scope === "all") return entries;
    return entries.filter((entry) => entry.action.startsWith(`${scope}.`));
  }, [entries, scope]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Audit log drawer"
      onClick={onClose}
    >
      <div
        className="animate-fade-in flex h-full w-full max-w-md flex-col border-l border-line bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-3.5">
          <div className="flex items-center gap-2">
            <ScrollText className="h-4 w-4 text-emerald-400" />
            <h2 className="font-display text-sm font-semibold tracking-tight text-ink">
              Audit Log
            </h2>
            <span className="tabular-nums rounded-full border border-line bg-surface-elevated px-2 py-0.5 font-mono text-[10px] text-ink-muted">
              {filtered.length}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              aria-label="Refresh audit logs"
              className="rounded-md border border-line bg-surface-elevated p-1.5 text-ink-muted hover:text-ink disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close audit log"
              className="rounded-md p-1.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="border-b border-line px-3 py-2.5">
          <div className="flex flex-wrap gap-1">
            {SCOPES.map((item) => {
              const active = scope === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setScope(item.value)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? "bg-surface-elevated text-ink ring-1 ring-line-strong"
                      : "text-ink-muted hover:text-ink"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3">
          {error ? (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          ) : loading && entries.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-ink-muted">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
              <span>Loading audit trail...</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-ink-faint">
              No audit events recorded for this filter yet.
            </div>
          ) : (
            <ul className="space-y-2">
              {filtered.map((entry) => (
                <li
                  key={entry.id}
                  className="rounded-lg border border-line bg-canvas/80 px-3 py-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${actionBadgeClass(
                        entry.action
                      )}`}
                    >
                      {entry.action}
                    </span>
                    <span className="text-[10px] text-ink-faint">
                      {formatRelativeTime(entry.created_at)}
                    </span>
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-ink-muted">
                    <span className="text-ink">{entry.resource_type}#{entry.resource_id}</span>
                    <span className="text-ink-faint">by</span>
                    <span className="rounded bg-surface-elevated px-1.5 py-px text-[10px] text-ink-muted">
                      {entry.actor}
                    </span>
                  </div>

                  {entry.details && (
                    <p className="mt-1 break-all font-mono text-[10px] leading-relaxed text-ink-faint">
                      {entry.details}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
