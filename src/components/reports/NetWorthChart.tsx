import { useEffect, useRef, useState } from 'react';
import type { NetWorthPoint } from '../../types';
import { formatMonthShort, formatMonthYear } from '../../services/dateUtils';
import { useMoney } from '../ui/useMoney';

/**
 * Net worth, month by month: ONE line on one axis (so no legend — the title
 * names it), drawn with the house specs of the debt burn-down — a 2px line, a
 * ~10% wash to the zero line, hairline grid, an 8px dot with a surface ring
 * on the month being read, a crosshair tooltip that snaps to the month, and
 * arrow keys. The axis always includes zero, drawn a little darker, because
 * the line can cross it. A month that leaves an account out (its history
 * hadn't started) is drawn in gray with no line across the join, so an
 * account being connected never reads as money appearing. What's held and
 * what's owed are in the tooltip and the table below, in text.
 */

/** Drawn at the width it is shown at (text stays its real size); this until it has been measured. */
const DEFAULT_W = 720;
const H = 280;
const M = { left: 56, right: 20, top: 22, bottom: 28 };
const PLOT_H = H - M.top - M.bottom;
const GRID = '#e2e8f0';
const ZERO = '#94a3b8';
const MUTED = '#64748b';
const PARTIAL = '#94a3b8';

/** A clean axis around the values, always holding zero: −12,400…38,000 → −20,000…40,000 in steps of 20,000. */
export function niceRange(minCents: number, maxCents: number): { bottom: number; top: number; step: number } {
  const low = Math.min(0, minCents);
  const high = Math.max(0, maxCents);
  if (low === high) return { bottom: 0, top: 100_00, step: 25_00 };
  const rough = (high - low) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((candidate) => candidate >= rough)!;
  return { bottom: Math.floor(low / step) * step, top: Math.ceil(high / step) * step, step };
}

