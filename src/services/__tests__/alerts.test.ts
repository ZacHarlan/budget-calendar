import { describe, expect, test } from 'vitest';
import type { Account, Alert, AlertSettings, EnrichedTransaction, RecurringRule } from '../../types';
import { buildDigest, DEFAULT_ALERT_SETTINGS, desktopNotice, renderDigestEmail, repeatAfterDays, subjectFor } from '../alerts';
import { debtsFrom, defaultBudgetCents, planPayoff } from '../payoff';

const WEDNESDAY = '2026-09-23';
const MONDAY = '2026-09-28';
const settings: AlertSettings = { ...DEFAULT_ALERT_SETTINGS, enabled: true };
const account = (id: number, balance: number, extra: Partial<Account> = {}): Account => ({
  id, name: `A${id}`, startingBalanceCents: balance, startingBalanceDate: '2026-09-20', createdAt: '', ...extra,
});
let ruleId = 1;
const monthly = (description: string, amountCents: number, day: number, category?: string, accountId = 1): RecurringRule => ({
  id: ruleId++, accountId, description, amountCents, frequency: { kind: 'monthlyDay', day }, startDate: '2026-01-01', createdAt: '', ...(category && { category }),
});
const digest = (input: {
  accounts?: Account[];
  rules?: RecurringRule[];
  transactions?: EnrichedTransaction[];
  today?: string;
  settings?: AlertSettings;
  force?: boolean;
  dismissed?: string[];
}) =>
  buildDigest({
    accounts: input.accounts ?? [account(1, 300_000)],
    transactions: input.transactions ?? [],
    rules: input.rules ?? [],
    exceptions: [],
    today: input.today ?? WEDNESDAY,
    thresholdCents: 10_000,
    settings: input.settings ?? settings,
    forceWeekly: input.force,
    dismissedFindings: new Set(input.dismissed ?? []),
  });

