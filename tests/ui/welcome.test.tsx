import { writeFileSync } from 'node:fs';
import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { App } from '../../src/App';
import { createAccount } from '../../src/db/accountRepo';
import { setDemoData } from '../../src/db/http';
import { getSettings, saveSettings } from '../../src/db/settingsRepo';
import { useWelcome } from '../../src/hooks/useWelcome';
import { getDemoBackend, getTestBackend, simplefinUpstream } from '../support/backend';
import { db } from '../support/testDb';

const CLAIM_URL = 'https://bridge.test/simplefin/claim/welcome-token-789';
const TOKEN = Buffer.from(CLAIM_URL).toString('base64');

const bankFile = () =>
  new File(
    [
      'OFXHEADER:100\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><ACCTID>000123459876</BANKACCTFROM><BANKTRANLIST>\n' +
        '<STMTTRN><DTPOSTED>20260105<TRNAMT>-42.17<FITID>F1<NAME>FABRIKAM MARKET</STMTTRN>\n' +
        '<STMTTRN><DTPOSTED>20260110<TRNAMT>2100.00<FITID>F2<NAME>ACME CORP PAYROLL</STMTTRN>\n' +
        '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
    ],
    'export.ofx',
    { type: 'application/x-ofx' },
  );

const welcome = () => screen.findByRole('heading', { name: 'Welcome' });
const step = (name: string) => screen.findByRole('region', { name });

// "Try the demo" opens the made-up household: build it before the tests, not inside a short wait.
beforeAll(() => getDemoBackend(), 60_000);

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  writeFileSync((await getTestBackend()).envPath, '');
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
  setDemoData(false);
});

