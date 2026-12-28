export function CircuitFlash() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#0E1116]"
    >
      {/* Subtle radial vignette so circuit lines stay calm behind hero copy */}
      <svg
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        className="h-full w-full opacity-50 [mask-image:radial-gradient(ellipse_82%_76%_at_50%_38%,#000_32%,transparent_100%)]"
      >
        {/* Static hairline circuit traces */}
        <g fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth="1">
          <path d="M0 160 H260 L320 220 H540 L590 170 H780" />
          <path d="M1440 190 H1180 L1110 260 H920 L860 200 H720" />
          <path d="M0 420 H190 L250 360 H420" />
          <path d="M1440 460 H1220 L1150 390 H980 L910 460 H760" />
          <path d="M140 900 V680 L210 610 H430 L500 540 H640" />
          <path d="M1280 900 V670 L1210 600 H1020 L950 670 H780" />
          <path d="M320 0 V110 L390 180 V300" />
          <path d="M1080 0 V140 L1010 210 V340" />
          <circle cx="540" cy="220" r="3" fill="#0E1116" />
          <circle cx="780" cy="170" r="3" fill="#0E1116" />
          <circle cx="920" cy="260" r="3" fill="#0E1116" />
          <circle cx="420" cy="360" r="3" fill="#0E1116" />
          <circle cx="980" cy="390" r="3" fill="#0E1116" />
          <circle cx="640" cy="540" r="3" fill="#0E1116" />
          <circle cx="780" cy="670" r="3" fill="#0E1116" />
        </g>

        {/* Mint (#3DDC97) pulse traces */}
        <g fill="none" stroke="#3DDC97" strokeWidth="1.2" strokeLinecap="round">
          <path d="M0 160 H260 L320 220 H540 L590 170 H780" className="circuit-pulse circuit-pulse-1" />
          <path d="M140 900 V680 L210 610 H430 L500 540 H640" className="circuit-pulse circuit-pulse-3" />
          <path d="M320 0 V110 L390 180 V300" className="circuit-pulse circuit-pulse-5" />
          <circle cx="540" cy="220" r="3" fill="#3DDC97" className="circuit-node circuit-node-1" />
          <circle cx="640" cy="540" r="3" fill="#3DDC97" className="circuit-node circuit-node-3" />
          <circle cx="390" cy="300" r="2.5" fill="#3DDC97" className="circuit-node circuit-node-5" />
        </g>

        {/* Muted cyan (#06b6d4) counter pulses */}
        <g fill="none" stroke="#06b6d4" strokeWidth="1.1" strokeLinecap="round">
          <path d="M1440 190 H1180 L1110 260 H920 L860 200 H720" className="circuit-pulse circuit-pulse-2" />
          <path d="M1440 460 H1220 L1150 390 H980 L910 460 H760" className="circuit-pulse circuit-pulse-4" />
          <path d="M1280 900 V670 L1210 600 H1020 L950 670 H780" className="circuit-pulse circuit-pulse-6" />
          <circle cx="920" cy="260" r="3" fill="#06b6d4" className="circuit-node circuit-node-2" />
          <circle cx="980" cy="390" r="3" fill="#06b6d4" className="circuit-node circuit-node-4" />
          <circle cx="780" cy="670" r="2.5" fill="#06b6d4" className="circuit-node circuit-node-6" />
        </g>
      </svg>

      <div className="bg-precision-grid absolute inset-0" />
    </div>
  );
}
