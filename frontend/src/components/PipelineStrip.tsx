import { ArrowRight, Gauge, GitPullRequest, ShieldCheck, Sparkles } from "lucide-react";

const PIPELINE_STEPS = [
  {
    index: "01",
    label: "PR Diff",
    detail: "GitHub URL or raw patch",
    icon: GitPullRequest,
    accentClass: "border-[#3DDC97]/35 bg-[#3DDC97]/12 text-[#3DDC97]",
  },
  {
    index: "02",
    label: "AST Lint",
    detail: "Secrets, security & policy",
    icon: ShieldCheck,
    accentClass: "border-[#3DDC97]/30 bg-[#3DDC97]/10 text-[#66E4AC]",
  },
  {
    index: "03",
    label: "IssueSniper Score",
    detail: "0–100 contributor fit",
    icon: Gauge,
    accentClass: "border-[#F2B84B]/35 bg-[#F2B84B]/12 text-[#F2B84B]",
  },
  {
    index: "04",
    label: "Gemini Briefing",
    detail: "5-bullet repo cheat sheet",
    icon: Sparkles,
    accentClass: "border-white/15 bg-white/[0.06] text-ink",
  },
];

export function PipelineStrip() {
  return (
    <div
      aria-label="PullLint analysis pipeline"
      className="rounded-xl border border-white/10 bg-[#141921] p-4 sm:p-5"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[11px] font-medium uppercase tracking-wider text-ink-muted">
          Workflow Pipeline
        </span>
        <span className="font-mono text-[11px] text-[#3DDC97]">
          Review to first PR
        </span>
      </div>

      <ol className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        {PIPELINE_STEPS.map((step, idx) => {
          const Icon = step.icon;
          return (
            <li key={step.index} className="relative flex min-w-0 items-stretch">
              <div className="flex w-full items-start gap-3 rounded-lg border border-white/10 bg-[#0E1116] px-3.5 py-3">
                <span
                  className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border ${step.accentClass}`}
                >
                  <Icon className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-baseline gap-1.5">
                    <span className="font-mono text-[11px] font-medium text-ink-faint">
                      {step.index}
                    </span>
                    <span className="font-display text-[13px] font-semibold leading-snug text-ink">
                      {step.label}
                    </span>
                  </div>
                  <p className="text-xs leading-snug text-ink-muted">{step.detail}</p>
                </div>
              </div>
              {idx < PIPELINE_STEPS.length - 1 && (
                <ArrowRight
                  aria-hidden="true"
                  className="pointer-events-none absolute -right-2.5 top-1/2 z-10 hidden h-3.5 w-3.5 -translate-y-1/2 rounded-full bg-[#141921] text-ink-faint lg:block"
                />
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