describe('the first-run welcome', () => {
  test('a fresh install opens on it: three ways in, the bank connection’s cost said; Skip setup ends it for good', async () => {
    const user = userEvent.setup();
    const first = render(<App />);
    await welcome();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
    const accounts = await step('Your accounts');
    expect(within(accounts).getByRole('button', { name: /Connect your bank.*about \$15 a year/ })).toBeInTheDocument();
    expect(within(accounts).getByRole('button', { name: /Import a bank file.*Free/ })).toBeInTheDocument();
    expect(within(accounts).getByRole('button', { name: /Try the demo/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Skip setup' }));
    expect(await screen.findByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    await waitFor(async () => expect((await getSettings()).setupDone).toBe(true));

    // Not on its own again — but the empty calendar can bring it back.
    first.unmount();
    render(<App />);
    expect(await screen.findByText(/No accounts yet/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Welcome' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Get started' }));
    await welcome();
  });

  test('a bank file brings in the first account, and the welcome carries on (skip AI, skip email) to the calendar', async () => {
    const user = userEvent.setup();
    render(<App />);
    const accounts = await step('Your accounts');
    await user.click(within(accounts).getByRole('button', { name: /Import a bank file/ }));
    // Nothing is here yet: it says where the file comes from (not "older history", not "the bank sync").
    expect(within(accounts).getByText(/look for/)).toHaveTextContent(/Download or Export; choose OFX/);
    expect(within(accounts).queryByText(/Older history/)).not.toBeInTheDocument();
    // Cancel goes back to the three ways in — it never skips ahead to the next step.
    await user.click(within(accounts).getByRole('button', { name: 'Cancel' }));
    expect(within(accounts).getByRole('button', { name: /Import a bank file/ })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'AI (optional)' })).not.toBeInTheDocument();

    await user.click(within(accounts).getByRole('button', { name: /Import a bank file/ }));
    await user.upload(screen.getByLabelText('OFX files'), bankFile());
    await user.click(await screen.findByRole('button', { name: 'Import 2' }));
    // The account is here now; the welcome stays until it's finished.
    expect(await screen.findByText('1 account added: Account (9876).')).toBeInTheDocument();
    // One way on: the step's Next (the import's own Done would be a second blue button doing the same).
    expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));

    const ai = await step('AI (optional)');
    expect(within(ai).getByText(/pay as you go/)).toBeInTheDocument();
    // With nothing set up, the key box's hint is the next step, not a warning.
    expect(within(ai).getByText('Paste an Anthropic API key to connect.')).not.toHaveClass('text-amber-700');
    expect(within(ai).queryByText(/none is saved/)).not.toBeInTheDocument();
    await user.click(within(ai).getByRole('button', { name: 'Skip this step' }));
    const email = await step('Email alerts (optional)');
    expect(within(email).getByText(/Free — it needs a Gmail account with 2-Step Verification/)).toBeInTheDocument();
    await user.click(within(email).getByRole('button', { name: 'Finish' }));

    await user.click(await screen.findByRole('button', { name: 'Accounts: All combined' }));
    expect(await screen.findByRole('checkbox', { name: 'Account (9876)' })).toBeChecked();
    const saved = await getSettings();
    expect(saved.setupDone).toBe(true);
    // Email wasn't set up, so nothing was turned on.
    expect(saved.alerts?.enabled).not.toBe(true);
  });

  test('Connect your bank: the setup token, then Choose accounts opens Sync bank', async () => {
    simplefinUpstream.handler = async (url) => (url === CLAIM_URL ? new Response('https://u:p@bridge.test/simplefin') : new Response('', { status: 404 }));
    const user = userEvent.setup();
    render(<App />);
    await user.click(within(await step('Your accounts')).getByRole('button', { name: /Connect your bank/ }));
    // Only the connection: how often to sync is for Settings.
    expect(screen.queryByLabelText('Sync linked accounts automatically')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Setup token'), `${TOKEN}{Enter}`);
    await user.click(await screen.findByRole('button', { name: 'Choose accounts' }));
    expect(await screen.findByRole('button', { name: 'Fetch from bank' })).toBeInTheDocument();
  });

  test('Gmail set up in the welcome turns the daily email on (unless unticked)', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(within(await step('Your accounts')).getByRole('button', { name: 'Skip this step' }));
    await user.click(within(await step('AI (optional)')).getByRole('button', { name: 'Skip this step' }));
    const email = await step('Email alerts (optional)');
    await user.type(within(email).getByRole('textbox', { name: 'Gmail address' }), 'pat@example.com');
    await user.type(within(email).getByLabelText('App password'), 'abcd efgh ijkl mnop');
    await user.click(within(email).getByRole('button', { name: 'Use this Gmail' }));
    expect(await within(email).findByRole('status')).toHaveTextContent('Gmail is ready: alerts come from pat@example.com.');
    expect(within(email).getByRole('checkbox', { name: /Email me when something needs attention/ })).toBeChecked();
    await user.click(within(email).getByRole('button', { name: 'Finish' }));

    await waitFor(async () => expect(await getSettings()).toMatchObject({ setupDone: true, alerts: { enabled: true, lowBalance: true, sendHour: 7 } }));
  });

  test('Try the demo switches to the made-up household; back on your own data, the welcome is still there', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(within(await step('Your accounts')).getByRole('button', { name: /Try the demo/ }));
    expect(await screen.findByText(/You're looking at a made-up household/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Welcome' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back to my data' }));
    await welcome();
  });

  test('not shown when there are accounts already (an existing install)', async () => {
    await createAccount({ name: 'Checking', startingBalanceCents: 100_000, startingBalanceDate: '2026-07-01', createdAt: '' });
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Accounts: All combined' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Welcome' })).not.toBeInTheDocument();
  });

  test('never in the demo, even with no accounts in view', async () => {
    await saveSettings({ lowBalanceThresholdCents: 10_000 });
    const props = { accountCount: 0, accountsLoading: false };
    const own = renderHook(() => useWelcome({ demo: false, ...props }));
    const demo = renderHook(() => useWelcome({ demo: true, ...props }));
    await waitFor(() => expect(own.result.current.show).toBe(true));
    expect(demo.result.current.show).toBe(false);
  });
});
