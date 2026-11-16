import type { ForecastResult, RecurringRule, WhatIfComparison, WhatIfItem } from '../types';

/**
 * What-if on the forecast: "can we afford a $600 car payment?", "what if a
 * paycheck is $300 smaller?", "a $2,000 repair in March". Each is a pretend
 * item projected alongside the real plan — a one-time amount on a day, or
 * the same amount every month from a day on — and compared with the plan as
 * it stands. Nothing here is ever saved: the items live on the page and are
 * gone when it closes.
 *
 * They are projected by the same engine as everything else (as rules with
 * ids no saved rule or proposal uses), so the comparison differs from the
 * plan by exactly what was typed.
 */

/** Far below any saved rule's id (positive) or a proposal's (small negatives). */
const FIRST_ID = -9_000_001;

/** The items as rules the forecast can project, on an account in view. */
export function whatIfRules(items: WhatIfItem[], accountId: number): RecurringRule[] {
  return items.map((item, index) => {
    const day = Number(item.date.slice(8, 10));
    return {
      id: FIRST_ID - index,
      accountId,
      description: item.label.trim() || 'What if',
      amountCents: item.amountCents,
      frequency: item.kind === 'once' ? { kind: 'everyNMonths', months: 12, day } : { kind: 'monthlyDay', day },
      startDate: item.date,
      // Once: the yearly rhythm never comes round, because the rule ends the day it starts.
      ...(item.kind === 'once' && { endDate: item.date }),
      createdAt: '',
    };
  });
}

/** The plan as it stands beside the plan with the what-ifs (the same horizon, month for month). */
export function compareWhatIf(plan: ForecastResult, withWhatIf: ForecastResult): WhatIfComparison {
  const withByMonth = new Map(withWhatIf.months.map((month) => [month.month, month.endBalanceCents]));
  const months = plan.months.map((month) => {
    const withCents = withByMonth.get(month.month) ?? month.endBalanceCents;
    return { month: month.month, endBalanceCents: month.endBalanceCents, withCents, differenceCents: withCents - month.endBalanceCents };
  });
  return { months, low: plan.low, lowWith: withWhatIf.low, endDifferenceCents: months[months.length - 1]?.differenceCents ?? 0 };
}
