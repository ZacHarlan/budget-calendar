import { describe, expect, test } from 'vitest';
import type { NamedTransaction, RecurringRule } from '../../types';
import { cancelledSeries, endStoppedRules, seriesOfSubscription, stoppedSeries } from '../cancellations';
import { seriesKeyOf } from '../merchantTotals';

const charge = (date: string, displayMerchant = 'Streamy', accountId = 2): NamedTransaction =>
  ({ id: 1, accountId, date, description: displayMerchant.toUpperCase(), amountCents: -1_599, source: 'simplefin', createdAt: '', displayMerchant }) as NamedTransaction;
const series = seriesKeyOf(charge('2026-01-01'));

describe('cancellations', () => {
  test('a subscription key is its payee series plus its first charge, even when the name has a #', () => {
    expect(seriesOfSubscription(`${series}#2025-03-04`)).toBe(series);
    expect(seriesOfSubscription('Shop #12|out|2#2025-03-04')).toBe('Shop #12|out|2');
  });

  test('one series cancelled twice counts from the later day', () => {
    const settings = { cancelledSubscriptions: [{ key: `${series}#2024-01-01`, on: '2026-01-10' }, { key: `${series}#2025-06-01`, on: '2026-03-02' }] };
    expect(cancelledSeries(settings)).toEqual(new Map([[series, '2026-03-02']]));
    expect(cancelledSeries({})).toEqual(new Map());
  });

  test('charges stop at the last one before cancelling; one posted a few days late still counts as before', () => {
    const cancelled = new Map([[series, '2026-03-10']]);
    expect(stoppedSeries(cancelled, [charge('2026-01-12'), charge('2026-02-12')])).toEqual(new Map([[series, '2026-02-12']]));
    expect(stoppedSeries(cancelled, [charge('2026-02-12'), charge('2026-03-12')])).toEqual(new Map([[series, '2026-03-12']]));
    // Never charged before: from the day it was cancelled.
    expect(stoppedSeries(cancelled, [])).toEqual(new Map([[series, '2026-03-10']]));
  });

  test('charged again well after cancelling, the cancellation did not take', () => {
    expect(stoppedSeries(new Map([[series, '2026-03-10']]), [charge('2026-02-12'), charge('2026-04-12')])).toEqual(new Map());
  });

  test('another payee or account is a different series', () => {
    const stopped = stoppedSeries(new Map([[series, '2026-03-10']]), [charge('2026-04-12', 'Other Co'), charge('2026-04-12', 'Streamy', 3)]);
    expect(stopped).toEqual(new Map([[series, '2026-03-10']]));
  });

  test('only rules linked to a stopped series end, and never later than they already did', () => {
    const rule = (id: number, endDate?: string): RecurringRule => ({
      id, accountId: 2, description: 'Streamy', amountCents: -1_599, frequency: { kind: 'monthlyDay', day: 12 }, startDate: '2025-01-12', createdAt: '', ...(endDate && { endDate }),
    });
    const seriesOf = (id: number) => (id === 3 ? 'Someone else|out|2' : series);
    const stopped = new Map([[series, '2026-02-12']]);
    const ended = endStoppedRules([rule(1), rule(2, '2025-12-31'), rule(3)], seriesOf, stopped);
    expect(ended.map((each) => each.endDate)).toEqual(['2026-02-12', '2025-12-31', undefined]);
    expect(endStoppedRules([rule(1)], seriesOf, new Map())[0]!.endDate).toBeUndefined();
  });
});
