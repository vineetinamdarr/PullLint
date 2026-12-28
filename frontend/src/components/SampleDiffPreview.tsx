import { useEffect, useState } from "react";
import { AlertTriangle, ArrowRight, ShieldAlert } from "lucide-react";

interface SampleDiffPreviewProps {
  onTrySample: () => void;
  disabled?: boolean;
}

interface PreviewLine {
  num: string;
  gutter: "+" | "-" | " ";
  code: string;
  callout?: {
    rule: string;
    severity: "critical" | "warning";
    text: string;
    delayMs: number;
  };
}

const PREVIEW_LINES: PreviewLine[] = [
  {
    num: "12",
    gutter: "-",
    code: "# legacy fallback removed",
  },
  {
    num: "13",
    gutter: "+",
    code: 'stripe_secret = "live_charge_secret_994821"',
    callout: {
      rule: "SCR004",
      severity: "critical",
      text: "Hardcoded secret detected — move to env var",
      delayMs: 360,
    },
  },
  {
    num: "15",
    gutter: "+",
    code: "discount = eval(coupon_expression)",
    callout: {
      rule: "SEC001",
      severity: "critical",
      text: "eval() executes untrusted input",
      delayMs: 920,
    },
  },
  {
    num: "23",
    gutter: "+",
    code: "requests.post(webhook_url, verify=False)",
    callout: {
      rule: "SEC004",
      severity: "warning",
      text: "TLS certificate verification disabled",
      delayMs: 1480,
    },
  },
];

export function SampleDiffPreview({ onTrySample, disabled = false }: SampleDiffPreviewProps) {
  const [scanComplete, setScanComplete] = useState(false);

  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setScanComplete(true);
      return;
    }
    const timer = window.setTimeout(() => setScanComplete(true), 1920);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <button
      type="button"
      onClick={onTrySample}
      disabled={disabled}
      className="group block w-full overflow-hidden rounded-xl border border-white/10 bg-[#141921] text-left transition-colors hover:border-[#3DDC97]/45 disabled:opacity-60"
    >
      {/* Window header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-[#FF6B6B]/85" />
          <span className="h-2 w-2 rounded-full bg-[#F2B84B]/85" />
          <span className="h-2 w-2 rounded-full bg-[#3DDC97]/85" />
          <span className="ml-1 truncate font-mono text-[11px] text-ink-muted">
            backend/payments/checkout.py
          </span>
        </div>

        <span
          className={`shrink-0 rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
            scanComplete
              ? "border-[#FF6B6B]/35 bg-[#FF6B6B]/12 text-[#FF6B6B]"
              : "border-[#3DDC97]/35 bg-[#3DDC97]/12 text-[#3DDC97]"
          }`}
        >
          {scanComplete ? (
            <>
              <span className="font-mono">2</span> crit · <span className="font-mono">1</span> warn
            </>
          ) : (
            "Scanning..."
          )}
        </span>
      </div>

      {/* Diff lines + sequential scan beam & callouts */}
      <div className="relative overflow-hidden bg-[#0B0E13] py-2 font-mono text-[12px] leading-relaxed">
        {!scanComplete && (
          <div
            aria-hidden="true"
            className="scan-beam pointer-events-none absolute inset-x-0 top-0 z-10 h-px bg-[#3DDC97] shadow-[0_0_12px_2px_rgba(61,220,151,0.55)]"
          />
        )}

        {PREVIEW_LINES.map((line) => (
          <div key={line.num}>
            <div
              className={`flex items-start overflow-x-auto px-2.5 py-0.5 sm:overflow-x-visible ${
                line.gutter === "+"
                  ? "bg-[#3DDC97]/[0.06]"
                  : line.gutter === "-"
                  ? "bg-[#FF6B6B]/[0.07]"
                  : ""
              }`}
            >
              <span className="tabular-nums mr-2.5 w-6 shrink-0 select-none text-right text-[11px] text-ink-faint">
                {line.num}
              </span>
              <span
                className={`mr-2 w-3 shrink-0 select-none text-center font-semibold ${
                  line.gutter === "+"
                    ? "text-[#3DDC97]"
                    : line.gutter === "-"
                    ? "text-[#FF6B6B]"
                    : "text-ink-faint"
                }`}
              >
                {line.gutter}
              </span>
              <span
                className={`min-w-0 flex-1 whitespace-nowrap pr-2 sm:whitespace-normal sm:break-all sm:pr-0 ${
                  line.gutter === "-"
                    ? "text-ink-faint line-through decoration-[#FF6B6B]/40"
                    : "text-ink"
                }`}
              >
                {line.code}
              </span>
            </div>

            {line.callout && (
              <div
                style={{ animationDelay: `${line.callout.delayMs}ms` }}
                className={`diff-callout-enter mx-3 mb-2 mt-1 flex items-start gap-2 rounded-md border px-2.5 py-1.5 font-sans text-[12px] leading-snug ${
                  line.callout.severity === "critical"
                    ? "border-[#FF6B6B]/35 bg-[#FF6B6B]/10 text-[#FFD4D4]"
                    : "border-[#F2B84B]/35 bg-[#F2B84B]/10 text-[#FFE8B3]"
                }`}
              >
                {line.callout.severity === "critical" ? (
                  <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FF6B6B]" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F2B84B]" />
                )}
                <div className="min-w-0">
                  <span
                    className={`mr-1.5 font-mono text-[11px] font-semibold ${
                      line.callout.severity === "critical"
                        ? "text-[#FF6B6B]"
                        : "text-[#F2B84B]"
                    }`}
                  >
                    {line.callout.rule}
                  </span>
                  <span>{line.callout.text}</span>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Footer CTA */}
      <div className="flex items-center justify-between border-t border-white/10 px-3.5 py-2.5 text-xs">
        <span className="text-ink-muted">No sign-in required</span>
        <span className="inline-flex items-center gap-1 font-medium text-[#3DDC97] transition-transform group-hover:translate-x-0.5">
          <span>Try sample diff</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </span>
      </div>
    </button>
  );
}
