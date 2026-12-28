import { lazy, Suspense, useEffect, useState } from "react";

const LazyDotGrid = lazy(() => import("./DotGrid"));

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const TOUCH_DEVICE_QUERY = "(hover: none), (pointer: coarse)";

function shouldUseStaticDots(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return (
    window.matchMedia(REDUCED_MOTION_QUERY).matches ||
    window.matchMedia(TOUCH_DEVICE_QUERY).matches
  );
}

function StaticDotLayer() {
  return <div className="hero-dot-grid-static h-full w-full" />;
}

export function HeroDotGrid() {
  const [useStatic, setUseStatic] = useState<boolean>(() => shouldUseStaticDots());

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;

    const motionMql = window.matchMedia(REDUCED_MOTION_QUERY);
    const touchMql = window.matchMedia(TOUCH_DEVICE_QUERY);

    const handleChange = () => {
      setUseStatic(motionMql.matches || touchMql.matches);
    };

    handleChange();
    motionMql.addEventListener("change", handleChange);
    touchMql.addEventListener("change", handleChange);

    return () => {
      motionMql.removeEventListener("change", handleChange);
      touchMql.removeEventListener("change", handleChange);
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="hero-dot-grid-mask pointer-events-none absolute inset-0 z-0 select-none overflow-hidden"
    >
      {useStatic ? (
        <StaticDotLayer />
      ) : (
        <Suspense fallback={<StaticDotLayer />}>
          <LazyDotGrid
            dotSize={2}
            gap={28}
            baseColor="#2A313C"
            activeRgb="61, 220, 151"
            activeMaxAlpha={0.7}
            proximity={128}
            maxDpr={1.5}
          />
        </Suspense>
      )}
    </div>
  );
}
