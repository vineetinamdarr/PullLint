import { type MouseEvent, useState } from "react";
import { Eye, EyeOff, Loader2, X } from "lucide-react";

interface SuppressControlProps {
  findingId: number;
  isSuppressed: boolean;
  busy: boolean;
  onToggleSuppress: (findingId: number, suppress: boolean, reason?: string | null) => Promise<void>;
}

export function SuppressControl({
  findingId,
  isSuppressed,
  busy,
  onToggleSuppress,
}: SuppressControlProps) {
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState("");

  const stop = (e: MouseEvent) => e.stopPropagation();

  if (busy) {
    return (
      <span
        onClick={stop}
        className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-elevated px-2 py-1 text-[11px] text-ink-faint"
      >
        <Loader2 className="h-3 w-3 animate-spin" />
        Saving...
      </span>
    );
  }

  if (isSuppressed) {
    return (
      <button
        type="button"
        onClick={(e) => {
          stop(e);
          void onToggleSuppress(findingId, false, null);
        }}
        className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20"
      >
        <Eye className="h-3 w-3" />
        Restore
      </button>
    );
  }

  if (editing) {
    return (
      <div
        onClick={stop}
        className="flex flex-wrap items-center gap-1.5 rounded-md border border-line-strong bg-canvas p-1"
      >
        <input
          type="text"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              setEditing(false);
              void onToggleSuppress(findingId, true, reason.trim() || null);
              setReason("");
            } else if (e.key === "Escape") {
              e.stopPropagation();
              setEditing(false);
              setReason("");
            }
          }}
          placeholder="Reason (optional)"
          maxLength={200}
          autoFocus
          className="w-40 rounded border border-line bg-surface px-2 py-0.5 text-[11px] text-ink placeholder:text-ink-faint focus:border-emerald-500/50"
        />
        <button
          type="button"
          onClick={(e) => {
            stop(e);
            setEditing(false);
            void onToggleSuppress(findingId, true, reason.trim() || null);
            setReason("");
          }}
          className="rounded bg-amber-500/20 px-2 py-0.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/30"
        >
          Mute
        </button>
        <button
          type="button"
          onClick={(e) => {
            stop(e);
            setEditing(false);
            setReason("");
          }}
          aria-label="Cancel suppress"
          className="rounded p-0.5 text-ink-faint hover:text-ink"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={(e) => {
        stop(e);
        setEditing(true);
      }}
      className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-elevated px-2 py-1 text-[11px] font-medium text-ink-muted transition-colors hover:border-amber-500/40 hover:text-amber-300"
    >
      <EyeOff className="h-3 w-3" />
      Suppress
    </button>
  );
}
