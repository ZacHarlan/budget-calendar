import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { CalendarGrid } from '../../src/components/calendar/CalendarGrid';
import { makeOccurrence, makeTransaction, makeWeeks } from './helpers';

const MONTH = '2026-07-01';

function renderGrid(overrides: Partial<Parameters<typeof CalendarGrid>[0]> = {}) {
  const props = {
    weeks: makeWeeks(MONTH).weeks,
    monthAnchor: MONTH,
    today: '2026-07-13',
    thresholdCents: 10_000,
    onMonthChange: vi.fn(),
    onAddTransaction: vi.fn(),
    onOpenDetail: vi.fn(),
    onEntryClick: vi.fn(),
    ...overrides,
  };
  render(<CalendarGrid {...props} />);
  return props;
}

function cell(date: string): HTMLElement {
  const el = document.querySelector(`[data-date="${date}"]`);
  if (!el) throw new Error(`No cell for ${date}`);
  return el as HTMLElement;
}

describe('CalendarGrid', () => {
  test('renders a full grid including dimmed adjacent-month days', () => {
    renderGrid();
    expect(screen.getAllByRole('gridcell')).toHaveLength(35); // July 2026: 5 weeks
    expect(cell('2026-06-28')).toBeInTheDocument(); // leading June day
    expect(cell('2026-08-01')).toBeInTheDocument(); // trailing August day
  });

  test('a day is named by what it shows, in words: "Wednesday, July 1, 0 entries" — never an ISO date', () => {
    renderGrid();
    // The name starts with the visible number's words around it (voice control users say what they see).
    expect(screen.getByRole('gridcell', { name: /^Wednesday, July 1 ?, 0 entries/ })).toBe(cell('2026-07-01'));
    expect(cell('2026-07-01')).not.toHaveAttribute('aria-label');
    expect(screen.queryByRole('gridcell', { name: /2026-07-01/ })).not.toBeInTheDocument();
  });

  test('arrow keys move day focus; Enter opens the day detail', async () => {
    const user = userEvent.setup();
    const props = renderGrid();
    act(() => cell(MONTH).focus());

    await user.keyboard('{ArrowRight}');
    expect(cell('2026-07-02')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(cell('2026-07-09')).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(cell('2026-07-08')).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(props.onOpenDetail).toHaveBeenCalledWith('2026-07-08');
  });

  test('arrowing past the month edge navigates to the adjacent month', async () => {
    const user = userEvent.setup();
    const props = renderGrid();
    act(() => cell('2026-07-31').focus());
    await user.keyboard('{ArrowRight}');
    expect(props.onMonthChange).toHaveBeenCalledWith('2026-08-01');
  });

  test('clicking empty day space starts an add on that date', async () => {
    const user = userEvent.setup();
    const props = renderGrid();
    await user.click(cell('2026-07-10'));
    expect(props.onAddTransaction).toHaveBeenCalledWith('2026-07-10');
  });

  test('shows up to 4 chips with a "+N more" overflow that opens day detail', async () => {
    const user = userEvent.setup();
    const entries = Array.from({ length: 6 }, (_, i) => ({
      kind: 'transaction' as const,
      transaction: makeTransaction('2026-07-10', -1000 - i, `Item ${i}`),
    }));
    const { weeks } = makeWeeks(MONTH, { '2026-07-10': entries });
    const props = renderGrid({ weeks });

    const day = cell('2026-07-10');
    expect(within(day).getByText('+2 more')).toBeInTheDocument();
    expect(within(day).queryByText('Item 5')).not.toBeInTheDocument();

    await user.click(within(day).getByText('+2 more'));
    expect(props.onOpenDetail).toHaveBeenCalledWith('2026-07-10');
  });

  test('recurring occurrences render with the scheduled marker; clicking a chip reports the entry', async () => {
    const user = userEvent.setup();
    const occurrence = makeOccurrence('2026-07-20', -5000, 'Rent (projected)');
    const entry = { kind: 'occurrence' as const, occurrence };
    const { weeks } = makeWeeks(MONTH, { '2026-07-20': [entry] });
    const props = renderGrid({ weeks });

    const day = cell('2026-07-20');
    expect(within(day).getByLabelText('Scheduled recurring')).toBeInTheDocument();
    await user.click(within(day).getByText('Rent (projected)'));
    expect(props.onEntryClick).toHaveBeenCalledWith(entry);
  });

  test('negative balances show the overdraft warning; below-threshold balances render red from today on', () => {
    // Today is the 13th. The 10th really went below zero (marked even though it's over); the 14th is ahead and low.
    const { weeks } = makeWeeks(MONTH, {}, { '2026-07-10': -5_000, '2026-07-11': 4_000, '2026-07-13': 4_000, '2026-07-14': 4_000 });
    renderGrid({ weeks });
    expect(within(cell('2026-07-10')).getByLabelText('Overdraft warning')).toBeInTheDocument();
    expect(within(cell('2026-07-13')).getByTitle(/below low-balance threshold/i)).toHaveClass('text-rose-600');
    expect(within(cell('2026-07-14')).getByTitle(/below low-balance threshold/i)).toHaveClass('text-rose-600');
    // A past day under the threshold (but not below zero) is not a warning any more.
    expect(within(cell('2026-07-11')).getByTitle('Projected end-of-day balance')).toHaveClass('text-slate-600');
  });
});

describe('CalendarGrid — balances that are not cash', () => {
  const negativeWeeks = () =>
    makeWeeks(MONTH, { '2026-07-14': [{ kind: 'occurrence', occurrence: makeOccurrence('2026-07-14', -5_000) }] }, Object.fromEntries(
      makeWeeks(MONTH).days.map((day) => [day.date, -500_000]),
    )).weeks;

  test('a cash balance below zero shows the overdraft warning', () => {
    renderGrid({ weeks: negativeWeeks() });
    expect(within(cell('2026-07-14')).getByLabelText('Overdraft warning')).toBeInTheDocument();
    expect(cell('2026-07-14').querySelector('[data-danger]')).not.toBeNull();
  });

  test('REGRESSION: a card or net-worth view (no threshold) shows no overdraft warnings or danger', () => {
    renderGrid({ weeks: negativeWeeks(), thresholdCents: null });
    expect(screen.queryAllByLabelText('Overdraft warning')).toEqual([]);
    expect(document.querySelector('[data-danger]')).toBeNull();
  });
});
