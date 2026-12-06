import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Account, AccountFilter, AppView, ISODate, SafeToSpend } from '../../types';
import { addMonthsISO, formatDayLabel, formatMonthYear, monthStartISO, todayISO } from '../../services/dateUtils';
import { useMoney } from '../ui/useMoney';

/**
 * The app's header, in two rows.
 *
 *  1. Everything global: the four sections (Calendar · Reports · Plan ·
 *     Chat), the account in view, Sync bank, and a ⋯ menu for what is used
 *     now and then (Accounts, Recurring, Settings, Demo mode).
 *  2. Whatever the page needs: on the calendar, the month and its tools
 *     (safe to spend, search); elsewhere the section's pages as tabs.
 *
 * Sections are pills, pages are underlined tabs, so the two levels never
 * look alike. A section reopens on the page last used in it. On a phone the
 * sections get a row of their own and scroll sideways inside it; the page
 * itself never does.
 */

interface Page {
  view: AppView;
  label: string;
}

const SECTIONS: { id: string; label: string; pages: Page[] }[] = [
  { id: 'calendar', label: 'Calendar', pages: [{ view: 'calendar', label: 'Calendar' }] },
  {
    id: 'reports',
    label: 'Reports',
    pages: [
      { view: 'spending', label: 'Spending' },
      { view: 'budgets', label: 'Budgets' },
      { view: 'burndown', label: 'Debt burn-down' },
      { view: 'networth', label: 'Net worth' },
      { view: 'year', label: 'Year in review' },
      { view: 'subscriptions', label: 'Subscriptions' },
      { view: 'receipts', label: 'Receipts' },
    ],
  },
  {
    id: 'plan',
    label: 'Plan',
    pages: [
      { view: 'forecast', label: 'Forecast' },
      { view: 'debt', label: 'Debt payoff' },
      { view: 'local', label: 'Local shopping' },
    ],
  },
  { id: 'chat', label: 'Chat', pages: [{ view: 'chat', label: 'Chat' }] },
];

const sectionOf = (view: AppView) => SECTIONS.find((section) => section.pages.some((page) => page.view === view))!;

const MONTH_LABELS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

interface AppHeaderProps {
  view: AppView;
  onViewChange: (view: AppView) => void;
  accounts: Account[];
  filter: AccountFilter;
  /** How the selection reads ("All combined", a name, "3 accounts"). */
  filterLabel: string;
  onFilterChange: (filter: AccountFilter) => void;
  onSyncBank: () => void;
  onManageAccounts: () => void;
  onManageRecurring: () => void;
  onOpenSettings: () => void;
  /** Demo mode switches the whole app to a made-up household (for showing it to someone). */
  demo?: boolean;
  onToggleDemo?: () => void;
  /** The calendar's month and how to move it. */
  monthAnchor: ISODate;
  onMonthChange: (anchor: ISODate) => void;
  /** The transaction search box (calendar only). */
  search?: ReactNode;
  /** What can be spent before the next paycheck (calendar only); hidden when it doesn't apply. */
  safeToSpend?: SafeToSpend | null;
}

