import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw, RefreshCw } from "lucide-react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  resetCount: number;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    error: null,
    resetCount: 0,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("PullLint unhandled render error:", error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleResetToReview = () => {
    try {
      window.localStorage.removeItem("pulllint:history-open");
      if (window.location.pathname !== "/" || window.location.search) {
        window.history.replaceState({}, "", "/");
      }
    } catch {
      // Ignore storage/history failures.
    }
    this.setState((prev) => ({
      hasError: false,
      error: null,
      resetCount: prev.resetCount + 1,
    }));
  };

  render() {
    if (this.state.hasError) {
      const message =
        this.state.error?.message?.trim() ||
        "An unexpected error occurred while rendering this view.";

      return (
        <div className="flex min-h-screen items-center justify-center bg-[#0E1116] px-4 text-[#EDF1F5]">
          <div
            role="alert"
            className="w-full max-w-md rounded-xl border border-white/10 bg-[#141921] p-6 shadow-2xl"
          >
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#FF6B6B]/35 bg-[#FF6B6B]/12 text-[#FF6B6B]">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <div className="min-w-0 space-y-1">
                <h1 className="font-display text-lg font-bold tracking-tight text-[#EDF1F5]">
                  Something went wrong
                </h1>
                <p className="text-xs leading-relaxed text-[#A6B2C2]">
                  PullLint hit an unexpected interface error. Reload the page or reset back to the
                  Review workspace.
                </p>
              </div>
            </div>

            <div className="mt-4 overflow-x-auto rounded-lg border border-white/10 bg-[#0B0E13] px-3 py-2.5 font-mono text-xs text-[#FFD4D4]">
              {message}
            </div>

            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={this.handleResetToReview}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#3DDC97] px-3.5 py-2 text-xs font-semibold text-[#0A1410] transition-colors hover:bg-[#52E3A4]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset to Review</span>
              </button>
              <button
                type="button"
                onClick={this.handleReload}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#181E27] px-3.5 py-2 text-xs font-medium text-[#EDF1F5] transition-colors hover:border-[#3DDC97]/45"
              >
                <RefreshCw className="h-3.5 w-3.5 text-[#3DDC97]" />
                <span>Reload</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return <Fragment key={this.state.resetCount}>{this.props.children}</Fragment>;
  }
}
