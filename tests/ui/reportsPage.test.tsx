import { writeFileSync } from 'node:fs';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { App } from '../../src/App';
import { ReportsPage } from '../../src/components/reports/ReportsPage';
import { createAccount } from '../../src/db/accountRepo';
import { notifySettingsChanged } from '../../src/db/changeBus';
import { bulkCreateTransactions } from '../../src/db/transactionRepo';
import { addDaysISO, addMonthsISO, monthStartISO, todayISO } from '../../src/services/dateUtils';
import type { AiClient } from '../../server/ai/client';
import { fakeAi, getTestBackend } from '../support/backend';
import { db } from '../support/testDb';
import { goTo } from '../support/navigate';

/** A scripted "model": the UI test never reaches AWS. */
const scriptedAi: AiClient = {
  model: 'anthropic.claude-opus-5',
  async callTool(request) {
    const usage = { inputTokens: 900, outputTokens: 100, requests: 1 };
    if (request.tool.name === 'record_categories') {
      const items = JSON.parse(request.user.slice(request.user.indexOf('['))) as { key: string }[];
      return {
        usage,
        data: request.schema.parse({
          items: items.map(({ key }) =>
            key.includes('PAYROLL')
              ? { key, merchant: 'Acme Corp', category: 'Income', confidence: 0.9 }
              : key.includes('TARGET')
                ? { key, merchant: 'Target', category: 'Shopping', confidence: 0.95 }
                : key.includes('WAL-MART')
                  ? { key, merchant: 'Walmart', category: 'Shopping', confidence: 0.95 }
                  : { key, merchant: 'Hy-Vee', category: 'Groceries', confidence: 0.95 },
          ),
        }),
      };
    }
    return {
      usage,
      data: request.schema.parse({
        summary: 'Groceries were your only spending this period.',
        insights: [{ title: 'Spending is concentrated', detail: 'All of it went to Hy-Vee.', kind: 'warning' }],
        subscriptions: [],
        anomalies: [],
        suggestions: [{ title: 'Set a grocery budget', detail: 'Hy-Vee totals $200.00.', estimatedMonthlySavingsCents: 2_000 }],
      }),
    };
  },
};

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  const accountId = await createAccount({ name: 'Checking', startingBalanceCents: 0, startingBalanceDate: todayISO(), createdAt: new Date().toISOString() });
  const tx = (daysAgo: number, description: string, amountCents: number) =>
    ({ accountId, date: addDaysISO(todayISO(), -daysAgo), description, amountCents, source: 'simplefin' as const, createdAt: new Date().toISOString() });
  await bulkCreateTransactions([
    tx(20, 'DEPOSIT ACH ACME CORP TYPE: PAYROLL ID: 1234567890 CO: ACME CORP', 300_000),
    tx(10, 'DEBIT CARD HY-VEE MAPLE GROVES 1234 MAPLE GROVES KS', -12_000),
    tx(5, 'DEBIT CARD HY-VEE MAPLE GROVES 5678 MAPLE GROVES KS', -8_000),
  ]);
});

const noJump = () => undefined;
const tile = (label: string) => screen.getByText(label, { selector: 'p' }).parentElement!;

