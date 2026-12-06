import { readFileSync, writeFileSync } from 'node:fs';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { GmailReturnBanner } from '../../src/components/settings/GmailReturnBanner';
import { SettingsModal } from '../../src/components/settings/SettingsModal';
import { createAccount } from '../../src/db/accountRepo';
import { getAiPrompts } from '../../src/db/aiRepo';
import { getSettings, saveSettings } from '../../src/db/settingsRepo';
import { bedrockUpstream, fakeAi, getTestBackend, googleUpstream, smtpUpstream } from '../support/backend';
import { db } from '../support/testDb';

const navigation = vi.hoisted(() => ({ leaveAppFor: vi.fn() }));
vi.mock('../../src/hooks/navigation', () => navigation);

const writeEnv = async (content: string) => writeFileSync((await getTestBackend()).envPath, content);

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await writeEnv('');
});

afterEach(() => {
  navigation.leaveAppFor.mockClear();
});

describe('SettingsModal — loading', () => {
  test('Save never writes placeholder values over the saved settings', async () => {
    await saveSettings({ lowBalanceThresholdCents: 25_000, autoCategorize: false });
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await getSettings()).toMatchObject({ lowBalanceThresholdCents: 25_000, autoCategorize: false }));
  });
});

describe('SettingsModal — chat instructions', () => {
  test('typed here beside the built-in ones, and saved with the other settings', async () => {
    await saveSettings({ lowBalanceThresholdCents: 25_000 });
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<SettingsModal onClose={onClose} section="chat" />);
    const box = await screen.findByRole('textbox', { name: 'Chat instructions' });
    expect(await screen.findByText(/The app's built-in instructions/)).toBeInTheDocument();
    await user.type(box, 'Be blunt. We are saving for a house.');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await getSettings()).toMatchObject({ lowBalanceThresholdCents: 25_000, chatInstructions: 'Be blunt. We are saving for a house.' }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('SettingsModal — AI prompts', () => {
  test('each job’s prompt opens on its built-in text with the rules shown; an edit is saved, and Reset puts the built-in back', async () => {
    const user = userEvent.setup();
    const closed = vi.fn();
    const { unmount } = render(<SettingsModal onClose={closed} section="ai" />);
    await user.click(await screen.findByText('Report write-up'));
    const editor = screen.getByLabelText('Report write-up prompt') as HTMLTextAreaElement;
    expect(editor.value).toMatch(/^You are a careful personal-finance analyst/);
    expect(screen.getByText(/never recompute, estimate or invent a figure/)).toBeInTheDocument();
    expect(screen.queryByText('Edited')).not.toBeInTheDocument();

    await user.clear(editor);
    await user.type(editor, 'Write for a teenager.');
    expect(screen.getByText('Edited')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect((await getAiPrompts()).saved).toEqual({ insights: 'Write for a teenager.' });
    // Kept apart from the other settings.
    expect(await getSettings()).not.toHaveProperty('aiPrompts');

    unmount();
    closed.mockClear();
    render(<SettingsModal onClose={closed} section="ai" />);
    await user.click(await screen.findByText(/^Report write-up/));
    expect(screen.getByLabelText('Report write-up prompt')).toHaveValue('Write for a teenager.');
    await user.click(screen.getByRole('button', { name: 'Reset to built-in' }));
    expect((screen.getByLabelText('Report write-up prompt') as HTMLTextAreaElement).value).toMatch(/^You are a careful personal-finance analyst/);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect((await getAiPrompts()).saved).toEqual({});
  });

  test('a prompt left as built is not saved, so it keeps following the built-in one', async () => {
    const user = userEvent.setup();
    const closed = vi.fn();
    render(<SettingsModal onClose={closed} section="ai" />);
    await user.click(await screen.findByText('Reading receipts'));
    await user.type(screen.getByLabelText('Reading receipts prompt'), ' ');
    await user.clear(screen.getByLabelText('Low balance threshold ($)'));
    await user.type(screen.getByLabelText('Low balance threshold ($)'), '300');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect((await getSettings()).lowBalanceThresholdCents).toBe(30_000);
    expect((await getAiPrompts()).saved).toEqual({});
  });
});

describe('SettingsModal — email alerts', () => {
  test('not set up: two plain steps — the link, then the address and app password typed right here', async () => {
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    expect(await screen.findByText(/Set up in two steps/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Google app passwords' })).toHaveAttribute('href', 'https://myaccount.google.com/apppasswords');
    expect(screen.queryByRole('button', { name: 'Connect Gmail' })).not.toBeInTheDocument();

    // A wrong password is refused before anything is saved.
    await user.type(screen.getByRole('textbox', { name: 'Gmail address' }), 'pat@example.com');
    await user.type(screen.getByLabelText('App password'), 'too short');
    await user.click(screen.getByRole('button', { name: 'Use this Gmail' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/16 letters/);
    expect(readFileSync((await getTestBackend()).envPath, 'utf8')).not.toContain('GMAIL_APP_PASSWORD');

    await user.clear(screen.getByLabelText('App password'));
    await user.type(screen.getByLabelText('App password'), 'abcd efgh ijkl mnop');
    await user.click(screen.getByRole('button', { name: 'Use this Gmail' }));
    expect(await screen.findByText('pat@example.com')).toBeInTheDocument();
    // Kept on the server, in .env; the screen never shows it again.
    expect(readFileSync((await getTestBackend()).envPath, 'utf8')).toMatch(/GMAIL_APP_PASSWORD=abcdefghijklmnop/);
    expect(document.body.textContent).not.toContain('abcdefghijklmnop');

    await user.click(screen.getByRole('button', { name: 'Send test email' }));
    expect(await screen.findByText('Test email sent — check your inbox.')).toBeInTheDocument();
    expect(smtpUpstream.sent).toHaveLength(1);
    expect(smtpUpstream.sent[0]!.auth).toEqual({ user: 'pat@example.com', pass: 'abcdefghijklmnop' });
    expect(smtpUpstream.sent[0]!.message.to).toEqual(['pat@example.com']);
  });

  test('lines added to .env by hand are picked up by Check again', async () => {
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    await screen.findByText(/Set up in two steps/);
    await writeEnv('GMAIL_ADDRESS=pat@example.com\nGMAIL_APP_PASSWORD=abcd efgh ijkl mnop\n');
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('pat@example.com')).toBeInTheDocument();
  });

  test('a rejected app password says exactly what to do', async () => {
    await writeEnv('GMAIL_ADDRESS=pat@example.com\nGMAIL_APP_PASSWORD=wrongwrongwrongw\n');
    smtpUpstream.fail = { code: 'EAUTH', responseCode: 535 };
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    await user.click(await screen.findByRole('button', { name: 'Send test email' }));
    expect((await screen.findAllByText(/didn't accept the app password/)).length).toBeGreaterThan(0);
  });

  test('with nothing changed, Connect Gmail goes straight to Google and saves nothing', async () => {
    await writeEnv('GOOGLE_CLIENT_ID=client\n');
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    await user.click(await screen.findByRole('button', { name: 'Connect Gmail' }));
    await waitFor(() => expect(navigation.leaveAppFor).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/accounts\.google\.com\//)));
    expect((await getSettings()).alerts).toBeUndefined();
  });

  test('REGRESSION: with changes on screen, the button says it saves them — and does, before leaving', async () => {
    await writeEnv('GOOGLE_CLIENT_ID=client\n');
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    await user.click(await screen.findByRole('checkbox', { name: /Email me when something needs attention/ }));
    expect(screen.queryByRole('button', { name: 'Connect Gmail' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save & connect Gmail' }));
    await waitFor(() => expect(navigation.leaveAppFor).toHaveBeenCalled());
    expect((await getSettings()).alerts).toMatchObject({ enabled: true });
  });

  test('REGRESSION: connecting from demo mode asks Google to send the app back to demo mode', async () => {
    await writeEnv('GOOGLE_CLIENT_ID=client\n');
    window.history.replaceState(null, '', '/?demo');
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    await user.click(await screen.findByRole('button', { name: 'Connect Gmail' }));
    await waitFor(() => expect(navigation.leaveAppFor).toHaveBeenCalled());
    const state = new URL(navigation.leaveAppFor.mock.calls[0]![0] as string).searchParams.get('state');
    expect((await getTestBackend()).gmail.startedInDemo(state)).toBe(true);
    window.history.replaceState(null, '', '/');
  });

  test('REGRESSION: a test email uses what is on screen, saves nothing — and Cancel still cancels', async () => {
    await writeEnv('GOOGLE_CLIENT_ID=client\nGMAIL_REFRESH_TOKEN=rt\nGMAIL_ADDRESS=pat@example.com\n');
    const sent: string[] = [];
    googleUpstream.handler = async (url, init) => {
      if (url.includes('/token')) return Response.json({ access_token: 'at', expires_in: 3600 });
      sent.push(Buffer.from(JSON.parse(init!.body as string).raw, 'base64url').toString('utf8'));
      return Response.json({ id: 'm' });
    };
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<SettingsModal onClose={onClose} section="email" />);
    expect(await screen.findByText('pat@example.com')).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: /Email me when something needs attention/ }));
    await user.type(screen.getByRole('textbox', { name: 'Add an email address' }), 'draft@example.com');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Send from' }), '6');
    await user.click(screen.getByRole('button', { name: 'Send test email' }));

    expect(await screen.findByText('Test email sent — check your inbox.')).toBeInTheDocument();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^To: draft@example\.com/m); // typed, not even added: still who it goes to
    expect(await screen.findByText(/Last test .*: sent/)).toBeInTheDocument();
    expect((await getSettings()).alerts).toBeUndefined(); // nothing saved…

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect((await getSettings()).alerts).toBeUndefined(); // …and Cancel kept it that way
  });

  test('saving keeps what was chosen', async () => {
    await writeEnv('GOOGLE_CLIENT_ID=client\nGMAIL_REFRESH_TOKEN=rt\nGMAIL_ADDRESS=pat@example.com\n');
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    await user.click(await screen.findByRole('checkbox', { name: /Email me when something needs attention/ }));
    await user.click(screen.getByRole('checkbox', { name: /Bills due tomorrow/ }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Send from' }), '6');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await getSettings()).alerts).toMatchObject({ enabled: true, billsDue: false, sendHour: 6 }));
  });

  test('REGRESSION: a double click sends one test email', async () => {
    await writeEnv('GOOGLE_CLIENT_ID=client\nGMAIL_REFRESH_TOKEN=rt\nGMAIL_ADDRESS=pat@example.com\n');
    let sends = 0;
    googleUpstream.handler = async (url) => {
      if (url.includes('/token')) return Response.json({ access_token: 'at', expires_in: 3600 });
      sends += 1;
      // A real send takes a moment: long enough for the second click to land while the first is in flight.
      await new Promise((resolve) => setTimeout(resolve, 150));
      return Response.json({ id: 'm' });
    };
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    await user.dblClick(await screen.findByRole('button', { name: 'Send test email' }));
    expect(await screen.findByText('Test email sent — check your inbox.')).toBeInTheDocument();
    expect(sends).toBe(1);
  });

  test('REGRESSION: an address the server would refuse is refused on screen first', async () => {
    await writeEnv('GOOGLE_CLIENT_ID=client\nGMAIL_REFRESH_TOKEN=rt\nGMAIL_ADDRESS=pat@example.com\n');
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    await user.click(await screen.findByRole('checkbox', { name: /Email me when something needs attention/ }));
    // Passes a loose "x@y.z" check, but is not a sendable address.
    await user.type(screen.getByRole('textbox', { name: 'Add an email address' }), 'me@example..com');
    await user.click(screen.getByRole('button', { name: 'Send test email' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(`"me@example..com" isn't an email address`);
    expect(googleUpstream.calls).toHaveLength(0);
  });

  test('refuses a malformed recipient before saving or sending', async () => {
    await writeEnv('GOOGLE_CLIENT_ID=client\nGMAIL_REFRESH_TOKEN=rt\nGMAIL_ADDRESS=pat@example.com\n');
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    await user.click(await screen.findByRole('checkbox', { name: /Email me when something needs attention/ }));
    await user.type(screen.getByRole('textbox', { name: 'Add an email address' }), 'not-an-address');
    // The bad one is named, whichever button was used.
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(`"not-an-address" isn't an email address.`);
    expect(screen.queryByRole('list', { name: 'Recipients' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(`"not-an-address" isn't an email address.`);
    await user.click(screen.getByRole('button', { name: 'Send test email' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(`"not-an-address" isn't an email address`);
    expect((await getSettings()).alerts).toBeUndefined();
    expect(googleUpstream.calls).toHaveLength(0);
  });

  test('several people: added one by one (Add or Enter), removable, all on the one email, saved and shown again', async () => {
    await writeEnv('GMAIL_ADDRESS=pat@example.com\nGMAIL_APP_PASSWORD=abcd efgh ijkl mnop\n');
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { unmount } = render(<SettingsModal onClose={onClose} section="email" />);
    await user.click(await screen.findByRole('checkbox', { name: /Email me when something needs attention/ }));
    expect(screen.getByText(/Nobody added yet: alerts go to pat@example\.com/)).toBeInTheDocument();

    const box = screen.getByRole('textbox', { name: 'Add an email address' });
    await user.type(box, 'pat@example.com');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.type(box, 'partner@example.com{Enter}'); // Enter adds — it does not save and close
    await user.type(box, 'extra@example.com{Enter}');
    await user.type(box, 'PAT@example.com{Enter}'); // the same person again
    expect(onClose).not.toHaveBeenCalled();
    const list = screen.getByRole('list', { name: 'Recipients' });
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent?.replace('×', ''))).toEqual([
      'pat@example.com',
      'partner@example.com',
      'extra@example.com',
    ]);
    await user.click(screen.getByRole('button', { name: 'Remove extra@example.com' }));

    await user.click(screen.getByRole('button', { name: 'Send test email' }));
    expect(await screen.findByText('Test email sent — check your inbox.')).toBeInTheDocument();
    expect(smtpUpstream.sent.map((email) => email.message.to)).toEqual([['pat@example.com', 'partner@example.com']]);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await getSettings()).alerts?.recipients).toEqual(['pat@example.com', 'partner@example.com']));
    unmount();
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    const again = await screen.findByRole('list', { name: 'Recipients' });
    expect(within(again).getAllByRole('listitem')).toHaveLength(2);
  });

  test('disconnect forgets the Gmail grant', async () => {
    await writeEnv('GOOGLE_CLIENT_ID=client\nGMAIL_REFRESH_TOKEN=rt\nGMAIL_ADDRESS=pat@example.com\n');
    googleUpstream.handler = async () => new Response('', { status: 200 });
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByRole('button', { name: 'Connect Gmail' })).toBeInTheDocument();
  });
});

describe('SettingsModal — requests', () => {
  test('REGRESSION: opening Settings asks for the email status once', async () => {
    const realFetch = globalThis.fetch;
    let statusRequests = 0;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('alerts/status')) statusRequests += 1;
      return realFetch(input, init);
    });
    render(<SettingsModal onClose={vi.fn()} />);
    await screen.findByText(/Set up in two steps/);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(statusRequests).toBe(1);
    spy.mockRestore();
  });
});

describe('SettingsModal — when the settings cannot be read', () => {
  test('REGRESSION: says so, with a way to try again, instead of "Loading…" forever', async () => {
    const realFetch = globalThis.fetch;
    let failures = 1;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('getSettings') && failures-- > 0) throw new TypeError('network down');
      return realFetch(input, init);
    });
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded/);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
    spy.mockRestore();
  });
});

describe('GmailReturnBanner', () => {
  test('shows what happened at Google once, and cleans the address bar', async () => {
    window.history.replaceState(null, '', '/?gmail=error&reason=denied');
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();
    render(<GmailReturnBanner onOpenSettings={onOpenSettings} />);
    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent('Gmail access was not granted.');
    expect(window.location.search).toBe('');
    await user.click(within(banner).getByRole('button', { name: 'Open settings' }));
    expect(onOpenSettings).toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('REGRESSION: text in the address is never shown — only the app\u2019s own words for known outcomes', () => {
    window.history.replaceState(null, '', '/?gmail=error&message=Call%20555-0100%20to%20verify%20your%20account');
    render(<GmailReturnBanner onOpenSettings={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Connecting Gmail failed. Try again.');
    expect(screen.getByRole('alert')).not.toHaveTextContent(/555/);
  });

  test('keeps demo mode in the address while cleaning up', () => {
    window.history.replaceState(null, '', '/?gmail=connected&demo');
    render(<GmailReturnBanner onOpenSettings={vi.fn()} />);
    expect(window.location.search).toBe('?demo');
    window.history.replaceState(null, '', '/');
  });

  test('says nothing on a normal visit', () => {
    window.history.replaceState(null, '', '/');
    const { container } = render(<GmailReturnBanner onOpenSettings={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('SettingsModal — categorize on sync', () => {
  test('is on by default and can be switched off', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<SettingsModal onClose={onClose} section="ai" />);
    const toggle = await screen.findByRole('checkbox', { name: /Categorize new transactions automatically/ });
    await waitFor(() => expect(toggle).toBeChecked());

    await user.click(toggle);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect((await getSettings()).autoCategorize).toBe(false);
  });
});

describe('SettingsModal — AI model', () => {
  test('lists the Claude models Bedrock offers; the pick is saved, and Default hands it back to .env', async () => {
    fakeAi.client = { model: 'anthropic.claude-opus-5', callTool: async () => { throw new Error('not used'); } };
    bedrockUpstream.handler = async () => Response.json({ data: ['anthropic.claude-opus-5', 'anthropic.claude-opus-5-5', 'amazon.titan-text'].map((id) => ({ id })) });
    const user = userEvent.setup();
    const { unmount } = render(<SettingsModal onClose={vi.fn()} section="ai" />);

    const picker = await screen.findByRole('combobox', { name: 'AI model' });
    await screen.findByRole('option', { name: 'Claude Opus 5.5' });
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['Default — Claude Opus 5', 'Claude Opus 5.5', 'Claude Opus 5']);
    await user.selectOptions(picker, 'anthropic.claude-opus-5-5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await getSettings()).aiModel).toBe('anthropic.claude-opus-5-5'));

    unmount();
    render(<SettingsModal onClose={vi.fn()} section="ai" />);
    const again = await screen.findByRole('combobox', { name: 'AI model' });
    await waitFor(() => expect(again).toHaveValue('anthropic.claude-opus-5-5'));
    await user.selectOptions(again, '');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await getSettings()).aiModel).toBeUndefined());
  });

  test('without a Bedrock token it says what to add, and still offers the default', async () => {
    render(<SettingsModal onClose={vi.fn()} section="ai" />);
    expect(await screen.findByText(/Connect an AI service in Settings/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'AI model' })).toHaveValue('');
    expect(bedrockUpstream.calls).toHaveLength(0);
  });
});

describe('SettingsModal — AI connection', () => {
  // (The Anthropic and OpenAI SDKs won't start in this simulated browser, so the UI is exercised with Bedrock;
  // their listings are covered in tests/server/aiConnection.test.ts.)
  test('pick a service, paste its key: saved to .env, checked, and its models listed — the key is never shown again', async () => {
    bedrockUpstream.handler = async () => Response.json({ data: ['anthropic.claude-opus-5', 'anthropic.claude-opus-5-5', 'amazon.titan-text'].map((id) => ({ id })) });
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="ai" />);
    expect(await screen.findByText(/not set up — AI reports, the chat and receipt reading need one/)).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Amazon Bedrock (Claude)' }));
    expect(screen.getByLabelText('AWS region')).toHaveValue('us-east-1');
    await user.type(screen.getByLabelText('Bedrock API key'), 'ABSKtestbedrockkey0123456789');
    await user.click(screen.getByRole('button', { name: 'Save key' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Connected — the key works.');
    expect(screen.getByText('Amazon Bedrock (Claude), using Claude Opus 5.')).toBeInTheDocument();
    expect(screen.getByLabelText('Bedrock API key')).toHaveValue('');
    expect(screen.getByLabelText('Bedrock API key')).toHaveAttribute('placeholder', 'Saved — paste a new key to replace it');
    expect(document.body.innerHTML).not.toContain('ABSKtestbedrockkey0123456789');
    const env = readFileSync((await getTestBackend()).envPath, 'utf8');
    expect(env).toMatch(/^AI_PROVIDER=bedrock$/m);
    expect(env).toMatch(/^AWS_BEARER_TOKEN_BEDROCK=ABSKtestbedrockkey0123456789$/m);
    expect(env).toMatch(/^AWS_REGION=us-east-1$/m);
    expect(bedrockUpstream.calls[0]!.url).toBe('https://bedrock-mantle.us-east-1.api.aws/v1/models');
    const picker = screen.getByRole('combobox', { name: 'AI model' });
    await waitFor(() => expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['Default — Claude Opus 5', 'Claude Opus 5.5', 'Claude Opus 5']));

    await user.click(screen.getByRole('button', { name: 'Remove key' }));
    expect(await screen.findByText(/not set up/)).toBeInTheDocument();
    expect(readFileSync((await getTestBackend()).envPath, 'utf8')).toMatch(/^AWS_BEARER_TOKEN_BEDROCK=$/m);
  });

  test('REGRESSION: a service with no key saved can’t be switched to without one — the connected one keeps working', async () => {
    await writeEnv('AI_PROVIDER=bedrock\nAWS_BEARER_TOKEN_BEDROCK=ABSKsavedbedrockkey0123456789\n');
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="ai" />);
    await screen.findByText('Amazon Bedrock (Claude), using Claude Opus 5.');
    await user.click(screen.getByRole('radio', { name: 'OpenAI' }));
    expect(screen.getByRole('button', { name: 'Use this service' })).toBeDisabled();
    expect(screen.getByText(/Paste an OpenAI API key to switch/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('OpenAI API key'), 'x{Enter}');
    expect(readFileSync((await getTestBackend()).envPath, 'utf8')).toMatch(/^AI_PROVIDER=bedrock$/m);
  });

  test('REGRESSION: Bedrock’s region can be changed on its own; Enter in a setup box never closes Settings', async () => {
    await writeEnv('AI_PROVIDER=bedrock\nAWS_BEARER_TOKEN_BEDROCK=ABSKsavedbedrockkey0123456789\nAWS_REGION=us-east-2\n');
    bedrockUpstream.handler = async () => Response.json({ data: [{ id: 'anthropic.claude-opus-5-5' }] });
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<SettingsModal onClose={onClose} section="ai" />);
    const region = await screen.findByLabelText('AWS region');
    await waitFor(() => expect(region).toHaveValue('us-east-2'));
    expect(screen.getByRole('button', { name: 'Use this service' })).toBeDisabled();
    await user.clear(region);
    await user.type(region, 'us-east-1{Enter}');
    expect(await screen.findByRole('status')).toHaveTextContent('Saved — the connection works.');
    expect(readFileSync((await getTestBackend()).envPath, 'utf8')).toMatch(/^AWS_REGION=us-east-1$/m);
    expect(onClose).not.toHaveBeenCalled();

    // The Gmail address box too: Enter goes on to the password, it doesn't save and close.
    await user.type(screen.getByLabelText('Gmail address'), 'pat@example.com{Enter}');
    expect(screen.getByLabelText('App password')).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
  });

  test('REGRESSION: with nothing set up, the recommended service is offered — not the server’s fallback; a refused key is said so at once', async () => {
    bedrockUpstream.handler = async () => new Response('{}', { status: 403 });
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="ai" />);
    await screen.findByText(/not set up/);
    expect(screen.getByRole('radio', { name: /Anthropic API/ })).toBeChecked();

    await user.click(screen.getByRole('radio', { name: 'Amazon Bedrock (Claude)' }));
    await user.type(screen.getByLabelText('Bedrock API key'), 'ABSKwrongkey0123456789{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Bedrock refused the API key');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('SettingsModal — which accounts to watch', () => {
  test('every account can be watched: checking and savings apart from cards and loans, each saying what it is warned about', async () => {
    await writeEnv('GMAIL_ADDRESS=pat@example.com\nGMAIL_APP_PASSWORD=abcd efgh ijkl mnop\n');
    await createAccount({ name: 'Checking', startingBalanceCents: 300_000, startingBalanceDate: '2026-09-01', createdAt: '' });
    const card = await createAccount({ name: 'Northwind Card', kind: 'debt', startingBalanceCents: -50_000, startingBalanceDate: '2026-09-01', createdAt: '' });
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="email" />);
    await user.click(await screen.findByRole('checkbox', { name: /Email me when something needs attention/ }));

    const cash = await screen.findByRole('group', { name: 'Checking & savings' });
    const owed = screen.getByRole('group', { name: 'Cards & loans' });
    expect(within(cash).getByRole('checkbox', { name: 'Checking' })).toBeInTheDocument();
    expect(within(owed).getByText(/is not a low balance/)).toBeInTheDocument();
    await user.click(within(owed).getByRole('checkbox', { name: 'Northwind Card' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await getSettings()).alerts?.accountIds).toEqual([card]));
  });
});

test('the Monday AI check-in is a separate choice, only with the Monday summary', async () => {
  await writeEnv('GMAIL_ADDRESS=pat@example.com\nGMAIL_APP_PASSWORD=abcd efgh ijkl mnop\n');
  const user = userEvent.setup();
  render(<SettingsModal onClose={vi.fn()} section="email" />);
  await user.click(await screen.findByRole('checkbox', { name: /Email me when something needs attention/ }));
  const checkIn = screen.getByRole('checkbox', { name: /With an AI check-in/ });
  expect(checkIn).not.toBeChecked(); // off unless chosen: it is a model call a week
  await user.click(screen.getByRole('checkbox', { name: /Monday summary/ }));
  expect(checkIn).toBeDisabled();
  await user.click(screen.getByRole('checkbox', { name: /Monday summary/ }));
  await user.click(checkIn);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(async () => expect((await getSettings()).alerts?.aiAssessment).toBe(true));
});

