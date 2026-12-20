import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import gsap from "gsap";
import "./StrokeText.css";

function isReducedMotion() {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export default function StrokeText({
  text = "",
  fontSize = 26,
  fontWeight = 700,
  letterSpacing = -0.5,
  fontFamily = '"Space Grotesk", ui-sans-serif, system-ui, sans-serif',
  strokeColor = "#34d399",
  fillColor = "#e6ebf2",
  strokeWidth = 1.25,
  duration = 0.9,
  fillMode = "wipe",
  trigger = "mount",
  hoverRedraw = true,
  className = "",
}) {
  const reactId = useId();
  const clipId = `stroke-text-clip-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const strokeRef = useRef(null);
  const fillRef = useRef(null);
  const wipeRectRef = useRef(null);
  const timelineRef = useRef(null);
  const hasPlayedRef = useRef(false);

  const [box, setBox] = useState(() => ({
    width: Math.max(80, Math.ceil(text.length * fontSize * 0.62) + 8),
    height: Math.ceil(fontSize * 1.32),
  }));

  // Measure once per typography change instead of looping getBBox on re-renders
  const measureText = useCallback(() => {
    const el = strokeRef.current;
    if (!el || typeof el.getBBox !== "function") return;
    try {
      const bbox = el.getBBox();
      if (bbox.width > 0 && bbox.height > 0) {
        const padX = Math.max(3, Math.ceil(strokeWidth * 2));
        const padY = 4;
        const nextWidth = Math.ceil(bbox.width + padX * 2);
        const nextHeight = Math.ceil(Math.max(fontSize * 1.28, bbox.height + padY * 2));
        setBox((prev) =>
          Math.abs(prev.width - nextWidth) > 1 || Math.abs(prev.height - nextHeight) > 1
            ? { width: nextWidth, height: nextHeight }
            : prev
        );
      }
    } catch {
      // Ignore measurement errors before SVG attaches to layout tree
    }
  }, [fontSize, strokeWidth]);

  useLayoutEffect(() => {
    measureText();
    let cancelled = false;
    if (document.fonts && typeof document.fonts.ready?.then === "function") {
      document.fonts.ready.then(() => {
        if (!cancelled) measureText();
      });
    }
    return () => {
      cancelled = true;
    };
  }, [text, fontSize, fontWeight, letterSpacing, fontFamily, measureText]);

  const playAnimation = useCallback(() => {
    const strokeEl = strokeRef.current;
    const fillEl = fillRef.current;
    const wipeRect = wipeRectRef.current;
    if (!strokeEl) return;

    timelineRef.current?.kill();

    const dashLength = Math.max(360, box.width * 2.4 + text.length * 16);

    if (isReducedMotion()) {
      gsap.set(strokeEl, { strokeDasharray: dashLength, strokeDashoffset: 0, opacity: 0 });
      if (fillEl) gsap.set(fillEl, { opacity: fillMode === "none" ? 0 : 1 });
      if (wipeRect) gsap.set(wipeRect, { attr: { width: box.width } });
      return;
    }

    const tl = gsap.timeline();
    timelineRef.current = tl;

    gsap.set(strokeEl, {
      strokeDasharray: dashLength,
      strokeDashoffset: dashLength,
      opacity: 1,
    });

    if (fillMode === "wipe" && wipeRect) {
      gsap.set(wipeRect, { attr: { width: 0 } });
      if (fillEl) gsap.set(fillEl, { opacity: 1 });
    } else if (fillMode === "fade" && fillEl) {
      gsap.set(fillEl, { opacity: 0 });
    } else if (fillEl) {
      gsap.set(fillEl, { opacity: 0 });
    }

    tl.to(strokeEl, {
      strokeDashoffset: 0,
      duration,
      ease: "power3.out",
    });

    if (fillMode === "wipe" && wipeRect) {
      tl.to(
        wipeRect,
        {
          attr: { width: box.width },
          duration: Math.max(0.45, duration * 0.62),
          ease: "power2.inOut",
        },
        duration * 0.36
      );
      tl.to(
        strokeEl,
        {
          opacity: 0.22,
          duration: 0.32,
          ease: "power1.out",
        },
        duration * 0.78
      );
    } else if (fillMode === "fade" && fillEl) {
      tl.to(
        fillEl,
        {
          opacity: 1,
          duration: 0.45,
          ease: "power2.out",
        },
        duration * 0.55
      );
    }
  }, [box.width, duration, fillMode, text.length]);

  useEffect(() => {
    if (trigger === "mount" && !hasPlayedRef.current) {
      hasPlayedRef.current = true;
      playAnimation();
    } else if (trigger !== "mount" && isReducedMotion()) {
      playAnimation();
    }
    return () => {
      timelineRef.current?.kill();
    };
  }, [trigger, playAnimation]);

  const handleMouseEnter = () => {
    if (hoverRedraw || trigger === "hover") {
      playAnimation();
    }
  };

  const baselineY = Math.round(fontSize * 0.96);

  return (
    <span
      className={`stroke-text ${className}`}
      onMouseEnter={handleMouseEnter}
      aria-label={text}
    >
      <svg
        className="stroke-text__svg"
        width={box.width}
        height={box.height}
        viewBox={`0 0 ${box.width} ${box.height}`}
        role="img"
        aria-hidden="true"
      >
        {fillMode === "wipe" && (
          <defs>
            <clipPath id={clipId}>
              <rect ref={wipeRectRef} x="0" y="0" width={box.width} height={box.height} />
            </clipPath>
          </defs>
        )}

        {/* Crisp fill layer (clipped for wipe mode) */}
        {fillMode !== "none" && (
          <text
            ref={fillRef}
            x="2"
            y={baselineY}
            fill={fillColor}
            fontFamily={fontFamily}
            fontSize={fontSize}
            fontWeight={fontWeight}
            letterSpacing={letterSpacing}
            clipPath={fillMode === "wipe" ? `url(#${clipId})` : undefined}
          >
            {text}
          </text>
        )}

        {/* Animated SVG stroke outline layer */}
        <text
          ref={strokeRef}
          x="2"
          y={baselineY}
          fill="none"
          stroke={strokeColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          fontFamily={fontFamily}
          fontSize={fontSize}
          fontWeight={fontWeight}
          letterSpacing={letterSpacing}
        >
          {text}
        </text>
      </svg>
    </span>
  );
}
