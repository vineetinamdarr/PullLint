import { ArrowRight, Gauge, GitPullRequest, ShieldCheck, Sparkles } from "lucide-react";

const PIPELINE_STEPS = [
  {
    index: "01",
    label: "PR Diff",
    detail: "GitHub URL or raw patch",
    icon: GitPullRequest,
    accentClass: "text-emerald-400 border-emerald-500/30 bg-emerald-500/10",
  },
  {
    index: "02",
    label: "AST Lint",
    detail: "SCR · SEC · AST · policy",
    icon: ShieldCheck,
    accentClass: "text-teal-300 border-teal-500/30 bg-teal-500/10",
  },
  {
    index: "03",
    label: "IssueSniper Score",
    detail: "0–100 GSoC fit dial",
    icon: Gauge,
    accentClass: "text-cyan-300 border-cyan-500/30 bg-cyan-500/10",
  },
  {
    index: "04",
    label: "Gemini Briefing",
    detail: "5-bullet repo cheat sheet",
    icon: Sparkles,
    accentClass: "text-sky-300 border-sky-500/30 bg-sky-500/10",
  },
];

export function PipelineStrip() {
  return (
    <div
      aria-label="PullLint analysis pipeline"
      className="rounded-xl border border-white/10 bg-[#0b1015]/90 p-3.5 backdrop-blur-md sm:px-5 sm:py-4"
    >
      <div className="mb-2.5 flex items-center justify-between">
        <span className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
          End-to-End Pipeline
        </span>
        <span className="font-mono text-[10px] text-emerald-400/80">
          Review → Sniper → Brief
        </span>
      </div>

      <ol className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-1.5">
        {PIPELINE_STEPS.map((step, idx) => {
          const Icon = step.icon;
          return (
            <li key={step.index} className="flex min-w-0 flex-1 items-center gap-1.5">
              <div className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg border border-white/[0.08] bg-[#06090d]/90 px-3 py-2.5">
                <span
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${step.accentClass}`}
                >
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[9px] text-ink-faint">{step.index}</span>
                    <span className="truncate font-display text-xs font-semibold text-ink">
                      {step.label}
                    </span>
                  </div>
                  <div className="truncate font-mono text-[10px] text-ink-faint">
                    {step.detail}
                  </div>
                </div>
              </div>
              {idx < PIPELINE_STEPS.length - 1 && (
                <ArrowRight
                  aria-hidden="true"
                  className="hidden h-3.5 w-3.5 shrink-0 text-ink-faint/60 sm:block"
                />
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
