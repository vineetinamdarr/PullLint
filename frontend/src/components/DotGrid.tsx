import { useEffect, useRef } from "react";

interface DotGridProps {
  dotSize?: number;
  gap?: number;
  baseColor?: string;
  activeRgb?: string;
  activeMaxAlpha?: number;
  proximity?: number;
  maxDpr?: number;
}

interface Dot {
  ox: number;
  oy: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  mix: number;
}

interface Ripple {
  x: number;
  y: number;
  radius: number;
  speed: number;
  maxRadius: number;
  bandWidth: number;
  strength: number;
}

const INTERACTIVE_SELECTOR =
  'button, a, input, textarea, select, label, [role="button"], [role="tab"], [contenteditable="true"]';

const MAX_RIPPLES = 4;
const SPRING_K = 0.085;
const DAMPING = 0.8;
const MIX_DECAY = 0.9;

export default function DotGrid({
  dotSize = 2,
  gap = 28,
  baseColor = "#2A313C",
  activeRgb = "61, 220, 151",
  activeMaxAlpha = 0.7,
  proximity = 128,
  maxDpr = 1.5,
}: DotGridProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    const baseRadius = dotSize / 2;
    let width = 0;
    let height = 0;
    let dots: Dot[] = [];
    let ripples: Ripple[] = [];

    let pointerX = -9999;
    let pointerY = -9999;
    let pointerInside = false;

    let isVisibleInViewport = true;
    let isTabVisible = document.visibilityState !== "hidden";
    let rafId: number | null = null;
    let lastTime = 0;

    const drawStaticFrame = () => {
      if (width <= 0 || height <= 0) return;
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = baseColor;
      ctx.beginPath();
      for (let i = 0; i < dots.length; i += 1) {
        const d = dots[i];
        ctx.moveTo(d.ox + baseRadius, d.oy);
        ctx.arc(d.ox, d.oy, baseRadius, 0, Math.PI * 2);
      }
      ctx.fill();
    };

    const rebuildGrid = (nextWidth: number, nextHeight: number) => {
      const w = Math.max(0, Math.floor(nextWidth));
      const h = Math.max(0, Math.floor(nextHeight));
      if (w === 0 || h === 0) return;

      width = w;
      height = h;
      const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const offsetX = gap / 2;
      const offsetY = gap / 2;
      const cols = Math.ceil((width - offsetX) / gap) + 1;
      const rows = Math.ceil((height - offsetY) / gap) + 1;

      const nextDots: Dot[] = [];
      for (let r = 0; r < rows; r += 1) {
        const oy = offsetY + r * gap;
        if (oy > height + gap) continue;
        for (let c = 0; c < cols; c += 1) {
          const ox = offsetX + c * gap;
          if (ox > width + gap) continue;
          nextDots.push({ ox, oy, x: ox, y: oy, vx: 0, vy: 0, mix: 0 });
        }
      }
      dots = nextDots;
      drawStaticFrame();
    };

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      lastTime = 0;
    };

    const tick = (now: number) => {
      rafId = null;
      if (!isVisibleInViewport || !isTabVisible) {
        lastTime = 0;
        return;
      }

      const dt = lastTime > 0 ? Math.min((now - lastTime) / 16.6667, 2.2) : 1;
      lastTime = now;

      // Advance active click ripples
      for (let rIdx = ripples.length - 1; rIdx >= 0; rIdx -= 1) {
        const rip = ripples[rIdx];
        rip.radius += rip.speed * dt;
        if (rip.radius > rip.maxRadius + rip.bandWidth) {
          ripples.splice(rIdx, 1);
        }
      }

      ctx.clearRect(0, 0, width, height);

      // Batch all base dots in a single fill call (#2A313C at full opacity; radial mask handles fade)
      ctx.fillStyle = baseColor;
      ctx.beginPath();

      const proxSq = proximity * proximity;
      const activeIndices: number[] = [];
      let needsAnotherFrame = ripples.length > 0;

      for (let i = 0; i < dots.length; i += 1) {
        const d = dots[i];
        let targetMix = 0;

        // Gentle cursor reaction (repulsion + mint highlight)
        if (pointerInside) {
          const dx = d.ox - pointerX;
          const dy = d.oy - pointerY;
          const distSq = dx * dx + dy * dy;
          if (distSq < proxSq) {
            const dist = Math.sqrt(distSq) || 0.001;
            const falloff = 1 - dist / proximity;
            const push = falloff * falloff * 1.15 * dt;
            d.vx += (dx / dist) * push;
            d.vy += (dy / dist) * push;
            targetMix = Math.max(targetMix, falloff);
            needsAnotherFrame = true;
          }
        }

        // Subtle click ripple wave
        for (let rIdx = 0; rIdx < ripples.length; rIdx += 1) {
          const rip = ripples[rIdx];
          const rdx = d.ox - rip.x;
          const rdy = d.oy - rip.y;
          const rDist = Math.sqrt(rdx * rdx + rdy * rdy) || 0.001;
          const waveDelta = Math.abs(rDist - rip.radius);
          if (waveDelta < rip.bandWidth) {
            const progress = rip.radius / rip.maxRadius;
            const fade = Math.max(0, 1 - progress);
            const bandFalloff = 1 - waveDelta / rip.bandWidth;
            const impulse = bandFalloff * fade * rip.strength * dt;
            d.vx += (rdx / rDist) * impulse;
            d.vy += (rdy / rDist) * impulse;
            targetMix = Math.max(targetMix, bandFalloff * fade * 0.9);
          }
        }

        // Spring return to home position
        d.vx += (d.ox - d.x) * SPRING_K * dt;
        d.vy += (d.oy - d.y) * SPRING_K * dt;
        const damp = Math.pow(DAMPING, dt);
        d.vx *= damp;
        d.vy *= damp;
        d.x += d.vx * dt;
        d.y += d.vy * dt;

        // Snap cleanly to rest so the animation loop can sleep when idle
        if (
          Math.abs(d.x - d.ox) < 0.04 &&
          Math.abs(d.y - d.oy) < 0.04 &&
          Math.abs(d.vx) < 0.04 &&
          Math.abs(d.vy) < 0.04
        ) {
          d.x = d.ox;
          d.y = d.oy;
          d.vx = 0;
          d.vy = 0;
        } else {
          needsAnotherFrame = true;
        }

        if (targetMix > d.mix) {
          d.mix = targetMix;
        } else {
          d.mix *= Math.pow(MIX_DECAY, dt);
          if (d.mix < 0.01) {
            d.mix = 0;
          }
        }

        if (d.mix > 0) {
          activeIndices.push(i);
          needsAnotherFrame = true;
        } else {
          ctx.moveTo(d.x + baseRadius, d.y);
          ctx.arc(d.x, d.y, baseRadius, 0, Math.PI * 2);
        }
      }

      ctx.fill();

      // Draw active mint dots (~70% alpha peak) with subtle expansion
      for (let k = 0; k < activeIndices.length; k += 1) {
        const d = dots[activeIndices[k]];
        const r = baseRadius + d.mix * 0.65;
        ctx.fillStyle = baseColor;
        ctx.beginPath();
        ctx.arc(d.x, d.y, baseRadius, 0, Math.PI * 2);
        ctx.fill();

        const alpha = Math.min(1, d.mix * activeMaxAlpha);
        ctx.fillStyle = `rgba(${activeRgb}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(d.x, d.y, r, 0, Math.PI * 2);
        ctx.fill();
      }

      if (needsAnotherFrame) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        lastTime = 0;
      }
    };

    const scheduleFrame = () => {
      if (rafId !== null || !isVisibleInViewport || !isTabVisible) return;
      rafId = window.requestAnimationFrame(tick);
    };

    const updatePointerFromEvent = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      if (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      ) {
        pointerX = clientX - rect.left;
        pointerY = clientY - rect.top;
        pointerInside = true;
        scheduleFrame();
      } else if (pointerInside) {
        pointerInside = false;
        scheduleFrame();
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      updatePointerFromEvent(event.clientX, event.clientY);
    };

    const onPointerLeave = () => {
      if (pointerInside) {
        pointerInside = false;
        scheduleFrame();
      }
    };

    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(INTERACTIVE_SELECTOR)) {
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      ) {
        return;
      }
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      ripples.push({
        x,
        y,
        radius: 0,
        speed: 4.8,
        maxRadius: 210,
        bandWidth: 42,
        strength: 0.72,
      });
      if (ripples.length > MAX_RIPPLES) {
        ripples.shift();
      }
      scheduleFrame();
    };

    const onVisibilityChange = () => {
      isTabVisible = document.visibilityState !== "hidden";
      if (!isTabVisible) {
        stopLoop();
      } else if (isVisibleInViewport && (pointerInside || ripples.length > 0)) {
        scheduleFrame();
      }
    };

    const parent = canvas.parentElement ?? canvas;
    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      rebuildGrid(entry.contentRect.width, entry.contentRect.height);
    });
    resizeObserver.observe(parent);

    // Initial measurement
    const initialRect = parent.getBoundingClientRect();
    rebuildGrid(initialRect.width, initialRect.height);

    const intersectionObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        isVisibleInViewport = Boolean(entry?.isIntersecting);
        if (!isVisibleInViewport) {
          stopLoop();
        } else if (isTabVisible && (pointerInside || ripples.length > 0)) {
          scheduleFrame();
        }
      },
      { threshold: 0 }
    );
    intersectionObserver.observe(parent);

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerleave", onPointerLeave);
    window.addEventListener("blur", onPointerLeave);
    window.addEventListener("click", onClick);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      stopLoop();
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("blur", onPointerLeave);
      window.removeEventListener("click", onClick);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [activeMaxAlpha, activeRgb, baseColor, dotSize, gap, maxDpr, proximity]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none block h-full w-full select-none"
    />
  );
}