describe('buildDigest — what is worth an email', () => {
  test('a balance about to run short within two weeks, named by account', () => {
    const { alerts } = digest({ accounts: [account(1, 50_000, { name: 'Checking' })], rules: [monthly('Rent', -150_000, 1)] });
    expect(alerts).toEqual([
      expect.objectContaining({ kind: 'low-balance', key: 'low|1|2026-W40', date: '2026-10-01', amountCents: -100_000, title: 'Checking may drop to −$1,000.00 on Thu, Oct 1' }),
    ]);
  });

  test('a shortfall more than two weeks out is not an alert yet', () => {
    expect(digest({ accounts: [account(1, 50_000)], rules: [monthly('Rent', -150_000, 20)] }).alerts.filter((a) => a.kind === 'low-balance')).toEqual([]);
  });

  test('REGRESSION: money in savings does not hide an overdraft in checking', () => {
    const accounts = [account(1, 20_000, { name: 'Checking' }), account(2, 1_000_000, { name: 'Savings' })];
    const { alerts } = digest({ accounts, rules: [monthly('Rent', -150_000, 1)] });
    expect(alerts).toEqual([expect.objectContaining({ kind: 'low-balance', key: 'low|1|2026-W40', title: 'Checking may drop to −$1,300.00 on Thu, Oct 1' })]);
    // Ticking both accounts explicitly changes nothing: each is judged on its own.
    expect(digest({ accounts, rules: [monthly('Rent', -150_000, 1)], settings: { ...settings, accountIds: [1, 2] } }).alerts).toHaveLength(1);
  });

  test("bills due tomorrow, keyed by payee and date (never by a proposal's renumbered id)", () => {
    const { alerts } = digest({ today: '2026-10-09', rules: [monthly('Phone Co', -8_000, 10), monthly('Card payment', -75_000, 10, 'Credit Card Payments')] });
    const due = alerts.filter((a) => a.kind === 'bill-due');
    expect(due.map((a) => a.key).sort()).toEqual(['due|1|Card payment|2026-10-10', 'due|1|Phone Co|2026-10-10']);
    expect(due.find((a) => a.title.startsWith('Card'))?.detail).toMatch(/late adds a fee/);
    expect(due.find((a) => a.title.startsWith('Phone'))?.detail).toBeUndefined();
  });

  test('each kind can be switched off', () => {
    const off = { ...settings, lowBalance: false, billsDue: false, overdue: false };
    expect(digest({ accounts: [account(1, 50_000)], rules: [monthly('Rent', -150_000, 24)], settings: off }).alerts).toEqual([]);
  });

  test('a card never gives a low-balance warning; the choice can be narrowed', () => {
    // The card is deeply negative, but it cannot overdraw — no alert from it.
    const accounts = [account(1, 300_000), account(2, -1_200_000, { kind: 'debt' })];
    expect(digest({ accounts }).alerts).toEqual([]);
    // Narrowed to a savings account that is short; the checking account is ignored.
    const narrowed = digest({ accounts: [account(1, 300_000), account(3, 5_000)], rules: [monthly('Transfer', -10_000, 1, undefined, 3)], settings: { ...settings, accountIds: [3] } });
    expect(narrowed.alerts[0]).toMatchObject({ kind: 'low-balance', key: 'low|3|2026-W40' });
  });

  test('cards and loans can be watched too: their bills due are news (every account when none is ticked)', () => {
    const accounts = [account(1, 300_000, { name: 'Checking' }), account(2, -1_200_000, { name: 'Northwind Card', kind: 'debt' })];
    const rules = [monthly('Streamy', -1_599, 24, undefined, 2)]; // on the card, due tomorrow
    expect(digest({ accounts, rules }).alerts).toEqual([expect.objectContaining({ kind: 'bill-due', key: 'due|2|Streamy|2026-09-24' })]);
    // Only checking ticked: the card's bill is not news.
    expect(digest({ accounts, rules, settings: { ...settings, accountIds: [1] } }).alerts).toEqual([]);
  });

  test('only a card watched: its bills, but no cash lines on Monday — and an unwatched checking account is left alone', () => {
    const accounts = [account(1, 20_000, { name: 'Checking' }), account(2, -1_200_000, { name: 'Northwind Card', kind: 'debt' })];
    const result = digest({ today: MONDAY, force: true, accounts, rules: [monthly('Rent', -150_000, 1)], settings: { ...settings, accountIds: [2] } });
    // Checking runs short, but it isn't watched.
    expect(result.alerts.filter((alert) => alert.kind === 'low-balance')).toEqual([]);
    expect(result.weekly).toMatchObject({ safeToSpend: { applicable: false }, lows: [] });
    expect(result.weekly?.balanceCents).toBeUndefined();
    expect(renderDigestEmail(result, 'http://localhost:5173').text).not.toContain('Balance today');
  });

  test("the weekly summary comes on Mondays (or when forced), with safe-to-spend, the week's bills and each account's low", () => {
    expect(digest({}).weekly).toBeUndefined();
    const monday = digest({
      today: MONDAY,
      accounts: [account(1, 300_000, { name: 'Checking' })],
      rules: [monthly('Paycheck', 250_000, 1, 'Income'), monthly('Phone Co', -8_000, 30)],
    });
    expect(monday.weekly).toMatchObject({
      key: 'weekly|2026-W40',
      balanceCents: 300_000,
      billsNextWeek: [{ description: 'Phone Co', date: '2026-09-30', amountCents: -8_000 }],
      lows: [{ accountId: 1, name: 'Checking', date: '2026-09-30', balanceCents: 292_000 }],
    });
    expect(monday.weekly?.safeToSpend).toMatchObject({ applicable: true, untilDate: '2026-10-01' });
    expect(digest({ force: true }).weekly).toBeDefined();
    expect(digest({ today: MONDAY, settings: { ...settings, weekly: false } }).weekly).toBeUndefined();
  });

  test("REGRESSION: the weekly debt-free month is the Debt tab's, from the same default budget", () => {
    const card = account(2, -600_000, { name: 'Northwind Card', kind: 'debt', aprBps: 2_400 });
    const payments = ['2026-07-15', '2026-08-15', '2026-09-15'].map((date, i) => ({
      id: 100 + i, accountId: 2, date, description: 'PAYMENT - THANK YOU', amountCents: 30_000, source: 'simplefin' as const, createdAt: '',
    }));
    const { weekly } = digest({ accounts: [account(1, 300_000), { ...card, startingBalanceDate: MONDAY }], transactions: payments, today: MONDAY });
    const debts = debtsFrom([{ ...card, startingBalanceDate: MONDAY }], payments, MONDAY);
    const tab = planPayoff(debts, defaultBudgetCents(debts), 'avalanche', MONDAY);
    expect(weekly?.debt?.debtFreeMonth).toBe(tab.debtFreeMonth);
    expect(weekly?.debt?.interestCents).toBe(tab.totalInterestCents);
  });
});