export function AppHeader(props: AppHeaderProps) {
  const { view, onViewChange, demo = false, onToggleDemo } = props;
  const current = sectionOf(view);
  // The page last used in each section, so a section reopens where you were.
  const [lastPage, setLastPage] = useState<Record<string, AppView>>({});
  useEffect(() => setLastPage((remembered) => (remembered[current.id] === view ? remembered : { ...remembered, [current.id]: view })), [current.id, view]);

  return (
    <header className="mb-4 rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
        <div className="flex items-center gap-2">
          <span aria-hidden className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white">
            BC
          </span>
          {/* One name: shown from tablet width up, read out at every width. */}
          <h1 className="sr-only text-base font-semibold tracking-tight text-slate-900 md:not-sr-only">Budget Calendar</h1>
          {demo && onToggleDemo && (
            <button
              type="button"
              onClick={onToggleDemo}
              title="You're looking at made-up demo data. Click to go back to your own."
              className="whitespace-nowrap rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900 hover:bg-amber-200"
            >
              Demo on
            </button>
          )}
        </div>

        <nav aria-label="Main" className="order-last -mx-1 w-full overflow-x-auto px-1 sm:order-none sm:w-auto">
          <ul className="flex gap-1">
            {SECTIONS.map((section) => {
              const active = section.id === current.id;
              return (
                <li key={section.id}>
                  <button
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => onViewChange(lastPage[section.id] ?? section.pages[0]!.view)}
                    className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium ${active ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
                  >
                    {section.label}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-2 sm:flex-none">
          <AccountPicker accounts={props.accounts} filter={props.filter} label={props.filterLabel} onChange={props.onFilterChange} onManage={props.onManageAccounts} />
          <button
            type="button"
            onClick={props.onSyncBank}
            aria-label="Sync bank"
            disabled={demo}
            title={demo ? 'The demo uses made-up data; it has no bank to sync.' : undefined}
            className="whitespace-nowrap rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Sync<span className="hidden sm:inline"> bank</span>
          </button>
          <MoreMenu
            items={[
              { label: 'Accounts', onSelect: props.onManageAccounts },
              { label: 'Recurring', onSelect: props.onManageRecurring },
              { label: 'Settings', onSelect: props.onOpenSettings },
            ]}
            demo={onToggleDemo ? { on: demo, toggle: onToggleDemo } : undefined}
          />
        </div>
      </div>

      {view === 'calendar' ? (
        <CalendarToolbar {...props} />
      ) : current.pages.length > 1 ? (
        <nav aria-label={`${current.label} pages`} className="overflow-x-auto border-t border-slate-100 px-3">
          <ul className="flex gap-4">
            {current.pages.map((page) => (
              <li key={page.view}>
                <button
                  type="button"
                  aria-current={page.view === view ? 'page' : undefined}
                  onClick={() => onViewChange(page.view)}
                  className={`-mb-px whitespace-nowrap border-b-2 py-2 text-sm font-medium ${
                    page.view === view ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800'
                  }`}
                >
                  {page.label}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
    </header>
  );
}

/**
 * Which accounts are in view: All combined, one, or several. The button reads
 * as the selection; its panel has All combined, a box per account (tick
 * several) and "Only" to see just one. At least one stays ticked.
 */
function AccountPicker({
  accounts,
  filter,
  label,
  onChange,
  onManage,
}: {
  accounts: Account[];
  filter: AccountFilter;
  label: string;
  onChange: (filter: AccountFilter) => void;
  /** Opens the Accounts dialog (rename, type, delete): where the names are seen is where they're changed. */
  onManage: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: PointerEvent) => !box.current?.contains(event.target as Node) && setOpen(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    box.current?.querySelector<HTMLElement>('[role=dialog] button')?.focus();
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const ids = accounts.flatMap((account) => (account.id === undefined ? [] : [account.id]));
  const ticked = (id: number) => filter === 'all' || filter.includes(id);
  const tickedCount = filter === 'all' ? ids.length : filter.length;
  const toggle = (id: number) => onChange(ids.filter((other) => (other === id ? !ticked(id) : ticked(other))));
  const choose = (next: AccountFilter) => {
    onChange(next);
    setOpen(false);
    button.current?.focus();
  };

  return (
    <div ref={box} className="relative min-w-0">
      <button
        ref={button}
        type="button"
        aria-label={`Accounts: ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Which accounts you're looking at"
        onClick={() => setOpen((shown) => !shown)}
        className="flex w-full min-w-0 max-w-[16rem] items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white py-1.5 pl-2 pr-2 text-left text-sm text-slate-800 hover:bg-slate-50 sm:w-56 lg:w-72"
      >
        <span className="truncate">{label}</span>
        <span aria-hidden className="text-xs text-slate-500">
          ▾
        </span>
      </button>
      {open && (
        <div role="dialog" aria-label="Account filter" className="absolute right-0 top-full z-40 mt-1 w-72 max-w-[calc(100vw-1.5rem)] rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
          <button
            type="button"
            aria-pressed={filter === 'all'}
            onClick={() => choose('all')}
            className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-slate-50 focus:bg-slate-50 focus:outline-none ${filter === 'all' ? 'font-semibold text-indigo-700' : 'text-slate-700'}`}
          >
            All combined
            {filter === 'all' && <span aria-hidden>✓</span>}
          </button>
          <div role="separator" className="my-1 border-t border-slate-100" />
          <ul aria-label="Accounts" className="max-h-80 overflow-y-auto">
            {accounts.map((account) => {
              if (account.id === undefined) return null;
              const id = account.id;
              return (
                <li key={id} className="flex items-center gap-2 px-3 py-1.5 hover:bg-slate-50">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm text-slate-700">
                    <input type="checkbox" checked={ticked(id)} disabled={ticked(id) && tickedCount === 1} onChange={() => toggle(id)} />
                    <span className="truncate">{account.name}</span>
                  </label>
                  <button
                    type="button"
                    aria-label={`Only ${account.name}`}
                    onClick={() => choose([id])}
                    className="shrink-0 rounded px-1.5 py-0.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50"
                  >
                    Only
                  </button>
                </li>
              );
            })}
          </ul>
          <div role="separator" className="my-1 border-t border-slate-100" />
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onManage();
            }}
            className="w-full px-3 py-2 text-left text-sm text-indigo-700 hover:bg-slate-50 focus:bg-slate-50 focus:outline-none"
          >
            Rename or manage accounts…
          </button>
        </div>
      )}
    </div>
  );
}

/** The things used now and then: a menu button, closed by a choice, Escape or a click elsewhere. */
function MoreMenu({ items, demo }: { items: { label: string; onSelect: () => void }[]; demo?: { on: boolean; toggle: () => void } }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: PointerEvent) => !box.current?.contains(event.target as Node) && setOpen(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    box.current?.querySelector<HTMLElement>('[role^=menuitem]')?.focus();
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };
  const item = 'flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50 focus:bg-slate-50 focus:outline-none';

  return (
    <div ref={box} className="relative">
      <button
        ref={button}
        type="button"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((shown) => !shown)}
        className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-semibold leading-none text-slate-600 hover:bg-slate-50"
      >
        ⋯
      </button>
      {open && (
        <div role="menu" aria-label="More" className="absolute right-0 top-full z-40 mt-1 w-48 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
          {items.map(({ label, onSelect }) => (
            <button key={label} type="button" role="menuitem" onClick={() => choose(onSelect)} className={item}>
              {label}
            </button>
          ))}
          {demo && (
            <>
              <div role="separator" className="my-1 border-t border-slate-100" />
              <button type="button" role="menuitemcheckbox" aria-checked={demo.on} onClick={() => choose(demo.toggle)} className={item} title="Switch to a made-up household, to show the app to someone">
                Demo mode
                <span aria-hidden className={`text-xs font-semibold ${demo.on ? 'text-amber-700' : 'text-slate-500'}`}>
                  {demo.on ? 'On' : 'Off'}
                </span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The calendar's row: the month (‹ › Today, a picker), then safe to spend and search. */
function CalendarToolbar({ monthAnchor, onMonthChange, search, safeToSpend }: AppHeaderProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const year = Number(monthAnchor.slice(0, 4));
  const month = Number(monthAnchor.slice(5, 7));
  const navButton = 'rounded-lg border border-slate-300 px-2.5 py-1 text-sm font-medium text-slate-600 hover:bg-slate-50';

  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-3 py-2">
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => onMonthChange(addMonthsISO(monthAnchor, -1))} aria-label="Previous month" className={navButton}>
          ‹
        </button>
        <button type="button" onClick={() => onMonthChange(addMonthsISO(monthAnchor, 1))} aria-label="Next month" className={navButton}>
          ›
        </button>
        <button type="button" onClick={() => onMonthChange(monthStartISO(todayISO()))} className={navButton}>
          Today
        </button>
        <div className="relative">
          <button
            type="button"
            onClick={() => setPickerOpen((shown) => !shown)}
            aria-haspopup="dialog"
            aria-expanded={pickerOpen}
            className="min-w-[9.5rem] rounded-lg px-2 py-1 text-left text-base font-semibold text-slate-900 hover:bg-slate-100"
          >
            {formatMonthYear(monthAnchor)}
          </button>
          {pickerOpen && (
            <div role="dialog" aria-label="Pick month and year" className="absolute left-0 top-full z-40 mt-1 w-64 rounded-xl border border-slate-200 bg-white p-3 shadow-lg">
              <div className="mb-2 flex items-center justify-between">
                <button type="button" className={navButton} aria-label="Previous year" onClick={() => onMonthChange(addMonthsISO(monthAnchor, -12))}>
                  ‹
                </button>
                <span className="text-sm font-semibold">{year}</span>
                <button type="button" className={navButton} aria-label="Next year" onClick={() => onMonthChange(addMonthsISO(monthAnchor, 12))}>
                  ›
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {MONTH_LABELS.map((label, i) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => {
                      onMonthChange(`${year}-${String(i + 1).padStart(2, '0')}-01`);
                      setPickerOpen(false);
                    }}
                    className={`rounded-lg px-2 py-1.5 text-xs font-medium hover:bg-indigo-50 ${i + 1 === month ? 'bg-indigo-600 text-white hover:bg-indigo-600' : 'text-slate-700'}`}
                  >
                    {label.slice(0, 3)}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
        {safeToSpend?.applicable && <SafeToSpendChip value={safeToSpend} />}
        {search}
      </div>
    </div>
  );
}

/** "Safe to spend $412 until Fri, Oct 3" — or, when short, how short and when. */
function SafeToSpendChip({ value }: { value: SafeToSpend }) {
  const money = useMoney();
  const until = formatDayLabel(value.untilDate);
  const short = value.amountCents === 0;
  const explanation =
    `The lowest your balance gets before ${value.nextIncome ? `${value.nextIncome.description} arrives` : 'the end of the window'} ` +
    `is ${value.lowBalanceCents < 0 ? '−' : ''}${money.abs(value.lowBalanceCents)} on ${formatDayLabel(value.lowDate)}, after the bills due before then. ` +
    `This is what is left above your ${money.abs(value.thresholdCents)} low-balance threshold` +
    `${value.reservedCents ? `, after ${money.abs(value.reservedCents)} held back for your savings goals` : ''}. Everyday spending is not subtracted — it is what this number is for.`;
  return (
    <p role="status" aria-label="Safe to spend" title={explanation} className={`rounded-lg px-3 py-1 text-sm ${short ? 'bg-rose-50 text-rose-800' : 'bg-emerald-50 text-emerald-900'}`}>
      {short ? (
        <>
          <span aria-hidden="true">⚠ </span>
          <span className="font-semibold">Nothing spare</span> until {until}
          <span className="ml-1 text-xs">
            (low of {value.lowBalanceCents < 0 ? '−' : ''}
            {money.abs(value.lowBalanceCents)} on {formatDayLabel(value.lowDate)}
            {value.reservedCents ? `, with ${money.abs(value.reservedCents)} held for goals` : ''})
          </span>
        </>
      ) : (
        <>
          Safe to spend <span className="font-semibold tabular-nums">{money.abs(value.amountCents)}</span> until {until}
        </>
      )}
    </p>
  );
}
