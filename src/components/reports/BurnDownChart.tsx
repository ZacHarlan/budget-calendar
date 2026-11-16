import { useEffect, useRef, useState } from 'react';
import type { BurnDownPoint } from '../../types';
import { formatMonthShort, formatMonthYear } from '../../services/dateUtils';
import { useMoney } from '../ui/useMoney';

/**
 * The burn-down chart: a line over time (one axis, dollars owed), one per
 * debt, or the series stacked (by lender) so the top edge is the total.
 * History is solid, the plan dashed; in the total view a month that leaves a debt out
 * (its history hadn't started) is drawn in gray, so a card being connected
 * never reads as a jump in debt. Marks follow the house specs — 2px lines, a
 * ~10% wash under a single series, 8px dots with a 2px surface ring,
 * hairline grid — and the hover layer is a crosshair that snaps to the month,
 * with one tooltip listing every debt. Arrow keys move it too.
 */

/** Drawn at the width it is shown at (text stays its real size); this until it has been measured. */
const DEFAULT_W = 720;
const H = 300;
const M = { left: 52, right: 20, top: 22, bottom: 28 };
const PLOT_H = H - M.top - M.bottom;
const GRID = '#e2e8f0';
const MUTED = '#64748b';
const PARTIAL = '#94a3b8';

export type BurnDownView = 'total' | 'byDebt' | 'stacked';

/** A clean axis top and step: 70,876 → 80,000 in steps of 20,000. */
function niceScale(maxCents: number): { top: number; step: number } {
  if (maxCents <= 0) return { top: 100_00, step: 25_00 };
  const rough = maxCents / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((candidate) => candidate >= rough)!;
  return { top: Math.ceil(maxCents / step) * step, step };
}

