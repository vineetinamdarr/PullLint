import { ArrowLeft, ExternalLink, FileText, Shield } from "lucide-react";

const GITHUB_REPO_URL = "https://github.com/vineetinamdarr/PullLint";
const GITHUB_ISSUES_URL = `${GITHUB_REPO_URL}/issues`;

interface LegalPageProps {
  page: "privacy" | "terms";
  onBack: () => void;
  onNavigate: (path: "/privacy" | "/terms") => void;
}

export function LegalPage({ page, onBack, onNavigate }: LegalPageProps) {
  const isPrivacy = page === "privacy";

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-8 sm:py-12">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted transition-colors hover:text-[#3DDC97]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to PullLint</span>
        </button>

        <div className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#141921] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => onNavigate("/privacy")}
            className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
              isPrivacy
                ? "bg-[#181E27] text-ink ring-1 ring-white/15"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            Privacy
          </button>
          <button
            type="button"
            onClick={() => onNavigate("/terms")}
            className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
              !isPrivacy
                ? "bg-[#181E27] text-ink ring-1 ring-white/15"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            Terms
          </button>
        </div>
      </div>

      <article className="rounded-xl border border-white/10 bg-[#141921] p-6 shadow-panel sm:p-8">
        <div className="flex items-center gap-2.5 border-b border-white/10 pb-5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#3DDC97]/30 bg-[#3DDC97]/10 text-[#3DDC97]">
            {isPrivacy ? <Shield className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
          </span>
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
              {isPrivacy ? "Privacy Policy" : "Terms of Use"}
            </h1>
            <p className="text-xs text-ink-faint">Last updated: December 29, 2026</p>
          </div>
        </div>

        {isPrivacy ? (
          <div className="mt-6 space-y-6 text-sm leading-relaxed text-ink-muted">
            <section className="space-y-2">
              <h2 className="font-display text-base font-semibold text-ink">
                When you sign in with GitHub
              </h2>
              <p>
                PullLint stores only the minimum data needed to run your workspace: your GitHub
                numeric user ID, username, avatar URL, and an encrypted GitHub OAuth access token
                (Fernet-encrypted at rest and never exposed in API responses). We use that token
                solely to call GitHub APIs on your behalf for IssueSniper watchlists, PR diffs, and
                repository file trees.
              </p>
              <p>
                Saved PR reviews, repository watchlists, tracked issues, status updates, and
                generated briefings are strictly scoped to your account ID and are never shared
                with other users.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="font-display text-base font-semibold text-ink">
                Anonymous usage &amp; local history
              </h2>
              <p>
                You can analyze pasted unified diffs, public GitHub PR URLs, and the sample diff
                without creating an account. Guest review history stays strictly in your browser&apos;s{" "}
                <code className="rounded bg-[#0E1116] px-1.5 py-0.5 font-mono text-xs text-ink">
                  localStorage
                </code>{" "}
                and is only uploaded to your account if you click the one-click claim button after
                signing in.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="font-display text-base font-semibold text-ink">
                Third-party APIs
              </h2>
              <ul className="list-disc space-y-1.5 pl-5">
                <li>
                  <strong className="font-medium text-ink">GitHub REST API:</strong> used to fetch
                  pull request diffs, repository policies (
                  <code className="rounded bg-[#0E1116] px-1 py-0.5 font-mono text-xs text-ink">
                    .pulllint.yml
                  </code>
                  ), open issues, linked PR timelines, recent merged PR review latency, and file
                  trees.
                </li>
                <li>
                  <strong className="font-medium text-ink">Gemini API (gemini-3.5-flash-lite):</strong>{" "}
                  used only when you click Briefing on a tracked issue. The issue title, issue body,
                  and a truncated list of repository file paths are sent to generate a 5-bullet
                  cheat sheet.
                </li>
              </ul>
            </section>

            <section className="space-y-2 border-t border-white/10 pt-5">
              <h2 className="font-display text-base font-semibold text-ink">
                Data deletion &amp; contact
              </h2>
              <p>
                You can delete individual saved reviews and watchlists directly in the app. To
                request full deletion of your PullLint account record and encrypted token, open an
                issue on the{" "}
                <a
                  href={GITHUB_ISSUES_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-[#3DDC97] underline-offset-4 hover:underline"
                >
                  <span>PullLint GitHub Issues page</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
                .
              </p>
            </section>
          </div>
        ) : (
          <div className="mt-6 space-y-6 text-sm leading-relaxed text-ink-muted">
            <section className="space-y-2">
              <h2 className="font-display text-base font-semibold text-ink">
                Provided &ldquo;as is&rdquo;
              </h2>
              <p>
                PullLint is provided &ldquo;as is&rdquo; without warranties of any kind. Static
                analysis rules, PR risk scores, GSoC-friendly issue scores, and AI-generated Gemini
                briefings are developer productivity aids—they can produce false positives or miss
                real vulnerabilities and are not a replacement for human code and security review.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="font-display text-base font-semibold text-ink">
                GitHub Terms &amp; acceptable use
              </h2>
              <p>
                You are responsible for complying with GitHub&apos;s Terms of Service and API rate
                limits when connecting your GitHub account, watching repositories, or fetching pull
                requests. Do not abuse the service to scrape repositories outside permitted limits.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="font-display text-base font-semibold text-ink">
                Do not submit confidential secrets
              </h2>
              <p>
                Avoid pasting live production credentials, private customer data, or secrets you are
                not authorized to share into raw diff reviews or public issue briefings. Rotate any
                real secret immediately if it appears in a pull request.
              </p>
            </section>

            <section className="space-y-2 border-t border-white/10 pt-5">
              <h2 className="font-display text-base font-semibold text-ink">Questions</h2>
              <p>
                Questions or bug reports can be submitted on the{" "}
                <a
                  href={GITHUB_ISSUES_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-[#3DDC97] underline-offset-4 hover:underline"
                >
                  <span>PullLint GitHub repository</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
                .
              </p>
            </section>
          </div>
        )}
      </article>
    </div>
  );
}