export function NetWorthChart({ points, thisMonth, color, untracked }: {
  points: NetWorthPoint[];
  thisMonth: string;
  color: string;
  /** The accounts with no history yet in a month (named in the tooltip). */
  untracked: (month: string) => string[];
}) {
  const money = useMoney();
  /** A level, not a change: no plus sign, a real minus. */
  const level = (cents: number) => `${cents < 0 ? '−' : ''}${money.abs(cents)}`;
  const svgRef = useRef<SVGSVGElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const [W, setW] = useState(DEFAULT_W);
  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => entry && entry.contentRect.width > 0 && setW(Math.max(320, Math.round(entry.contentRect.width))));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  const PLOT_W = W - M.left - M.right;
  const n = points.length;
  if (n === 0) return null;

  const values = points.map((point) => point.netCents);
  const { bottom, top, step } = niceRange(Math.min(...values), Math.max(...values));
  const x = (i: number) => M.left + (n === 1 ? PLOT_W / 2 : (i * PLOT_W) / (n - 1));
  const y = (cents: number) => M.top + PLOT_H * (1 - (cents - bottom) / (top - bottom));
  const zero = y(0);
  const last = points[n - 1]!;

  // Month labels: about one per 100px, on calendar-aligned months.
  const fit = Math.max(3, Math.floor(PLOT_W / 100));
  const every = [1, 2, 3, 6, 12, 24, 60].find((k) => n / k <= fit) ?? 120;
  const xTicks = points.flatMap((point, i) => ((Number(point.month.slice(5, 7)) - 1) % every === 0 ? [i] : []));
  const yTicks = Array.from({ length: Math.round((top - bottom) / step) + 1 }, (_, i) => bottom + i * step);

  /** Segment i−1 → i, styled by point i. */
  const segment = (i: number) => `M${x(i - 1).toFixed(1)},${y(points[i - 1]!.netCents).toFixed(1)}L${x(i).toFixed(1)},${y(points[i]!.netCents).toFixed(1)}`;
  const wash = (i: number) => `${segment(i)}L${x(i).toFixed(1)},${zero.toFixed(1)}L${x(i - 1).toFixed(1)},${zero.toFixed(1)}Z`;
  const solid: string[] = [];
  const washes: string[] = [];
  const partial: string[] = [];
  for (let i = 1; i < n; i += 1) {
    if (points[i]!.complete) {
      // Where the figure starts counting every account it isn't a change in worth, just more of it seen: no line across.
      if (!points[i - 1]!.complete) continue;
      solid.push(segment(i));
      washes.push(wash(i));
    } else partial.push(segment(i));
  }

  const pick = (clientX: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const px = ((clientX - rect.left) * W) / rect.width;
    setActive(Math.max(0, Math.min(n - 1, Math.round(((px - M.left) * (n - 1)) / PLOT_W))));
  };
  const point = active === null ? null : points[active]!;
  const missing = point ? untracked(point.month) : [];
  const tipLeft = active === null ? 0 : (x(active) / W) * 100;

  return (
    <div
      ref={boxRef}
      className="relative outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
      tabIndex={0}
      role="group"
      aria-label="Net worth chart. Use the left and right arrow keys to read each month."
      onFocus={() => setActive((current) => current ?? n - 1)}
      onBlur={() => setActive(null)}
      onKeyDown={(event) => {
        const moves: Record<string, (i: number) => number> = { ArrowLeft: (i) => i - 1, ArrowRight: (i) => i + 1, Home: () => 0, End: () => n - 1 };
        const move = moves[event.key];
        if (!move) return;
        event.preventDefault();
        setActive((current) => Math.max(0, Math.min(n - 1, move(current ?? n - 1))));
      }}
    >
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block" role="img" aria-label={`Net worth, ${formatMonthYear(`${points[0]!.month}-01`)} to ${formatMonthYear(`${last.month}-01`)}`}>
        {yTicks.map((tick) => (
          <g key={tick}>
            <line x1={M.left} x2={W - M.right} y1={y(tick)} y2={y(tick)} stroke={tick === 0 ? ZERO : GRID} strokeWidth={1} />
            <text x={M.left - 8} y={y(tick)} dy="0.32em" textAnchor="end" fontSize={11} fill={MUTED}>
              {tick < 0 ? '−' : ''}
              {money.compact(Math.abs(tick))}
            </text>
          </g>
        ))}
        {xTicks.map((i) => (
          // A label at either edge is anchored there, so it is never cut off.
          <text key={i} x={x(i)} y={H - 8} textAnchor={x(i) > W - M.right - 24 ? 'end' : x(i) < M.left + 24 ? 'start' : 'middle'} fontSize={11} fill={MUTED}>
            {formatMonthShort(`${points[i]!.month}-01`)}
          </text>
        ))}
        {washes.length > 0 && <path d={washes.join('')} fill={color} fillOpacity={0.1} stroke="none" />}
        {partial.length > 0 && <path d={partial.join('')} fill="none" stroke={PARTIAL} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />}
        {solid.length > 0 && <path d={solid.join('')} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />}
        {/* A single month has no line to draw: its dot is the mark. */}
        {n === 1 && <circle cx={x(0)} cy={y(last.netCents)} r={4} fill={color} stroke="#ffffff" strokeWidth={2} />}
        {active !== null && point && (
          <g pointerEvents="none">
            <line x1={x(active)} x2={x(active)} y1={M.top} y2={H - M.bottom} stroke={MUTED} strokeWidth={1} />
            <circle cx={x(active)} cy={y(point.netCents)} r={4} fill={point.complete ? color : PARTIAL} stroke="#ffffff" strokeWidth={2} />
          </g>
        )}
        <rect
          x={M.left}
          y={M.top}
          width={PLOT_W}
          height={PLOT_H}
          fill="transparent"
          onPointerMove={(event) => pick(event.clientX)}
          onPointerDown={(event) => pick(event.clientX)}
          onPointerLeave={() => setActive(null)}
        />
      </svg>
      {point && (
        <div
          role="status"
          className="pointer-events-none absolute top-2 z-10 min-w-44 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md"
          style={{ left: `${tipLeft}%`, transform: tipLeft > 60 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)' }}
        >
          <p className="font-medium text-slate-500">
            {formatMonthYear(`${point.month}-01`)}
            {point.month === thisMonth ? ' · today' : ''}
          </p>
          <p className="text-base font-semibold tabular-nums text-slate-900">{level(point.netCents)}</p>
          <p className="mt-1 flex justify-between gap-4 text-slate-500">
            Held <span className="tabular-nums text-slate-900">{level(point.ownedCents)}</span>
          </p>
          <p className="flex justify-between gap-4 text-slate-500">
            Owed <span className="tabular-nums text-slate-900">{money.abs(point.owedCents)}</span>
          </p>
          {missing.length > 0 && <p className="mt-1 max-w-56 text-slate-500">Not tracked yet: {missing.join(', ')}</p>}
        </div>
      )}
    </div>
  );
}