describe('ReportsPage', () => {
  test('REGRESSION: names the AI service actually in use, not always Bedrock', async () => {
    writeFileSync((await getTestBackend()).envPath, 'ANTHROPIC_API_KEY=sk-ant-test-0123456789\n');
    render(<ReportsPage onJumpToDate={noJump} />);
    expect(await screen.findByText(/by Claude Opus 5\.5 on the Anthropic API/)).toBeInTheDocument();
    writeFileSync((await getTestBackend()).envPath, '');
  });

  test('without AI: Set up AI opens Settings, and a service connected there is picked up without reloading', async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();
    render(<ReportsPage onJumpToDate={noJump} onOpenSettings={onOpenSettings} />);
    expect(await screen.findByText(/connect an AI service in Settings › AI/)).not.toHaveTextContent(/reload/i);
    await user.click(screen.getByRole('button', { name: 'Set up AI' }));
    expect(onOpenSettings).toHaveBeenCalledOnce();

    // What saving a key in Settings does: the key lands in .env, and settings readers are told.
    writeFileSync((await getTestBackend()).envPath, 'ANTHROPIC_API_KEY=sk-ant-test-0123456789\n');
    act(() => notifySettingsChanged());
    await waitFor(() => expect(screen.queryByText(/connect an AI service/)).not.toBeInTheDocument());
    expect(screen.getByText(/by Claude Opus 5\.5 on the Anthropic API/)).toBeInTheDocument();
    writeFileSync((await getTestBackend()).envPath, '');
  });

  test('figures are live without any AI: shown immediately, and Run explains what is missing', async () => {
    render(<ReportsPage onJumpToDate={noJump} />);
    expect(await screen.findByText(/connect an AI service in Settings › AI/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run AI analysis' })).toBeDisabled();
    // Nothing has been categorized yet, so spending is all "Uncategorized" — but it is there.
    await waitFor(() => expect(tile('Spending')).toHaveTextContent('$200.00'));
    expect(screen.getByText(/3 not yet categorized/)).toBeInTheDocument();
  });

  test('run → progress → the written analysis joins the live figures; apply-categories', async () => {
    fakeAi.client = scriptedAi;
    const user = userEvent.setup();
    render(<ReportsPage onJumpToDate={noJump} />);

    expect(await screen.findByText(/No AI analysis has been written for Last 90 days yet/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Run AI analysis' }));

    // The page polls for the background run; the finished write-up then replaces the progress note.
    expect(await screen.findByText('Groceries were your only spending this period.', {}, { timeout: 8_000 })).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Re-run AI analysis' })).toBeEnabled();

    expect(tile('Income')).toHaveTextContent('$3,000.00');
    expect(tile('Spending')).toHaveTextContent('$200.00');
    // Good/bad is words + an icon, not color alone.
    expect(tile('Net')).toHaveTextContent('+$2,800.00');
    expect(tile('Net')).toHaveTextContent('▲ Saved · 93% of income');

    const categories = screen.getByRole('region', { name: 'Spending by category' });
    // Every bar states its value in words for hover + assistive tech.
    expect(await within(categories).findByRole('img', { name: 'Groceries: $200.00 (100% of spending, 2 transactions)' })).toBeInTheDocument();
    expect(within(categories).queryByText('Income')).not.toBeInTheDocument();

    expect(screen.getByLabelText('Worth attention')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Where the money went' })).getByText(/Hy-Vee/)).toBeInTheDocument();
    expect(screen.getByText(/2,000 tokens in 2 requests/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Apply categories' }));
    expect(await screen.findByText('Updated 3 transactions.')).toBeInTheDocument();
    expect((await db.transactions.toArray()).map((t) => t.category)).toEqual(['Income', 'Groceries', 'Groceries']);
  }, 15_000);

  test('clicking a category shows its actual transactions; picking one goes to the calendar', async () => {
    fakeAi.client = scriptedAi;
    const user = userEvent.setup();
    const jumps: string[] = [];
    render(<ReportsPage onJumpToDate={(date) => jumps.push(date)} />);
    await user.click(await screen.findByRole('button', { name: 'Run AI analysis' }));
    await screen.findByText('Groceries were your only spending this period.', {}, { timeout: 8_000 });

    await user.click(await screen.findByRole('button', { name: /^Groceries .*: show its transactions$/ }));
    const dialog = await screen.findByRole('dialog', { name: /^Groceries — Last 90 days$/ });
    await waitFor(() => expect(dialog).toHaveTextContent('2 transactions · $200.00 spent'));
    const rows = within(dialog).getAllByRole('button', { name: /^(?!Recategorize).*Hy-Vee/ });
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining('−$80.00'), expect.stringContaining('−$120.00')]); // newest first
    expect(rows[0]).toHaveAttribute('title', 'DEBIT CARD HY-VEE MAPLE GROVES 5678 MAPLE GROVES KS'); // the bank text is one hover away

    await user.click(rows[1]!);
    expect(jumps).toEqual([addDaysISO(todayISO(), -10)]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  }, 15_000);

  test('Recategorize fixes a wrong AI category for every transaction like it, and flags the now-stale write-up', async () => {
    fakeAi.client = scriptedAi;
    const user = userEvent.setup();
    render(<ReportsPage onJumpToDate={noJump} />);
    await user.click(await screen.findByRole('button', { name: 'Run AI analysis' }));
    await screen.findByText('Groceries were your only spending this period.', {}, { timeout: 8_000 });
    expect(screen.queryByRole('note')).not.toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: /^Groceries .*: show its transactions$/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click((await within(dialog).findAllByRole('button', { name: 'Recategorize Hy-Vee' }))[0]!);

    const form = within(dialog).getByRole('form', { name: 'Correct merchant and category' });
    expect(within(form).getByText(/DEBIT CARD HY-VEE MAPLE GROVES/)).toBeInTheDocument(); // shows the bank's own text
    const merchant = within(form).getByRole('textbox', { name: 'Merchant name' });
    await user.clear(merchant);
    await user.type(merchant, 'Hy-Vee Pharmacy');
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Category' }), 'Healthcare');
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByRole('status')).toHaveTextContent('Hy-Vee Pharmacy is now Healthcare — applies to all 2 transactions like it');
    // Both rows left Groceries…
    await waitFor(() => expect(dialog).toHaveTextContent('0 transactions'));
    await user.keyboard('{Escape}');

    // …and the page behind it already shows the corrected category, plus an honest note about the older write-up.
    const categories = screen.getByRole('region', { name: 'Spending by category' });
    expect(await within(categories).findByRole('img', { name: /^Healthcare: \$200\.00/ })).toBeInTheDocument();
    expect(within(categories).queryByText('Groceries')).not.toBeInTheDocument();
    expect(await screen.findByRole('note')).toHaveTextContent(/corrected a category after this analysis was written/);
  }, 20_000);

  test('Recategorize can cover only one amount: the other amounts of the same bank text stay where they were', async () => {
    fakeAi.client = scriptedAi;
    const user = userEvent.setup();
    render(<ReportsPage onJumpToDate={noJump} />);
    await user.click(await screen.findByRole('button', { name: 'Run AI analysis' }));
    await screen.findByText('Groceries were your only spending this period.', {}, { timeout: 8_000 });

    await user.click(await screen.findByRole('button', { name: /^Groceries .*: show its transactions$/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click((await within(dialog).findAllByRole('button', { name: 'Recategorize Hy-Vee' }))[0]!);
    const form = within(dialog).getByRole('form', { name: 'Correct merchant and category' });
    const only = within(form).getByRole('radio', { name: /^Only ones for exactly \$(120|80)\.00$/ });
    const amount = only.closest('label')!.textContent!.match(/\$\d+\.\d\d/)![0];
    await user.click(only);
    // One kind's name is shared by every amount, so it isn't asked for here.
    expect(within(form).queryByRole('textbox', { name: 'Merchant name' })).not.toBeInTheDocument();
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Category' }), 'Healthcare');
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByRole('status')).toHaveTextContent(`${amount} ones like this are now Healthcare — 1 so far`);
    await waitFor(() => expect(dialog).toHaveTextContent('1 transaction'));
    const rows = await db.transactions.toArray();
    const [chosen, other] = amount === '$120.00' ? [-12_000, -8_000] : [-8_000, -12_000];
    expect(rows.find((row) => row.amountCents === chosen)?.category).toBe('Healthcare');
    expect(rows.find((row) => row.amountCents === other)?.category).toBeUndefined();
  }, 20_000);

  test('filtering by month is instant and NEVER calls the model', async () => {
    const calls: string[] = [];
    fakeAi.client = { ...scriptedAi, callTool: (request) => { calls.push(request.tool.name); return scriptedAi.callTool(request); } };
    const user = userEvent.setup();
    render(<ReportsPage onJumpToDate={noJump} />);
    await waitFor(() => expect(tile('Spending')).toHaveTextContent('$200.00'));

    const picker = screen.getByRole('combobox', { name: 'Report period' });
    expect(within(picker).getByRole('group', { name: 'By month' })).toBeInTheDocument();
    expect(within(picker).getAllByRole('option')).toHaveLength(16); // 12 months + 4 trailing windows

    // A month with nothing in it (the seed data is all within the last 20 days).
    const longAgo = `month:${addMonthsISO(monthStartISO(todayISO()), -6).slice(0, 7)}`;
    await user.selectOptions(picker, longAgo);
    expect(await screen.findByText(/^No transactions in /)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run AI analysis' })).toBeDisabled();

    // Back to a window that has them: figures return, with no AI analysis for it.
    await user.selectOptions(picker, 'trailing:30');
    await waitFor(() => expect(tile('Spending')).toHaveTextContent('$200.00'));
    expect(screen.getByText(/No AI analysis has been written for Last 30 days yet/)).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  test('a failed run shows the server\'s message, and the live figures stay', async () => {
    fakeAi.client = { model: 'm', callTool: async () => { throw new Error('boom'); } };
    const user = userEvent.setup();
    render(<ReportsPage onJumpToDate={noJump} />);
    await user.click(await screen.findByRole('button', { name: 'Run AI analysis' }));
    expect(await screen.findByRole('alert', {}, { timeout: 8_000 })).toHaveTextContent('The analysis hit an unexpected error.');
    expect(tile('Spending')).toHaveTextContent('$200.00');
  }, 15_000);
});

describe('category drill-down — what each store cost', () => {
  /** Shopping at three stores, one of them twice, plus a refund. */
  beforeEach(async () => {
    const accountId = (await db.accounts.toArray())[0]!.id!;
    const tx = (daysAgo: number, description: string, amountCents: number) =>
      ({ accountId, date: addDaysISO(todayISO(), -daysAgo), description, amountCents, source: 'simplefin' as const, createdAt: new Date().toISOString() });
    await bulkCreateTransactions([
      tx(9, 'WITHDRAWAL POS #123456 TARGET T-1234 MAPLE GROVES KS', -4_000),
      tx(8, 'WITHDRAWAL POS #123456 TARGET T-5678 MAPLE GROVES KS', -8_000),
      tx(7, 'WITHDRAWAL POS #123456 WAL-MART #1234 ELMORE KS', -6_000),
      tx(6, 'WITHDRAWAL ADJUSTMENT DEBIT CARD CREDIT VOUCHER TARGET T-1234 MAPLE GROVES KS', 1_500),
    ]);
    fakeAi.client = scriptedAi;
  });

  const openShopping = async (user: ReturnType<typeof userEvent.setup>) => {
    render(<ReportsPage onJumpToDate={noJump} />);
    await user.click(await screen.findByRole('button', { name: 'Run AI analysis' }));
    await screen.findByRole('button', { name: /^Shopping .*: show its transactions$/ }, { timeout: 8_000 });
    await user.click(screen.getByRole('button', { name: /^Shopping .*: show its transactions$/ }));
    return screen.findByRole('dialog', { name: /^Shopping — / });
  };

  test('groups the category by store, biggest first, netting refunds', async () => {
    const user = userEvent.setup();
    const dialog = await openShopping(user);

    const stores = within(dialog).getByRole('region', { name: 'By store' });
    const rows = within(stores).getAllByRole('button');
    // Target: $120 − $15 back = $105 across 3; Walmart $60 across 1.
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Target: $105.00 over 3 transactions',
      'Walmart: $60.00 over 1 transaction',
    ]);
    expect(rows[0]).toHaveTextContent('$15.00 back');
    // The header still accounts for every transaction in the category.
    expect(dialog).toHaveTextContent('4 transactions · $180.00 spent · $15.00 refunded · 2 places');
    expect(within(dialog).getAllByRole('button', { name: /Recategorize/ })).toHaveLength(4);
  }, 15_000);

  test('clicking a store narrows the list to it, and back again', async () => {
    const user = userEvent.setup();
    const dialog = await openShopping(user);
    const stores = within(dialog).getByRole('region', { name: 'By store' });

    const walmart = within(stores).getByRole('button', { name: /^Walmart:/ });
    await user.click(walmart);
    expect(walmart).toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog).getAllByRole('button', { name: /Recategorize/ })).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: 'Recategorize Walmart' })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Show all 4' }));
    expect(walmart).toHaveAttribute('aria-pressed', 'false');
    expect(within(dialog).getAllByRole('button', { name: /Recategorize/ })).toHaveLength(4);

    // Clicking the same store twice also clears the filter.
    await user.click(walmart);
    await user.click(walmart);
    expect(within(dialog).getAllByRole('button', { name: /Recategorize/ })).toHaveLength(4);
  }, 15_000);

  test('a single-store category shows no breakdown, just its transactions', async () => {
    const user = userEvent.setup();
    render(<ReportsPage onJumpToDate={noJump} />);
    await user.click(await screen.findByRole('button', { name: 'Run AI analysis' }));
    await screen.findByRole('button', { name: /^Groceries .*: show its transactions$/ }, { timeout: 8_000 });
    await user.click(screen.getByRole('button', { name: /^Groceries .*: show its transactions$/ }));

    const dialog = await screen.findByRole('dialog', { name: /^Groceries — / });
    expect(within(dialog).queryByRole('region', { name: 'By store' })).not.toBeInTheDocument();
    expect(within(dialog).getAllByRole('button', { name: /Recategorize/ })).toHaveLength(2);
  }, 15_000);

  test('store names appear before any AI run, parsed from the bank text', async () => {
    fakeAi.client = null;
    render(<ReportsPage onJumpToDate={noJump} />);
    // Everything is Uncategorized until the AI runs — the breakdown still names the stores.
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Uncategorized .*: show its transactions$/ }));

    const stores = within(await screen.findByRole('dialog')).getByRole('region', { name: 'By store' });
    const names = within(stores).getAllByRole('button').map((row) => row.getAttribute('aria-label')?.split(':')[0]);
    expect(names).toContain('Target');
    expect(names).toContain('Hy-Vee');
    expect(names).not.toContain('WITHDRAWAL POS #123456 TARGET T-1234 MAPLE GROVES KS');
  }, 15_000);
});

describe('App navigation', () => {
  test('the Reports tab swaps the calendar for the report page and back', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByLabelText('Month agenda')).toBeInTheDocument();

    await goTo(user, 'Reports');
    expect(await screen.findByRole('heading', { name: /Spending report/ })).toBeInTheDocument();
    expect(screen.queryByLabelText('Month agenda')).not.toBeInTheDocument();

    await goTo(user, 'Calendar');
    expect(await screen.findByLabelText('Month agenda')).toBeInTheDocument();
  });
});
