import { useEffect, useMemo, useRef, useState } from "react";

export type GlyphLotteryDirection = "center" | "start" | "end";

interface GlyphLotteryProps {
  text: string;
  accentColor?: string;
  direction?: GlyphLotteryDirection;
  className?: string;
  charset?: string;
}

const DEFAULT_CHARSET = "01#/_*+%:=?@$";
const SPIN_BASE_MS = 210;
const SPREAD_MS = 520;
const FLASH_MS = 260;
const GLYPH_STEP_MS = 40;
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

function hashSeed(index: number, step: number, charsetLength: number): number {
  const n = Math.abs(Math.imul(index + 1, 2654435761) ^ Math.imul(step + 3, 1597334677));
  return n % charsetLength;
}

interface WordToken {
  word: string;
  startIndex: number;
  trailingSpace: boolean;
}

function tokenizeWords(text: string): WordToken[] {
  const tokens: WordToken[] = [];
  let cursor = 0;
  const parts = text.split(" ");
  for (let p = 0; p < parts.length; p += 1) {
    const word = parts[p];
    tokens.push({
      word,
      startIndex: cursor,
      trailingSpace: p < parts.length - 1,
    });
    cursor += word.length + (p < parts.length - 1 ? 1 : 0);
  }
  return tokens;
}

export function GlyphLottery({
  text,
  accentColor = "#57ffc1",
  direction = "center",
  className = "",
  charset = DEFAULT_CHARSET,
}: GlyphLotteryProps) {
  const [settled, setSettled] = useState<boolean>(() => prefersReducedMotion());
  const [elapsedMs, setElapsedMs] = useState<number>(0);

  const completedKeyRef = useRef<string | null>(null);
  const lastUpdateRef = useRef<number>(0);

  const lockTimes = useMemo(() => {
    const len = text.length;
    const mid = (len - 1) / 2;
    const denom = Math.max(1, direction === "center" ? mid : len - 1);

    return Array.from({ length: len }, (_item, i) => {
      let dist = 0;
      if (direction === "center") {
        dist = Math.abs(i - mid) / denom;
      } else if (direction === "start") {
        dist = i / denom;
      } else {
        dist = (len - 1 - i) / denom;
      }
      // Subtle deterministic offset per character so lock-in feels organic, like a slot reel
      const jitter = ((i * 37) % 5) * 14;
      return SPIN_BASE_MS + dist * SPREAD_MS + jitter;
    });
  }, [direction, text]);

  const totalDuration = useMemo(() => {
    if (lockTimes.length === 0) return 0;
    return Math.max(...lockTimes) + FLASH_MS;
  }, [lockTimes]);

  const wordTokens = useMemo(() => tokenizeWords(text), [text]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const motionMql =
      typeof window.matchMedia === "function"
        ? window.matchMedia(REDUCED_MOTION_QUERY)
        : null;

    const playKey = `${text}|${direction}`;
    if (motionMql?.matches || text.length === 0) {
      completedKeyRef.current = playKey;
      setSettled(true);
      return;
    }

    if (completedKeyRef.current === playKey) {
      return;
    }

    let rafId: number | null = null;
    let cancelled = false;
    const startTime = performance.now();
    lastUpdateRef.current = 0;
    setSettled(false);
    setElapsedMs(0);

    const stop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const onMotionChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        cancelled = true;
        stop();
        completedKeyRef.current = playKey;
        setSettled(true);
      }
    };
    motionMql?.addEventListener("change", onMotionChange);

    const tick = (now: number) => {
      if (cancelled) return;
      const elapsed = now - startTime;

      if (elapsed >= totalDuration) {
        completedKeyRef.current = playKey;
        setElapsedMs(totalDuration);
        setSettled(true);
        rafId = null;
        return;
      }

      if (elapsed - lastUpdateRef.current >= 32) {
        lastUpdateRef.current = elapsed;
        setElapsedMs(elapsed);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      stop();
      motionMql?.removeEventListener("change", onMotionChange);
    };
  }, [direction, text, totalDuration]);

  if (settled) {
    return <span className={className}>{text}</span>;
  }

  const safeCharset = charset.length > 0 ? charset : DEFAULT_CHARSET;

  return (
    <span className={`inline ${className}`}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">
        {wordTokens.map((token, tIdx) => (
          <span key={tIdx}>
            <span className="inline-block whitespace-nowrap">
              {Array.from(token.word).map((targetChar, offset) => {
                const charIndex = token.startIndex + offset;
                const lockAt = lockTimes[charIndex] ?? 0;

                if (elapsedMs < lockAt) {
                  const step = Math.floor((elapsedMs + charIndex * 17) / GLYPH_STEP_MS);
                  const glyph = safeCharset[hashSeed(charIndex, step, safeCharset.length)];
                  return (
                    <span key={offset} className="relative inline-block align-baseline">
                      <span className="invisible">{targetChar}</span>
                      <span
                        className="absolute inset-0 flex items-center justify-center font-mono text-[0.84em] font-semibold leading-none opacity-80"
                        style={{ color: accentColor }}
                      >
                        {glyph}
                      </span>
                    </span>
                  );
                }

                const flashElapsed = elapsedMs - lockAt;
                if (flashElapsed < FLASH_MS) {
                  const intensity = Math.max(0, 1 - flashElapsed / FLASH_MS);
                  return (
                    <span key={offset} className="relative inline-block align-baseline">
                      <span>{targetChar}</span>
                      <span
                        className="pointer-events-none absolute inset-0"
                        style={{
                          color: accentColor,
                          opacity: intensity,
                        }}
                      >
                        {targetChar}
                      </span>
                    </span>
                  );
                }

                return <span key={offset}>{targetChar}</span>;
              })}
            </span>
            {token.trailingSpace && " "}
          </span>
        ))}
      </span>
    </span>
  );
}
