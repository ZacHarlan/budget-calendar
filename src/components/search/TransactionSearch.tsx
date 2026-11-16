import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Account, ISODate, TransactionSearchResult } from '../../types';
import { formatDayLabel, formatFullDate, formatMonthYear } from '../../services/dateUtils';
import { useMoney } from '../ui/useMoney';
import { panelPosition, type PanelPosition } from './panelPosition';

interface TransactionSearchProps {
  query: string;
  onQueryChange: (query: string) => void;
  result: TransactionSearchResult | null;
  searching: boolean;
  error: string | null;
  accounts: Account[];
  /** True when results span several accounts, so each row names its account. */
  showAccount: boolean;
  /** Show this day on the calendar. */
  onJump: (date: ISODate) => void;
}

/** Preferred results-panel width in px (it shrinks to fit narrow screens). */
const PANEL_WIDTH = 544;

/**
 * Header search: finds charges across all history ("when did we pay
 * sunrise?"). Results list every match with its date and amount, newest
 * first, grouped by month with a total; picking one jumps the calendar to
 * that day and closes the list, leaving the query (and the highlighted
 * chips) in place. Escape closes the list, then clears the search.
 */
export function TransactionSearch({ query, onQueryChange, result, searching, error, accounts, showAccount, onJump }: TransactionSearchProps) {
  const { signed } = useMoney();
  const inputRef = useRef<HTMLInputElement>(null);
  const accountNames = useMemo(() => new Map(accounts.map((account) => [account.id, account.name])), [accounts]);
  const rootRef = useRef<HTMLDivElement>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const open = panelOpen && query.trim().length >= 2;

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setPanelOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  // The header wraps, so the box can sit anywhere in its row: place the panel from the box's
  // real on-screen position, clamped to the viewport, instead of anchoring it with CSS.
  const [position, setPosition] = useState<PanelPosition | null>(null);
  useLayoutEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const anchor = inputRef.current?.getBoundingClientRect();
      if (anchor) setPosition(panelPosition(anchor, window.innerWidth, window.innerHeight, PANEL_WIDTH));
    };
    place();
    // The box widens on focus (a CSS transition-free width change) and the page can scroll/resize.
    const frame = requestAnimationFrame(place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  // "/" focuses search from anywhere outside a form field, like most apps.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key !== '/' || event.metaKey || event.ctrlKey || target?.closest('input, textarea, select, [contenteditable]')) return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const months = useMemo(() => {
    const groups: { month: string; hits: TransactionSearchResult['hits'] }[] = [];
    for (const hit of result?.hits ?? []) {
      const month = hit.date.slice(0, 7);
      const last = groups.at(-1);
      if (last?.month === month) last.hits.push(hit);
      else groups.push({ month, hits: [hit] });
    }
    return groups;
  }, [result]);

  return (
    <div ref={rootRef} className="relative">
      <input
        ref={inputRef}
        type="search"
        role="searchbox"
        aria-label="Search transactions"
        placeholder="Search charges…  ( / )"
        value={query}
        onChange={(event) => {
          onQueryChange(event.target.value);
          setPanelOpen(true);
        }}
        onFocus={() => setPanelOpen(true)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          if (open) setPanelOpen(false);
          else onQueryChange('');
        }}
        className="w-44 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:w-64 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 sm:w-52"
      />

      {open && position && (
        <section
          aria-label="Search results"
          style={position}
          className="fixed z-40 flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
        >
          <header className="border-b border-slate-100 px-4 py-2.5 text-sm" aria-live="polite">
            {error ? (
              <p role="alert" className="text-rose-700">{error}</p>
            ) : !result ? (
              <p className="text-slate-500">{searching ? 'Searching…' : ''}</p>
            ) : result.totalCount === 0 ? (
              <p className="text-slate-600">
                Nothing matches <strong className="font-medium text-slate-900">“{query.trim()}”</strong>. Try part of the name, a category, or an exact amount like 45.99.
              </p>
            ) : (
              <>
                <p className="text-slate-900">
                  <strong className="font-semibold">{result.totalCount}</strong> {result.totalCount === 1 ? 'match' : 'matches'} ·{' '}
                  <span className="tabular-nums">{signed(result.totalCents)}</span> total
                </p>
                <p className="text-xs text-slate-500">
                  {result.firstDate === result.lastDate
                    ? formatFullDate(result.firstDate!)
                    : `${formatFullDate(result.firstDate!)} – ${formatFullDate(result.lastDate!)}`}
                  {result.totalCount > result.hits.length && ` · showing the latest ${result.hits.length}`}
                </p>
              </>
            )}
          </header>

          {months.length > 0 && (
            <div className="overflow-y-auto">
              {months.map(({ month, hits }) => (
                <div key={month}>
                  <h3 className="sticky top-0 flex justify-between bg-slate-50 px-4 py-1 text-xs font-medium uppercase tracking-wide text-slate-500">
                    <span>{formatMonthYear(`${month}-01`)}</span>
                    <span className="tabular-nums normal-case">{signed(hits.reduce((sum, hit) => sum + hit.amountCents, 0))}</span>
                  </h3>
                  <ul>
                    {hits.map((hit) => (
                      <li key={hit.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setPanelOpen(false);
                            onJump(hit.date);
                          }}
                          title={hit.description}
                          className="flex w-full items-baseline gap-3 px-4 py-1.5 text-left text-sm hover:bg-indigo-50 focus:bg-indigo-50 focus:outline-none"
                        >
                          <span className="w-24 shrink-0 text-slate-500">{formatDayLabel(hit.date)}</span>
                          <span className="min-w-0 flex-1 truncate text-slate-800">
                            {hit.merchant ?? hit.description}
                            {(hit.effectiveCategory || showAccount) && (
                              <span className="ml-2 text-xs text-slate-400">
                                {[hit.effectiveCategory, showAccount ? accountNames.get(hit.accountId) : null].filter(Boolean).join(' · ')}
                              </span>
                            )}
                          </span>
                          <span className={`shrink-0 tabular-nums ${hit.amountCents < 0 ? 'text-slate-900' : 'text-emerald-700'}`}>{signed(hit.amountCents)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
