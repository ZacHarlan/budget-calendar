import type Anthropic from '@anthropic-ai/sdk';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { AiClient, AiConverseResponse } from '../../server/ai/client';
import { App } from '../../src/App';
import { ChatMarkdown } from '../../src/components/chat/ChatMarkdown';
import { ChatPage } from '../../src/components/chat/ChatPage';
import { saveSettings } from '../../src/db/settingsRepo';
import { fakeAi } from '../support/backend';
import { db } from '../support/testDb';
import { goTo } from '../support/navigate';

const usage = { inputTokens: 1, outputTokens: 1, requests: 1 };
const say = (text: string): AiConverseResponse => ({ content: [{ type: 'text', text, citations: null }] as Anthropic.ContentBlock[], stopReason: 'end_turn', usage });
const lookUp = (name: string, input: object): AiConverseResponse => ({
  content: [{ type: 'tool_use', id: `call-${name}`, name, input }] as Anthropic.ContentBlock[],
  stopReason: 'tool_use',
  usage,
});

function scriptedModel(steps: AiConverseResponse[]) {
  const client: AiClient = {
    model: 'anthropic.claude-opus-5-5',
    callTool: async () => {
      throw new Error('not used');
    },
    converse: async () => {
      const step = steps.shift();
      if (!step) throw new Error('the script ran out');
      return step;
    },
  };
  fakeAi.client = client;
}

/** The chat re-reads a reply being written once a second. */
const ANSWER = { timeout: 5_000 };

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('ChatPage', () => {
  test('a starter question is answered from a lookup: the answer, what was looked up, and which model', async () => {
    scriptedModel([
      lookUp('spending_summary', { start: '2026-08-01', end: '2026-08-31' }),
      say('You spent **$412.30** on groceries.\n\n| Week | Spent |\n| --- | --- |\n| 1 | $100.00 |\n| 2 | $312.30 |'),
    ]);
    const user = userEvent.setup();
    render(<ChatPage />);
    await user.click(await screen.findByRole('button', { name: 'How much did I spend on groceries last month?' }));

    expect(await screen.findByText('$412.30', {}, ANSWER)).toBeInTheDocument();
    expect(screen.getByText('$412.30').tagName).toBe('STRONG');
    expect(screen.getByRole('table')).toHaveTextContent('Week');
    expect(screen.getByText(/Looked up: Summarized spending \(2026-08-01 to 2026-08-31\)/)).toHaveTextContent('Claude Opus 5.5');
    // The question is kept, and the conversation is listed under it.
    expect(within(screen.getByRole('complementary', { name: 'Conversations' })).getByText('How much did I spend on groceries last month?')).toBeInTheDocument();
  });

  test('a rolling conversation: Enter sends, the answers stack up, and reopening the tab picks it up again', async () => {
    scriptedModel([say('About $400.'), say('Mostly Costco.')]);
    const user = userEvent.setup();
    const { unmount } = render(<ChatPage />);
    const box = await screen.findByRole('textbox', { name: 'Your question' });
    await user.type(box, 'What did I spend last month?{Enter}');
    expect(await screen.findByText('About $400.', {}, ANSWER)).toBeInTheDocument();
    expect(box).toHaveValue('');
    await user.type(box, 'On what?{Enter}');
    expect(await screen.findByText('Mostly Costco.', {}, ANSWER)).toBeInTheDocument();

    unmount();
    render(<ChatPage />);
    expect(await screen.findByText('Mostly Costco.')).toBeInTheDocument();
    expect(screen.getByText('About $400.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What did I spend last month?' })).toBeInTheDocument();
  });

  test('New chat starts over; the old conversation stays in the list', async () => {
    scriptedModel([say('First answer.'), say('Second answer.')]);
    const user = userEvent.setup();
    render(<ChatPage />);
    await user.type(await screen.findByRole('textbox', { name: 'Your question' }), 'First question{Enter}');
    await screen.findByText('First answer.', {}, ANSWER);
    await user.click(screen.getByRole('button', { name: 'New chat' }));
    expect(screen.queryByText('First answer.')).not.toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Your question' }), 'Second question{Enter}');
    await screen.findByText('Second answer.', {}, ANSWER);
    const list = screen.getByRole('complementary', { name: 'Conversations' });
    await waitFor(() => expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual([expect.stringContaining('Second question'), expect.stringContaining('First question')]));

    await user.click(within(list).getByRole('button', { name: /First question/ }));
    expect(await screen.findByText('First answer.')).toBeInTheDocument();
  });

  test('the chat’s instructions live in Settings: its button opens them', async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();
    render(<ChatPage onOpenSettings={onOpenSettings} />);
    await user.click(await screen.findByRole('button', { name: 'Instructions' }));
    expect(onOpenSettings).toHaveBeenCalled();
  });

  test('a conversation can be deleted, after a confirmation', async () => {
    scriptedModel([say('Bye.')]);
    const user = userEvent.setup();
    render(<ChatPage />);
    await user.type(await screen.findByRole('textbox', { name: 'Your question' }), 'Hello{Enter}');
    await screen.findByText('Bye.', {}, ANSWER);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(await screen.findByRole('button', { name: 'Delete conversation' }));
    await waitFor(() => expect(screen.queryByText('Bye.')).not.toBeInTheDocument());
    expect(screen.getByText('No conversations yet.')).toBeInTheDocument();
  });

  test('without an AI service, it says where to connect one', async () => {
    const user = userEvent.setup();
    render(<ChatPage />);
    await user.type(await screen.findByRole('textbox', { name: 'Your question' }), 'Hello{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Settings › AI');
  });

  test('the Chat tab is in the header', async () => {
    await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });
    const user = userEvent.setup();
    render(<App />);
    await goTo(user, 'Chat');
    expect(await screen.findByRole('region', { name: 'Chat' })).toBeInTheDocument();
  });
});

describe('ChatMarkdown', () => {
  test('lists, headings and inline formatting', () => {
    render(<ChatMarkdown text={'## Summary\nThe **big** one is *rent*.\n\n- First\n- Second\n\n1. One\n2. Two\n\n`code` here'} />);
    expect(screen.getByText('Summary')).toBeInTheDocument();
    expect(screen.getByText('big').tagName).toBe('STRONG');
    expect(screen.getByText('rent').tagName).toBe('EM');
    expect(screen.getAllByRole('list')).toHaveLength(2);
    expect(screen.getByText('code').tagName).toBe('CODE');
  });

  test('a table straight after a paragraph is still a table', () => {
    render(<ChatMarkdown text={'Here it is:\n| Month | Spent |\n|---|---|\n| Aug | $10.00 |'} />);
    expect(screen.getByRole('table')).toHaveTextContent('Aug');
  });

  test('never renders markup from the model', () => {
    const { container } = render(<ChatMarkdown text={'<img src=x onerror="alert(1)"> and [a link](javascript:alert(1))'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
  });
});

// The composer is a plain textarea: Shift+Enter makes a new line instead of sending.
test('Shift+Enter is a new line, not a send', async () => {
  scriptedModel([]);
  const user = userEvent.setup();
  render(<ChatPage />);
  const box = await screen.findByRole('textbox', { name: 'Your question' });
  await user.type(box, 'line one{Shift>}{Enter}{/Shift}line two');
  expect(box).toHaveValue('line one\nline two');
  expect(screen.getByText('No conversations yet.')).toBeInTheDocument();
});
