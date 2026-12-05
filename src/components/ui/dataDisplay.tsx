import type { ReactNode } from 'react';

/**
 * The shared vocabulary for showing figures: a titled card, a headline
 * number, and a thin magnitude bar. Kept in one place so the reports and
 * the forecast read as one system.
 *
 * Colour rules these follow: magnitude is one hue (never a per-category
 * rainbow), the two-series pair below is checked for colour-blind
 * separation, and every bar's value is also printed in text — so a chart is
 * always its own table.
 */

/** Validated pair (dataviz validate_palette: CVD ΔE 26.1, contrast ≥ 3:1 on white). */
export const INCOME_COLOR = '#059669';
export const SPENDING_COLOR = '#4f46e5';

export function Card({ title, children, className = '' }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={`rounded-xl border border-slate-200 bg-white p-4 ${className}`}>
      <h2 className="mb-3 text-sm font-semibold text-slate-900">{title}</h2>
      {children}
    </section>
  );
}

export function StatTile({ label, value, note, tone }: { label: string; value: string; note?: ReactNode; tone?: 'warning' }) {
  return (
    // min-w-0 and a smaller figure on a narrow window: two tiles side by side, and a long amount still fits its tile.
    <div className={`min-w-0 rounded-xl border px-4 py-3 ${tone === 'warning' ? 'border-rose-200 bg-rose-50' : 'border-slate-200 bg-white'}`}>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-1 break-words text-xl font-semibold tabular-nums sm:text-2xl ${tone === 'warning' ? 'text-rose-700' : 'text-slate-900'}`}>{value}</p>
      {note && <p className="mt-0.5 text-xs text-slate-500">{note}</p>}
    </div>
  );
}

/** A thin bar anchored to the left baseline, with a rounded data-end. */
export function Bar({ fraction, color, label }: { fraction: number; color: string; label: string }) {
  return (
    <div className="h-2 w-full rounded-r bg-slate-100" role="img" aria-label={label} title={label}>
      <div className="h-2 rounded-r" style={{ width: `${Math.max(fraction * 100, fraction > 0 ? 1 : 0)}%`, backgroundColor: color }} />
    </div>
  );
}
