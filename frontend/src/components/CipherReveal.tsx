import { useEffect, useState } from "react";

const GLYPH_POOL = "!<>-_\\/[]{}—=+*^?#01ABCDEF";

interface CipherRevealProps {
  text: string;
  durationMs?: number;
  className?: string;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function CipherReveal({
  text,
  durationMs = 880,
  className = "",
}: CipherRevealProps) {
  const [rendered, setRendered] = useState(() =>
    prefersReducedMotion() ? text : ""
  );
  const [activeCutoff, setActiveCutoff] = useState(() =>
    prefersReducedMotion() ? text.length : 0
  );

  useEffect(() => {
    if (prefersReducedMotion()) {
      setRendered(text);
      setActiveCutoff(text.length);
      return;
    }

    let rafId = 0;
    const start = performance.now();
    const len = text.length;
    const stepMs = 36;
    let lastScrambleAt = -stepMs;

    const frame = (now: number) => {
      const elapsed = now - start;
      const progress = Math.min(1, elapsed / durationMs);
      // Slight ease-out so opening words snap fast and trailing words settle smoothly
      const eased = 1 - Math.pow(1 - progress, 2.2);
      const settledCount = Math.floor(eased * len);

      if (elapsed - lastScrambleAt >= stepMs || progress >= 1) {
        lastScrambleAt = elapsed;
        let next = "";
        for (let i = 0; i < len; i += 1) {
          const ch = text[i];
          if (i < settledCount || ch === " " || ch === "." || ch === "\n") {
            next += ch;
          } else {
            const idx = Math.floor(Math.random() * GLYPH_POOL.length);
            next += GLYPH_POOL[idx];
          }
        }
        setRendered(next);
        setActiveCutoff(settledCount);
      }

      if (progress < 1) {
        rafId = requestAnimationFrame(frame);
      } else {
        setRendered(text);
        setActiveCutoff(len);
      }
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [text, durationMs]);

  const displayText = rendered || text;
  const settledPart = displayText.slice(0, activeCutoff);
  const decodingEdge = displayText.slice(activeCutoff, activeCutoff + 3);
  const remainingPart = displayText.slice(activeCutoff + 3);

  return (
    <span className={className} aria-label={text}>
      <span aria-hidden="true">
        {settledPart}
        {activeCutoff < text.length && decodingEdge && (
          <span className="text-emerald-400/90">{decodingEdge}</span>
        )}
        {activeCutoff < text.length && (
          <span className="text-ink-muted/75">{remainingPart}</span>
        )}
      </span>
    </span>
  );
}