describe('repeatAfterDays', () => {
  test('a low balance may be repeated after a week; everything else is said once', () => {
    expect(repeatAfterDays('low|1|2026-W40')).toBe(7);
    expect(repeatAfterDays('overdue|detected|Streamy|out|1|2026-09-10')).toBeNull();
    expect(repeatAfterDays('due|1|Phone Co|2026-10-10')).toBeNull();
    expect(repeatAfterDays('weekly|2026-W40')).toBeNull();
  });
});

describe('renderDigestEmail', () => {
  test('escapes bank-supplied text in the HTML', () => {
    const email = renderDigestEmail(
      { alerts: [{ kind: 'bill-due', key: 'k', title: '<img src=x onerror=alert(1)> is due tomorrow — $5.00' }] },
      'http://localhost:5173',
    );
    expect(email.html).not.toContain('<img');
    expect(email.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(email.text).toContain('<img src=x onerror=alert(1)>'); // plain text is plain
  });

  test('the subject names the most urgent thing', () => {
    const alerts = [
      { kind: 'bill-due' as const, key: 'a', title: 'Phone Co is due tomorrow — $80.00' },
      { kind: 'low-balance' as const, key: 'b', title: 'Checking may drop to −$420.00 on Mon, Oct 5' },
    ];
    expect(subjectFor({ alerts })).toBe('⚠ Checking may drop to −$420.00 on Mon, Oct 5 (+1 more)');
    expect(subjectFor({ alerts: [alerts[0]!] })).toBe('Phone Co is due tomorrow — $80.00');
  });

  test("lists each account's low point in the weekly summary", () => {
    const email = renderDigestEmail(
      {
        alerts: [],
        weekly: {
          key: 'weekly|2026-W40',
          balanceCents: 1_000_000,
          safeToSpend: { applicable: false, amountCents: 0, untilDate: MONDAY, lowDate: MONDAY, lowBalanceCents: 0, thresholdCents: 10_000 },
          billsNextWeek: [],
          lows: [
            { accountId: 1, name: 'Checking', date: '2026-10-01', balanceCents: -130_000 },
            { accountId: 2, name: 'Savings', date: '2026-09-28', balanceCents: 1_000_000 },
          ],
        },
      },
      'http://localhost:5173',
    );
    expect(email.text).toContain('Checking: −$1,300.00 on Thu, Oct 1');
    expect(email.text).toContain('Savings: $10,000.00 on Mon, Sep 28');
  });

  test('links back to the app and says how to turn it off', () => {
    const email = renderDigestEmail({ alerts: [{ kind: 'overdue', key: 'k', title: 'X' }] }, 'http://localhost:5173');
    expect(email.text).toContain('Open Budget Calendar: http://localhost:5173');
    expect(email.html).toContain('href="http://localhost:5173"');
    expect(email.text).toMatch(/turn them off in Settings/);
  });

  test('every item is a bullet: alerts, the week ahead, and the lists inside it', () => {
    const { alerts, weekly } = digest({ accounts: [account(1, 50_000, { name: 'Checking' })], rules: [monthly('Rent', -150_000, 1), monthly('Phone Co', -8_000, 25)], today: MONDAY });
    const email = renderDigestEmail({ alerts, weekly }, 'http://localhost:5173');
    // Each section is a list; nothing is a loose paragraph but the footer.
    expect(email.html.match(/<ul /g)!.length).toBeGreaterThanOrEqual(2);
    expect(email.html.match(/<p /g)).toHaveLength(2); // the link and the note
    expect(email.html).toContain('<li style="font:14px/1.45 system-ui,sans-serif;margin:0 0 6px;color:#1e293b">Balance today:');
    const body = email.text.split('\n\nOpen Budget Calendar')[0]!.split('\n').filter((line) => line.trim());
    for (const line of body) expect(line, line).toMatch(/^(• |  |[A-Z' ]+$)/);
    expect(email.text).toMatch(/\n• 1 bill due this week, \$1,500\.00 in all\n {2}– Thu, Oct 1: Rent \$1,500\.00\n/);
    expect(email.text).toMatch(/\n• Lowest point in the next 30 days\n {2}– Checking: /);
  });
});

describe('buildDigest — subscriptions', () => {
  let txId = 1;
  const charges = (merchant: string, cents: number, dates: string[], accountId = 1): EnrichedTransaction[] =>
    dates.map((date) => ({
      id: txId++, accountId, date, description: merchant.toUpperCase(), amountCents: -cents, source: 'simplefin', createdAt: '', merchant,
      effectiveCategory: 'Subscriptions & Streaming',
    }));
  const months = ['2026-03-15', '2026-04-15', '2026-05-15', '2026-06-15', '2026-07-15', '2026-08-15'];
  const dearer = [...charges('Streamly', 899, months), ...charges('Streamly', 1_049, ['2026-09-15'])];
  const accounts = [account(1, 300_000, { name: 'Checking' }), account(2, -5_000, { name: 'Northwind Card', kind: 'debt' })];
  const ofKind = (alerts: Alert[]) => alerts.filter((alert) => alert.kind === 'price-increase' || alert.kind === 'subscription-overlap');

  test('a subscription that just got dearer: said once, with what it costs a year', () => {
    const { alerts } = digest({ accounts, transactions: dearer });
    expect(ofKind(alerts)).toEqual([
      {
        kind: 'price-increase',
        key: 'price|Streamly|out|1|2026-09-15|1049',
        title: 'Streamly went up: $8.99 → $10.49 a month',
        detail: "$1.50 more (17%), about $18.00 a year — first charged Tue, Sep 15 on Checking. If you didn't agree to it, cancel or ask for the old price.",
        amountCents: -1_049,
        date: '2026-09-15',
      },
    ]);
    expect(repeatAfterDays('price|Streamly|out|1|2026-09-15|1049')).toBeNull();
    expect(subjectFor({ alerts: ofKind(alerts) })).toBe('Streamly went up: $8.99 → $10.49 a month');
  });

  test('paying twice, or for several services alike', () => {
    const transactions = [
      ...charges('Tidal', 1_099, months),
      ...charges('Tidal', 1_099, months.map((date) => date.replace('-15', '-20')), 2),
      ...charges('Peacock', 799, months.map((date) => date.replace('-15', '-03'))),
      ...charges('Paramount+', 1_199, months.map((date) => date.replace('-15', '-08'))),
    ];
    const titles = ofKind(digest({ accounts, transactions, today: '2026-08-25' }).alerts).map((alert) => [alert.kind, alert.title]);
    expect(titles).toEqual([
      ['subscription-overlap', 'Tidal: 2 subscriptions, $21.98 a month together'],
      ['subscription-overlap', '2 video streaming services, $19.98 a month together'],
    ]);
  });

  test('dismissed, switched off, or on an account not watched: not sent', () => {
    expect(ofKind(digest({ accounts, transactions: dearer, dismissed: ['price|Streamly|out|1|2026-09-15|1049'] }).alerts)).toEqual([]);
    expect(ofKind(digest({ accounts, transactions: dearer, settings: { ...settings, subscriptions: false } }).alerts)).toEqual([]);
    expect(ofKind(digest({ accounts, transactions: dearer, settings: { ...settings, accountIds: [2] } }).alerts)).toEqual([]);
    // Settings saved before this alert existed have no switch for it: on by default.
    const { subscriptions: _, ...older } = settings;
    expect(ofKind(digest({ accounts, transactions: dearer, settings: older }).alerts)).toHaveLength(1);
  });
});

describe('desktopNotice', () => {
  const alert = (kind: Alert['kind'], title: string, detail?: string): Alert => ({ kind, key: `${kind}|${title}`, title, ...(detail && { detail }) });

  test('nothing to say is no notification', () => {
    expect(desktopNotice([])).toBeNull();
  });

  test('one alert is the notification: its title, and its advice as the body', () => {
    expect(desktopNotice([alert('bill-due', 'Phone Co is due tomorrow — $80.00')])).toEqual({ title: 'Phone Co is due tomorrow — $80.00', body: '' });
    expect(desktopNotice([alert('overdue', 'Rent hasn\'t gone out yet', 'Check it was paid.')])).toEqual({ title: "Rent hasn't gone out yet", body: 'Check it was paid.' });
  });

  test('several are counted, the most urgent first, three named and the rest counted', () => {
    const notice = desktopNotice([
      alert('price-increase', 'Streamly went up'),
      alert('bill-due', 'Phone Co is due tomorrow'),
      alert('local-deal', 'Dog food is cheaper nearby'),
      alert('low-balance', 'Checking may drop to −$420.00'),
      alert('overdue', 'Rent hasn’t gone out yet'),
    ])!;
    expect(notice.title).toBe('5 things need a look');
    expect(notice.body.split('\n')).toEqual(['Checking may drop to −$420.00', 'Rent hasn’t gone out yet', 'Phone Co is due tomorrow', 'and 2 more']);
  });

  test('bank text with a line break stays on one line', () => {
    expect(desktopNotice([alert('bill-due', 'ACME\n  UTILITIES is due tomorrow')])!.title).toBe('ACME UTILITIES is due tomorrow');
  });
});