export function BurnDownChart({
  points,
  series,
  view,
  thisMonth,
  colors,
  totalColor,
  untracked,
  groups,
}: {
  points: BurnDownPoint[];
  series: { accountId: number; name: string }[];
  view: BurnDownView;
  thisMonth: string;
  /** Each debt's colour (by account id), for the by-debt view. */
  colors: Record<number, string>;
  totalColor: string;
  /** The debts with no history yet in a month (named in the tooltip, whatever the view groups by). */
  untracked: (month: string) => string[];
  /** Stacked view: which series belong to which lender, so the readout can show each lender with its accounts. */
  groups?: { name: string; accountIds: number[] }[];
}) {
  const money = useMoney();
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

  const x = (i: number) => M.left + (n === 1 ? PLOT_W / 2 : (i * PLOT_W) / (n - 1));
  const valuesOf = (point: BurnDownPoint) => (view === 'byDebt' ? Object.values(point.owedCents).map((cents) => cents ?? 0) : [point.totalCents]);
  /** For the stacked view: each series' top edge, bottom series first. */
  const stackTops = series.map((_, k) => points.map((point) => series.slice(0, k + 1).reduce((sum, { accountId }) => sum + (point.owedCents[accountId] ?? 0), 0)));
  const { top, step } = niceScale(Math.max(...points.flatMap(valuesOf)));
  const y = (cents: number) => M.top + PLOT_H * (1 - cents / top);
  const base = y(0);
  // Above every line under the label's width, so the label never sits on one.
  const under = points.filter((_, i) => x(i) >= x(n - 1) - 120);
  const debtFreeLabelY = Math.min(base, ...under.flatMap(valuesOf).map(y)) - 10;
  const todayIndex = points.findIndex((point) => point.kind === 'actual' && point.month === thisMonth);
  const last = points[n - 1]!;

  // Month labels: about one per 100px, on calendar-aligned months.
  const fit = Math.max(3, Math.floor(PLOT_W / 100));
  const every = [1, 2, 3, 6, 12, 24, 60].find((k) => n / k <= fit) ?? 120;
  const xTicks = points.flatMap((point, i) => ((Number(point.month.slice(5, 7)) - 1) % every === 0 ? [i] : []));
  const yTicks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);

  /** Segment i−1 → i, styled by point i: so the line changes style where the change happens. */
  const segment = (i: number, from: number, to: number) => `M${x(i - 1).toFixed(1)},${y(from).toFixed(1)}L${x(i).toFixed(1)},${y(to).toFixed(1)}`;
  const wash = (i: number, from: number, to: number) =>
    `M${x(i - 1).toFixed(1)},${y(from).toFixed(1)}L${x(i).toFixed(1)},${y(to).toFixed(1)}L${x(i).toFixed(1)},${base}L${x(i - 1).toFixed(1)},${base}Z`;

  const paths: { key: string; d: string; color: string; dashed: boolean; fill?: number }[] = [];
  if (view === 'total') {
    const styled = { partial: [] as string[], actual: [] as string[], plan: [] as string[], actualWash: [] as string[], planWash: [] as string[] };
    for (let i = 1; i < n; i += 1) {
      const point = points[i]!;
      const from = points[i - 1]!.totalCents;
      if (point.kind === 'plan') {
        styled.plan.push(segment(i, from, point.totalCents));
        styled.planWash.push(wash(i, from, point.totalCents));
      } else if (point.complete) {
        // Where the total starts counting every debt it isn't a change in debt, just more of it seen: no line across.
        if (!points[i - 1]!.complete) continue;
        styled.actual.push(segment(i, from, point.totalCents));
        styled.actualWash.push(wash(i, from, point.totalCents));
      } else styled.partial.push(segment(i, from, point.totalCents));
    }
    const color = totalColor;
    paths.push(
      { key: 'actual-wash', d: styled.actualWash.join(''), color, dashed: false, fill: 0.1 },
      { key: 'plan-wash', d: styled.planWash.join(''), color, dashed: false, fill: 0.05 },
      { key: 'partial', d: styled.partial.join(''), color: PARTIAL, dashed: false },
      { key: 'actual', d: styled.actual.join(''), color, dashed: false },
      { key: 'plan', d: styled.plan.join(''), color, dashed: true },
    );
  } else if (view === 'stacked') {
    const lastActual = points.reduce((last, point, i) => (point.kind === 'actual' ? i : last), -1);
    const band = (k: number, from: number, to: number) => {
      if (to <= from) return '';
      const top = stackTops[k]!;
      const bottom = k === 0 ? points.map(() => 0) : stackTops[k - 1]!;
      const along = Array.from({ length: to - from + 1 }, (_, j) => from + j);
      return `M${along.map((i) => `${x(i).toFixed(1)},${y(top[i]!).toFixed(1)}`).join('L')}L${[...along].reverse().map((i) => `${x(i).toFixed(1)},${y(bottom[i]!).toFixed(1)}`).join('L')}Z`;
    };
    series.forEach(({ accountId }, k) => {
      const color = colors[accountId]!;
      paths.push({ key: `${accountId}-band-actual`, d: band(k, 0, Math.max(0, lastActual)), color, dashed: false, fill: 0.3 });
      paths.push({ key: `${accountId}-band-plan`, d: lastActual >= 0 ? band(k, lastActual, n - 1) : band(k, 0, n - 1), color, dashed: false, fill: 0.14 });
    });
    // Top edges over every band, so no fill covers a line; a series with nothing in it draws no edge.
    series.forEach(({ accountId }, k) => {
      const solid: string[] = [];
      const dashed: string[] = [];
      for (let i = 1; i < n; i += 1) {
        if (!(points[i - 1]!.owedCents[accountId] ?? 0) && !(points[i]!.owedCents[accountId] ?? 0)) continue;
        (points[i]!.kind === 'plan' ? dashed : solid).push(segment(i, stackTops[k]![i - 1]!, stackTops[k]![i]!));
      }
      paths.push({ key: `${accountId}-edge-actual`, d: solid.join(''), color: colors[accountId]!, dashed: false });
      paths.push({ key: `${accountId}-edge-plan`, d: dashed.join(''), color: colors[accountId]!, dashed: true });
    });
  } else {
    for (const { accountId } of series) {
      const solid: string[] = [];
      const dashed: string[] = [];
      for (let i = 1; i < n; i += 1) {
        const from = points[i - 1]!.owedCents[accountId];
        const to = points[i]!.owedCents[accountId];
        if (from === null || from === undefined || to === null || to === undefined) continue;
        (points[i]!.kind === 'plan' ? dashed : solid).push(segment(i, from, to));
      }
      paths.push({ key: `${accountId}-actual`, d: solid.join(''), color: colors[accountId]!, dashed: false });
      paths.push({ key: `${accountId}-plan`, d: dashed.join(''), color: colors[accountId]!, dashed: true });
    }
  }

  const pick = (clientX: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const px = ((clientX - rect.left) * W) / rect.width;
    setActive(Math.max(0, Math.min(n - 1, Math.round(((px - M.left) * (n - 1)) / PLOT_W))));
  };

  const point = active === null ? null : points[active]!;
  const missing = point ? untracked(point.month) : [];
  const rows = point
    ? series
        .filter(({ accountId }) => point.owedCents[accountId] !== null)
        .map(({ accountId, name }) => ({ accountId, name, cents: point.owedCents[accountId]! }))
        .sort((a, b) => b.cents - a.cents)
    : [];
  const dots =
    point === null || active === null
      ? []
      : view === 'total'
        ? [{ key: 'total', cy: y(point.totalCents), color: point.kind === 'actual' && !point.complete ? PARTIAL : totalColor }]
        : view === 'stacked'
          ? series.flatMap(({ accountId }, k) => ((point.owedCents[accountId] ?? 0) > 0 ? [{ key: String(accountId), cy: y(stackTops[k]![active]!), color: colors[accountId]! }] : []))
          : rows.map((row) => ({ key: String(row.accountId), cy: y(row.cents), color: colors[row.accountId]! }));
  const tipLeft = active === null ? 0 : (x(active) / W) * 100;

  return (
    <div
      ref={boxRef}
      className="relative outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
      tabIndex={0}
      role="group"
      aria-label="Debt burn-down chart. Use the left and right arrow keys to read each month."
      onFocus={() => setActive((current) => current ?? (todayIndex >= 0 ? todayIndex : n - 1))}
      onBlur={() => setActive(null)}
      onKeyDown={(event) => {
        const moves: Record<string, (i: number) => number> = {
          ArrowLeft: (i) => i - 1,
          ArrowRight: (i) => i + 1,
          Home: () => 0,
          End: () => n - 1,
        };
        const move = moves[event.key];
        if (!move) return;
        event.preventDefault();
        setActive((current) => Math.max(0, Math.min(n - 1, move(current ?? todayIndex))));
      }}
    >
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block" role="img" aria-label={`What is owed, ${formatMonthYear(`${points[0]!.month}-01`)} to ${formatMonthYear(`${last.month}-01`)}`}>
        {yTicks.map((tick) => (
          <g key={tick}>
            <line x1={M.left} x2={W - M.right} y1={y(tick)} y2={y(tick)} stroke={GRID} strokeWidth={1} />
            <text x={M.left - 8} y={y(tick)} dy="0.32em" textAnchor="end" fontSize={11} fill={MUTED}>
              {money.compact(tick)}
            </text>
          </g>
        ))}
        {xTicks.map((i) => (
          <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize={11} fill={MUTED}>
            {formatMonthShort(`${points[i]!.month}-01`)}
          </text>
        ))}
        {todayIndex >= 0 && (
          <g>
            <line x1={x(todayIndex)} x2={x(todayIndex)} y1={M.top - 6} y2={base} stroke={MUTED} strokeWidth={1} />
            <text x={x(todayIndex)} y={M.top - 10} textAnchor="middle" fontSize={11} fill={MUTED}>
              Today
            </text>
          </g>
        )}
        {paths.map((path) =>
          path.d ? (
            <path
              key={path.key}
              d={path.d}
              fill={path.fill ? path.color : 'none'}
              fillOpacity={path.fill}
              stroke={path.fill ? 'none' : path.color}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray={path.dashed ? '5 4' : undefined}
            />
          ) : null,
        )}
        {last.kind === 'plan' && last.totalCents === 0 && (
          <text x={x(n - 1)} y={debtFreeLabelY} textAnchor="end" fontSize={11} fontWeight={600} fill="#0f172a">
            Debt-free {formatMonthShort(`${last.month}-01`)}
          </text>
        )}
        {active !== null && (
          <g pointerEvents="none">
            <line x1={x(active)} x2={x(active)} y1={M.top} y2={base} stroke={MUTED} strokeWidth={1} />
            {dots.map((dot) => (
              <circle key={dot.key} cx={x(active)} cy={dot.cy} r={4} fill={dot.color} stroke="#ffffff" strokeWidth={2} />
            ))}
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
            {formatMonthYear(`${point.month}-01`)} · {point.kind === 'plan' ? 'plan' : point.month === thisMonth ? 'today' : 'actual'}
          </p>
          <p className="text-base font-semibold tabular-nums text-slate-900">{money.abs(point.totalCents)}</p>
          {view === 'stacked' && groups ? (
            <ul className="mt-1 flex flex-col gap-1">
              {groups.map((group) => {
                const members = rows.filter((row) => group.accountIds.includes(row.accountId)).sort((a, b) => group.accountIds.indexOf(a.accountId) - group.accountIds.indexOf(b.accountId));
                if (members.length === 0) return null;
                return (
                  <li key={group.name}>
                    <p className="flex items-baseline gap-2">
                      <span className="font-semibold tabular-nums text-slate-900">{money.abs(members.reduce((sum, row) => sum + row.cents, 0))}</span>
                      <span className="font-medium text-slate-700">{group.name}</span>
                    </p>
                    <ul className="ml-1 flex flex-col gap-0.5">
                      {members.map((row) => (
                        <li key={row.accountId} className="flex items-center gap-2">
                          <span aria-hidden className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: colors[row.accountId] }} />
                          <span className="tabular-nums text-slate-900">{money.abs(row.cents)}</span>
                          <span className="truncate text-slate-500">{row.name}</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
          ) : view !== 'total' && (
            <ul className="mt-1 flex flex-col gap-0.5">
              {rows.map((row) => (
                <li key={row.accountId} className="flex items-center gap-2">
                  <span aria-hidden className="inline-block h-0.5 w-3 rounded" style={{ backgroundColor: colors[row.accountId] }} />
                  <span className="font-semibold tabular-nums text-slate-900">{money.abs(row.cents)}</span>
                  <span className="truncate text-slate-500">{row.name}</span>
                </li>
              ))}
            </ul>
          )}
          {missing.length > 0 && <p className="mt-1 max-w-56 text-slate-500">Not tracked yet: {missing.join(', ')}</p>}
        </div>
      )}
    </div>
  );
}
