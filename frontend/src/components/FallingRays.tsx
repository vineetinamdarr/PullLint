import { type CSSProperties, useEffect, useRef } from "react";

export interface FallingRaysProps {
  rayWidth?: number;
  motionBlur?: number;
  stagger?: number;
  color1?: string;
  color2?: string;
  className?: string;
  style?: CSSProperties;
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

interface Point {
  x: number;
  y: number;
}

interface RayGeometry {
  spread: number; // -1..1 (signed distance from center)
  absSpread: number; // 0..1
  points: Point[];
  phaseA: number;
  phaseB: number;
  speed: number;
  widthScale: number;
}

const RAY_COUNT = 24;
const CURVE_SEGMENTS = 56;
const PULSE_TRAIL_STEPS = 18;

function parseHexColor(hex: string, fallback: Rgb): Rgb {
  const cleaned = hex.trim().replace(/^#/, "");
  if (cleaned.length === 3) {
    const r = parseInt(cleaned[0] + cleaned[0], 16);
    const g = parseInt(cleaned[1] + cleaned[1], 16);
    const b = parseInt(cleaned[2] + cleaned[2], 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return { r, g, b };
    }
  } else if (cleaned.length === 6) {
    const r = parseInt(cleaned.slice(0, 2), 16);
    const g = parseInt(cleaned.slice(2, 4), 16);
    const b = parseInt(cleaned.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return { r, g, b };
    }
  }
  return fallback;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function mixRgb(c1: Rgb, c2: Rgb, t: number): Rgb {
  const k = clamp(t, 0, 1);
  return {
    r: Math.round(lerp(c1.r, c2.r, k)),
    g: Math.round(lerp(c1.g, c2.g, k)),
    b: Math.round(lerp(c1.b, c2.b, k)),
  };
}

function rgba(c: Rgb, alpha: number): string {
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

function cubicBezier(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
    y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
  };
}

function buildRays(width: number, height: number, stagger: number): RayGeometry[] {
  const rays: RayGeometry[] = [];
  const count = RAY_COUNT;

  for (let i = 0; i < count; i += 1) {
    const linear = (i / (count - 1)) * 2 - 1; // -1..1
    const absLin = Math.abs(linear);
    const spread = Math.sign(linear) * Math.pow(absLin, 1.12);
    const absSpread = Math.abs(spread);

    // Fanning funnel/bell silhouette: narrow top stem flaring smoothly toward bottom edges
    const p0: Point = { x: width * (0.5 + spread * 0.085), y: -height * 0.04 };
    const p1: Point = { x: width * (0.5 + spread * 0.13), y: height * 0.28 };
    const p2: Point = { x: width * (0.5 + spread * 0.36), y: height * 0.64 };
    const p3: Point = { x: width * (0.5 + spread * 0.78), y: height * 1.06 };

    const points: Point[] = [];
    for (let s = 0; s <= CURVE_SEGMENTS; s += 1) {
      points.push(cubicBezier(p0, p1, p2, p3, s / CURVE_SEGMENTS));
    }

    // Golden-ratio distribution keeps adjacent pulses visually staggered without rigid stripes
    const hashA = ((i * 0.6180339887 + 0.17) % 1) * (1 + stagger * 3.2);
    const hashB = ((hashA + 0.5 + ((i % 3) - 1) * stagger * 0.4) % 1 + 1) % 1;
    const speed = 0.21 + (1 - absSpread) * 0.065 + ((i * 37) % 7) * 0.011;
    const widthScale = 0.8 + (1 - absSpread) * 0.45;

    rays.push({
      spread,
      absSpread,
      points,
      phaseA: hashA % 1,
      phaseB: hashB % 1,
      speed,
      widthScale,
    });
  }

  return rays;
}

function samplePoint(points: Point[], t: number): Point {
  const clamped = clamp(t, 0, 1);
  const f = clamped * (points.length - 1);
  const idx = Math.floor(f);
  const nextIdx = Math.min(points.length - 1, idx + 1);
  const frac = f - idx;
  return {
    x: lerp(points[idx].x, points[nextIdx].x, frac),
    y: lerp(points[idx].y, points[nextIdx].y, frac),
  };
}

export function FallingRays({
  rayWidth = 0.0065,
  motionBlur = 0.4,
  stagger = 0.125,
  color1 = "#0068ff",
  color2 = "#00ffba",
  className = "",
  style,
}: FallingRaysProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    const c1 = parseHexColor(color1, { r: 0, g: 104, b: 255 });
    const c2 = parseHexColor(color2, { r: 0, g: 255, b: 186 });
    const hotHead: Rgb = {
      r: Math.min(255, Math.round(lerp(c2.r, 255, 0.72))),
      g: Math.min(255, Math.round(lerp(c2.g, 255, 0.78))),
      b: Math.min(255, Math.round(lerp(c2.b, 255, 0.72))),
    };

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let width = 1;
    let height = 1;
    let rays: RayGeometry[] = [];
    let rafId = 0;
    let disposed = false;

    const trailLen = 0.14 + clamp(motionBlur, 0, 1) * 0.36;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, rect.width || window.innerWidth);
      height = Math.max(1, rect.height || window.innerHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      rays = buildRays(width, height, stagger);
    };

    const drawPulse = (
      ray: RayGeometry,
      headT: number,
      baseCoreWidth: number,
      bloomWidth: number
    ) => {
      const tailT = headT - trailLen;
      if (headT <= 0 || tailT >= 1) return;

      const visStart = Math.max(0, tailT);
      const visEnd = Math.min(1, headT);
      if (visEnd <= visStart) return;

      const steps = PULSE_TRAIL_STEPS;
      for (let k = 0; k < steps; k += 1) {
        const f0 = k / steps;
        const f1 = (k + 1) / steps;
        const t0 = lerp(visStart, visEnd, f0);
        const t1 = lerp(visStart, visEnd, f1);
        const pA = samplePoint(ray.points, t0);
        const pB = samplePoint(ray.points, t1);

        // Taper alpha steeply toward the tail and softly fade out past bottom edge
        const trailFade = Math.pow((t1 - tailT) / trailLen, 2.0);
        const edgeFade = Math.sin(clamp(t1, 0, 1) * Math.PI);
        const alphaBase = trailFade * (0.35 + 0.65 * edgeFade);
        const mixFactor = clamp(ray.absSpread * 0.58 + t1 * 0.58, 0, 1);
        const col = mixRgb(c1, c2, mixFactor);

        // Soft bloom pass
        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.strokeStyle = rgba(col, alphaBase * 0.16);
        ctx.lineWidth = bloomWidth * ray.widthScale * (0.55 + 0.65 * f1);
        ctx.stroke();

        // Crisp inner core pass
        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.strokeStyle = rgba(
          k >= steps - 3 ? mixRgb(col, hotHead, (f1 - 0.78) * 3.2) : col,
          alphaBase * 0.72
        );
        ctx.lineWidth = baseCoreWidth * ray.widthScale * (0.4 + 0.8 * f1);
        ctx.stroke();
      }

      // Bright leading spark head when inside viewport bounds
      if (headT > 0.01 && headT < 0.99) {
        const headPos = samplePoint(ray.points, headT);
        const headMix = clamp(ray.absSpread * 0.58 + headT * 0.58, 0, 1);
        const headCol = mixRgb(c1, c2, headMix);
        const sparkR = Math.max(4, bloomWidth * ray.widthScale * 1.15);
        const grad = ctx.createRadialGradient(
          headPos.x,
          headPos.y,
          0,
          headPos.x,
          headPos.y,
          sparkR
        );
        grad.addColorStop(0, rgba(hotHead, 0.78));
        grad.addColorStop(0.35, rgba(headCol, 0.34));
        grad.addColorStop(1, rgba(headCol, 0));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(headPos.x, headPos.y, sparkR, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const drawFrame = (timeSec: number) => {
      ctx.globalCompositeOperation = "source-over";
      ctx.clearRect(0, 0, width, height);

      // Subtle origin bloom at top center-band
      const haloR = Math.max(width * 0.36, 260);
      const topHalo = ctx.createRadialGradient(width * 0.5, -height * 0.04, 10, width * 0.5, 0, haloR);
      topHalo.addColorStop(0, rgba(c1, 0.16));
      topHalo.addColorStop(0.45, rgba(mixRgb(c1, c2, 0.38), 0.07));
      topHalo.addColorStop(1, "rgba(5, 7, 10, 0)");
      ctx.fillStyle = topHalo;
      ctx.fillRect(0, 0, width, height);

      // Soft bottom ambient wash in outer teal-emerald
      const botHalo = ctx.createRadialGradient(
        width * 0.5,
        height * 1.05,
        10,
        width * 0.5,
        height * 1.0,
        Math.max(width * 0.55, 360)
      );
      botHalo.addColorStop(0, rgba(c2, 0.075));
      botHalo.addColorStop(1, "rgba(5, 7, 10, 0)");
      ctx.fillStyle = botHalo;
      ctx.fillRect(0, 0, width, height);

      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      const bloomWidth = Math.max(4, width * rayWidth * 1.35);
      const baseCoreWidth = Math.max(1.15, width * rayWidth * 0.28);

      // 1. Ambient guide filaments showing the fanning curve silhouette
      for (const ray of rays) {
        const grad = ctx.createLinearGradient(0, 0, 0, height);
        const topCol = mixRgb(c1, c2, ray.absSpread * 0.42);
        const botCol = mixRgb(c1, c2, clamp(ray.absSpread * 0.55 + 0.55, 0, 1));
        const baseAlpha = 0.032 + (1 - ray.absSpread) * 0.048;

        grad.addColorStop(0, rgba(topCol, baseAlpha * 1.35));
        grad.addColorStop(0.55, rgba(mixRgb(topCol, botCol, 0.5), baseAlpha));
        grad.addColorStop(1, rgba(botCol, baseAlpha * 0.25));

        ctx.beginPath();
        ctx.moveTo(ray.points[0].x, ray.points[0].y);
        for (let i = 1; i < ray.points.length; i += 1) {
          ctx.lineTo(ray.points[i].x, ray.points[i].y);
        }
        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(0.85, baseCoreWidth * 0.58 * ray.widthScale);
        ctx.stroke();
      }

      // 2. Animated falling pulses + tapering comet trails
      const span = 1 + trailLen * 1.35;
      for (const ray of rays) {
        const progA = ((timeSec * ray.speed + ray.phaseA) % 1 + 1) % 1;
        const progB = ((timeSec * ray.speed * 0.92 + ray.phaseB) % 1 + 1) % 1;
        drawPulse(ray, progA * span - trailLen * 0.15, baseCoreWidth, bloomWidth);
        drawPulse(ray, progB * span - trailLen * 0.15, baseCoreWidth, bloomWidth);
      }

      ctx.globalCompositeOperation = "source-over";
    };

    resize();

    const startTime = performance.now();
    const staticTimeSec = 2.4;

    if (reducedMotion) {
      drawFrame(staticTimeSec);
    } else {
      const tick = (now: number) => {
        if (disposed) return;
        drawFrame((now - startTime) * 0.001);
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    }

    const onVisibilityChange = () => {
      if (reducedMotion) return;
      if (document.hidden) {
        cancelAnimationFrame(rafId);
      } else {
        cancelAnimationFrame(rafId);
        const resume = (now: number) => {
          if (disposed) return;
          drawFrame((now - startTime) * 0.001);
          rafId = requestAnimationFrame(resume);
        };
        rafId = requestAnimationFrame(resume);
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        resize();
        if (reducedMotion) {
          drawFrame(staticTimeSec);
        }
      });
      ro.observe(canvas);
    } else {
      window.addEventListener("resize", resize);
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (ro) {
        ro.disconnect();
      } else {
        window.removeEventListener("resize", resize);
      }
    };
  }, [rayWidth, motionBlur, stagger, color1, color2]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`pointer-events-none h-full w-full select-none ${className}`}
      style={{
        backgroundColor: "transparent",
        width: "100%",
        height: "100%",
        ...style,
      }}
    />
  );
}

export default FallingRays;
