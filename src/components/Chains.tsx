import { useEffect, useRef, useState } from "react";

/**
 * The 24 chains: a Qlock signature is 24 SHA-256 hash chains, 256 steps deep.
 * Sealed: every marker sits at the top (only the public end is known).
 * Signing: markers drop to the depths given by the message hash (the one-time signature).
 */
export function Chains({
  digits,
  height = 168,
  compact = false,
}: {
  digits: number[] | null; // 24 values 0..255 = revealed depth, null = sealed
  height?: number;
  compact?: boolean;
}) {
  const n = 24;
  const ref = useRef<SVGSVGElement>(null);
  const [w, setW] = useState(compact ? 360 : 520);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e.contentRect.width > 0 && setW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const gap = w / n;
  const pad = 10;
  const H = height;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 90);
    return () => clearInterval(t);
  }, []);
  const sealed = digits === null;
  return (
    <svg
      ref={ref}
      className="chains"
      viewBox={`0 0 ${w} ${H}`}
      width="100%"
      height={H}
      role="img"
      aria-label={sealed ? "Vault sealed by 24 hash chains" : "One-time signature revealed"}
    >
      <defs>
        <linearGradient id="trk" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--line-2)" />
          <stop offset="1" stopColor="var(--line)" />
        </linearGradient>
      </defs>
      {Array.from({ length: n }, (_, i) => {
        const x = gap * i + gap / 2;
        const d = sealed ? 255 : digits![i];
        const y = pad + ((255 - d) / 255) * (H - 2 * pad);
        const scan = (tick * 4 + ((i * 97 + 31) % 24) * 37) % 256;
        const sy = pad + ((255 - scan) / 255) * (H - 2 * pad);
        const isCk = i >= 22;
        return (
          <g key={i}>
            <line x1={x} x2={x} y1={pad} y2={H - pad} stroke="var(--line-2)" strokeWidth={1} />
            {sealed && <circle cx={x} cy={sy} r={0.9} fill="var(--muted)" opacity={0.55} />}
            <rect
              x={x - (compact ? 3 : 4)}
              y={y - 2}
              width={compact ? 6 : 8}
              height={4}
              rx={2}
              className={"mk" + (sealed ? " sealed" : "") + (isCk ? " ck" : "")}
              style={{ transform: `translateY(0)`, transition: "y 700ms cubic-bezier(.2,.8,.2,1)" }}
            />
          </g>
        );
      })}
    </svg>
  );
}

/** Digits of a digest as the 22 message depths + 2 checksum depths, like the signer. */
export function digestToDigits(d: Uint8Array): number[] {
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < 22; i++) {
    out.push(d[i]);
    sum += 255 - d[i];
  }
  out.push((sum >> 8) & 0xff, sum & 0xff);
  return out;
}
