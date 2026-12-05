import { render, screen, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { AgendaView } from '../../src/components/agenda/AgendaView';
import { CalendarGrid } from '../../src/components/calendar/CalendarGrid';
import { DayDetailPanel } from '../../src/components/calendar/DayDetailPanel';
import { EntryChip } from '../../src/components/calendar/EntryChip';
import type { CalendarEntry, DayData } from '../../src/types';
import { makeOccurrence, makeTransaction, makeWeeks } from './helpers';

const MONTH = '2026-07-01';
const TODAY = '2026-07-14';
const THRESHOLD = 10_000; // $100

const noop = {
  onMonthChange: vi.fn(),
  onAddTransaction: vi.fn(),
  onOpenDetail: vi.fn(),
  onEntryClick: vi.fn(),
};

function chipIn(container: HTMLElement, description: string): HTMLElement {
  const chip = within(container).getByText(description).closest('button');
  if (!chip) throw new Error(`no chip for ${description}`);
  return chip;
}

function cell(date: string): HTMLElement {
  return document.querySelector(`[data-date="${date}"]`) as HTMLElement;
}

describe('four-tone chip color scheme', () => {
  // One entry per tone, on comfortable-balance days.
  const entries: Record<string, CalendarEntry[]> = {
    '2026-07-20': [{ kind: 'occurrence', occurrence: makeOccurrence('2026-07-20', -145_000, 'Rent projection') }],
    '2026-07-15': [{ kind: 'transaction', transaction: makeTransaction('2026-07-15', 245_000, 'Payday deposit') }],
    '2026-07-21': [{ kind: 'transaction', transaction: makeTransaction('2026-07-21', -5_000, 'Planned dinner') }],
    '2026-07-10': [{ kind: 'transaction', transaction: makeTransaction('2026-07-10', -5_000, 'Posted groceries') }],
  };

  test('recurring expenses purple, deposits green, future withdrawals red, posted withdrawals blue', () => {
    const { weeks } = makeWeeks(MONTH, entries);
    render(
      <CalendarGrid weeks={weeks} monthAnchor={MONTH} today={TODAY} thresholdCents={THRESHOLD} {...noop} />,
    );

    const recurring = chipIn(cell('2026-07-20'), 'Rent projection');
    expect(recurring).toHaveAttribute('data-tone', 'recurring-expense');
    expect(recurring.className).toContain('border-purple-400'); // dashed purple
    expect(within(recurring).getByLabelText('Scheduled recurring')).toBeInTheDocument();

    const deposit = chipIn(cell('2026-07-15'), 'Payday deposit');
    expect(deposit).toHaveAttribute('data-tone', 'deposit');
    expect(deposit.className).toContain('bg-emerald-100'); // solid green background

    const future = chipIn(cell('2026-07-21'), 'Planned dinner');
    expect(future).toHaveAttribute('data-tone', 'future-withdrawal');
    expect(future.className).toContain('bg-rose-50');

    const posted = chipIn(cell('2026-07-10'), 'Posted groceries');
    expect(posted).toHaveAttribute('data-tone', 'past-withdrawal');
    expect(posted.className).toContain('bg-blue-50');
  });

  test('a projected recurring deposit (payday) stays green with the dashed treatment', () => {
    const occ = makeOccurrence('2026-07-24', 245_000, 'Projected payday');
    const { weeks } = makeWeeks(MONTH, { '2026-07-24': [{ kind: 'occurrence', occurrence: occ }] });
    render(
      <CalendarGrid weeks={weeks} monthAnchor={MONTH} today={TODAY} thresholdCents={THRESHOLD} {...noop} />,
    );
    const chip = chipIn(cell('2026-07-24'), 'Projected payday');
    expect(chip).toHaveAttribute('data-tone', 'deposit');
    expect(chip.className).toContain('border-emerald-500'); // dashed green border
    expect(chip.className).toContain('bg-emerald-50'); // green background, not white
  });

  test('a withdrawal dated today counts as posted (blue), tomorrow as upcoming (red)', () => {
    const { weeks } = makeWeeks(MONTH, {
      '2026-07-14': [{ kind: 'transaction', transaction: makeTransaction('2026-07-14', -1_000, 'Today debit') }],
      '2026-07-15': [{ kind: 'transaction', transaction: makeTransaction('2026-07-15', -1_000, 'Tomorrow debit') }],
    });
    render(
      <CalendarGrid weeks={weeks} monthAnchor={MONTH} today={TODAY} thresholdCents={THRESHOLD} {...noop} />,
    );
    expect(chipIn(cell('2026-07-14'), 'Today debit')).toHaveAttribute('data-tone', 'past-withdrawal');
    expect(chipIn(cell('2026-07-15'), 'Tomorrow debit')).toHaveAttribute('data-tone', 'future-withdrawal');
  });
});

describe('low-balance danger cascade', () => {
  // Balance dips below the $100 threshold on the 16th and ends above it
  // again on the 18th. Entries render red only on days that begin AND end
  // below the threshold (the 17th): the dip day (16th) keeps its entry
  // tones with a red total, and the recovery day (18th) is fully normal.
  const entries: Record<string, CalendarEntry[]> = {
    '2026-07-16': [{ kind: 'transaction', transaction: makeTransaction('2026-07-16', -95_000, 'Big withdrawal') }],
    '2026-07-17': [
      { kind: 'occurrence', occurrence: makeOccurrence('2026-07-17', -2_000, 'Streaming bill') },
      { kind: 'transaction', transaction: makeTransaction('2026-07-17', 1_000, 'Small deposit') },
    ],
    '2026-07-18': [{ kind: 'transaction', transaction: makeTransaction('2026-07-18', 200_000, 'Recovery deposit') }],
    '2026-07-19': [{ kind: 'transaction', transaction: makeTransaction('2026-07-19', -1_000, 'Back to normal') }],
  };
  const balances = {
    '2026-07-15': 100_000,
    '2026-07-16': 5_000, // dip day: ends below threshold
    '2026-07-17': 3_000, // still below
    '2026-07-18': 203_000, // recovers during this day
    '2026-07-19': 202_000,
  };

  test('grid: dip-day total is red but its entries keep their tone', () => {
    const { weeks } = makeWeeks(MONTH, entries, balances);
    render(
      <CalendarGrid weeks={weeks} monthAnchor={MONTH} today={TODAY} thresholdCents={THRESHOLD} {...noop} />,
    );

    // Dip-day total is red…
    expect(within(cell('2026-07-16')).getByTitle(/below low-balance threshold/i)).toHaveClass('text-rose-600');
    // …but the dip-day entry keeps its normal tone (a withdrawal two days
    // from `today` is an upcoming withdrawal), with no danger override.
    const withdrawal = chipIn(cell('2026-07-16'), 'Big withdrawal');
    expect(withdrawal).not.toHaveAttribute('data-danger');
    expect(withdrawal).toHaveAttribute('data-tone', 'future-withdrawal');
  });

  test('grid: entries cascade red on days that begin below threshold, normal once recovered', () => {
    const { weeks } = makeWeeks(MONTH, entries, balances);
    render(
      <CalendarGrid weeks={weeks} monthAnchor={MONTH} today={TODAY} thresholdCents={THRESHOLD} {...noop} />,
    );

    // 17th begins below threshold: even a recurring expense (normally purple) is red.
    const recurring = chipIn(cell('2026-07-17'), 'Streaming bill');
    expect(recurring).toHaveAttribute('data-danger', 'true');
    expect(recurring.className).toContain('border-rose-400');
    expect(recurring.className).not.toContain('purple');
    expect(within(cell('2026-07-17')).getByTitle(/below low-balance threshold/i)).toHaveClass('text-rose-600');

    // Deposits are exempt from the cascade: money in stays green even on
    // a danger day.
    const smallDeposit = chipIn(cell('2026-07-17'), 'Small deposit');
    expect(smallDeposit).not.toHaveAttribute('data-danger');
    expect(smallDeposit.className).toContain('bg-emerald-100');

    // 18th is the recovery day (ends above threshold): entries and total
    // are both normal again — the deposit shows green.
    const recovery = chipIn(cell('2026-07-18'), 'Recovery deposit');
    expect(recovery).not.toHaveAttribute('data-danger');
    expect(recovery.className).toContain('bg-emerald-100');
    expect(within(cell('2026-07-18')).getByTitle('Projected end-of-day balance')).toHaveClass('text-slate-600');

    // 19th begins above threshold: everything normal again.
    const normal = chipIn(cell('2026-07-19'), 'Back to normal');
    expect(normal).not.toHaveAttribute('data-danger');
    expect(normal.className).toContain('bg-rose-50'); // its own tone: future withdrawal
    expect(within(cell('2026-07-19')).getByTitle('Projected end-of-day balance')).toHaveClass('text-slate-600');
  });

  test('agenda view applies the same start-of-day cascade', () => {
    const { days } = makeWeeks(MONTH, entries, balances);
    render(
      <AgendaView
        days={days}
        today={TODAY}
        thresholdCents={THRESHOLD}
        onAddTransaction={vi.fn()}
        onEntryClick={vi.fn()}
      />,
    );
    expect(chipIn(document.body, 'Big withdrawal')).not.toHaveAttribute('data-danger'); // dip day
    expect(chipIn(document.body, 'Streaming bill')).toHaveAttribute('data-danger', 'true');
    expect(chipIn(document.body, 'Recovery deposit')).not.toHaveAttribute('data-danger'); // recovery day
    expect(chipIn(document.body, 'Back to normal')).not.toHaveAttribute('data-danger');
  });

  test('day detail panel applies the start-of-day cascade to its list', () => {
    const day: DayData = {
      date: '2026-07-17',
      inMonth: true,
      entries: entries['2026-07-17']!,
      netCents: -2_000,
      startBalanceCents: 5_000,
      endBalanceCents: 3_000,
    };
    render(
      <DayDetailPanel
        day={day}
        today={TODAY}
        thresholdCents={THRESHOLD}
        onClose={vi.fn()}
        onAddTransaction={vi.fn()}
        onEntryClick={vi.fn()}
      />,
    );
    expect(chipIn(screen.getByRole('dialog'), 'Streaming bill')).toHaveAttribute('data-danger', 'true');
  });
});

describe('REGRESSION: days that have already passed are not painted as warnings', () => {
  // The owner raised the threshold to $2,000 and whole past months turned red: checking had simply been under
  // it most days. A low-balance warning is something to act on, so it applies to today and the days ahead; a day
  // that is over keeps its ordinary colours. Only a balance that really went below zero stays marked.
  const AFTER = '2026-07-25'; // the dip (16th–17th) is in the past
  const entries: Record<string, CalendarEntry[]> = {
    '2026-07-16': [{ kind: 'transaction', transaction: makeTransaction('2026-07-16', -95_000, 'Big withdrawal') }],
    '2026-07-17': [
      { kind: 'transaction', transaction: makeTransaction('2026-07-17', -2_000, 'Streaming bill') },
      { kind: 'transaction', transaction: makeTransaction('2026-07-17', 1_000, 'Small deposit') },
    ],
    '2026-07-21': [{ kind: 'transaction', transaction: makeTransaction('2026-07-21', -9_000, 'Overdrawn day') }],
    '2026-07-25': [{ kind: 'transaction', transaction: makeTransaction('2026-07-25', -1_000, 'Today, still low') }],
    '2026-07-26': [{ kind: 'occurrence', occurrence: makeOccurrence('2026-07-26', -2_000, 'Tomorrow, still low') }],
  };
  const balances = {
    '2026-07-15': 100_000,
    '2026-07-16': 5_000,
    '2026-07-17': 4_000,
    '2026-07-18': 4_000,
    '2026-07-20': 4_000,
    '2026-07-21': -5_000, // really overdrawn, in the past
    '2026-07-22': -5_000,
    '2026-07-23': 6_000,
    '2026-07-24': 6_000,
    '2026-07-25': 5_000, // today: below the threshold all day
    '2026-07-26': 3_000,
  };

  test('grid: a past day under the threshold has a plain total and its entries keep their own colours', () => {
    const { weeks } = makeWeeks(MONTH, entries, balances);
    render(<CalendarGrid weeks={weeks} monthAnchor={MONTH} today={AFTER} thresholdCents={THRESHOLD} {...noop} />);

    for (const date of ['2026-07-16', '2026-07-17', '2026-07-18']) {
      expect(within(cell(date)).getByTitle('Projected end-of-day balance'), date).toHaveClass('text-slate-600');
      expect(cell(date).querySelector('[data-danger]'), date).toBeNull();
    }
    expect(chipIn(cell('2026-07-17'), 'Streaming bill')).toHaveAttribute('data-tone', 'past-withdrawal');
    expect(chipIn(cell('2026-07-17'), 'Streaming bill').querySelector('span:last-child')).toHaveClass('text-blue-700');
  });

  test('grid: a past day that really went below zero keeps its red total and warning — but its entries are not repainted', () => {
    const { weeks } = makeWeeks(MONTH, entries, balances);
    render(<CalendarGrid weeks={weeks} monthAnchor={MONTH} today={AFTER} thresholdCents={THRESHOLD} {...noop} />);
    const overdrawn = within(cell('2026-07-21'));
    expect(overdrawn.getByLabelText('Overdraft warning')).toBeInTheDocument();
    expect(overdrawn.getByTitle('Projected balance below zero')).toHaveClass('text-rose-600');
    expect(cell('2026-07-21').querySelector('[data-danger]')).toBeNull();
    expect(cell('2026-07-22').querySelector('[data-danger]')).toBeNull();
    // Back above zero (though under the threshold): plain again.
    expect(within(cell('2026-07-23')).getByTitle('Projected end-of-day balance')).toHaveClass('text-slate-600');
  });

  test('grid: today and the days ahead still warn exactly as before', () => {
    const { weeks } = makeWeeks(MONTH, entries, balances);
    render(<CalendarGrid weeks={weeks} monthAnchor={MONTH} today={AFTER} thresholdCents={THRESHOLD} {...noop} />);
    expect(within(cell('2026-07-25')).getByTitle(/below low-balance threshold/i)).toHaveClass('text-rose-600');
    expect(chipIn(cell('2026-07-25'), 'Today, still low')).toHaveAttribute('data-danger', 'true');
    expect(within(cell('2026-07-26')).getByTitle(/below low-balance threshold/i)).toHaveClass('text-rose-600');
    expect(chipIn(cell('2026-07-26'), 'Tomorrow, still low')).toHaveAttribute('data-danger', 'true');
  });

  test('the agenda view and a day’s detail follow the same rule', () => {
    const { days } = makeWeeks(MONTH, entries, balances);
    const { unmount } = render(<AgendaView days={days} today={AFTER} thresholdCents={THRESHOLD} onAddTransaction={vi.fn()} onEntryClick={vi.fn()} />);
    expect(chipIn(document.body, 'Streaming bill')).not.toHaveAttribute('data-danger');
    expect(chipIn(document.body, 'Overdrawn day')).not.toHaveAttribute('data-danger');
    expect(chipIn(document.body, 'Today, still low')).toHaveAttribute('data-danger', 'true');
    expect(screen.getAllByTitle(/below low-balance threshold/i)).toHaveLength(2); // today and tomorrow — none of the low days before them
    expect(screen.getAllByLabelText('Overdraft warning')).toHaveLength(2); // the 21st and 22nd
    unmount();

    const past: DayData = { date: '2026-07-17', inMonth: true, entries: entries['2026-07-17']!, netCents: -1_000, startBalanceCents: 5_000, endBalanceCents: 4_000 };
    render(<DayDetailPanel day={past} today={AFTER} thresholdCents={THRESHOLD} onClose={vi.fn()} onAddTransaction={vi.fn()} onEntryClick={vi.fn()} />);
    const dialog = screen.getByRole('dialog');
    expect(chipIn(dialog, 'Streaming bill')).not.toHaveAttribute('data-danger');
    expect(within(dialog).getByTitle('Projected end-of-day balance')).toHaveClass('text-slate-600');
  });
});

describe('EntryChip — parsed bank descriptions', () => {
  const display = {
    title: 'Hy-Vee', method: 'Card', location: 'Maple Groves, KS', recurring: false, parsed: true,
    raw: 'DEBIT CARD HY-VEE MAPLE GROVES 1234 MAPLE GROVES KS',
  };
  const entry = { kind: 'transaction' as const, transaction: makeTransaction('2026-07-10', -5_000, display.raw), display };

  test('narrow month-grid chips show just the name; roomy rows add the context', () => {
    const { rerender } = render(<EntryChip entry={entry} today="2026-07-15" onClick={vi.fn()} />);
    expect(screen.getByRole('button')).toHaveTextContent(/^Hy-Vee−\$50\.00$/);
    rerender(<EntryChip entry={entry} today="2026-07-15" onClick={vi.fn()} showContext />);
    expect(screen.getByRole('button')).toHaveTextContent('Hy-VeeMaple Groves, KS');
  });

  test('an entry without a parsed display renders its description as before', () => {
    render(<EntryChip entry={{ kind: 'transaction', transaction: entry.transaction }} today="2026-07-15" onClick={vi.fn()} />);
    expect(screen.getByRole('button')).toHaveTextContent(display.raw);
  });
});
