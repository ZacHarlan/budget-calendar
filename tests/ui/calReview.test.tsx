import type Anthropic from '@anthropic-ai/sdk';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { AiClient, AiConverseResponse } from '../../server/ai/client';
import { CalGreeting } from '../../src/components/cal/CalGreeting';
import { CalNote } from '../../src/components/cal/CalNote';
import { CalPortrait } from '../../src/components/chat/CalPortrait';
import { ChatPage } from '../../src/components/chat/ChatPage';
import { getSettings, saveSettings } from '../../src/db/settingsRepo';
import { addDaysISO, addMonthsISO, monthStartISO, todayISO } from '../../src/services/dateUtils';
import type { CalSettings } from '../../src/types';
import { fakeAi, getTestBackend } from '../support/backend';
import { db } from '../support/testDb';

// Regression tests from the code review of Cal (2026-10-17). Invented data only.
const today = todayISO();
const usage = { inputTokens: 1, outputTokens: 1, requests: 1 };
const ANSWER = { timeout: 6_000 };
let release: () => void = () => undefined;
const held = () => new Promise<void>((resolve) => (release = resolve));

function scriptedModel(steps: (() => AiConverseResponse | Promise<AiConverseResponse>)[]) {
  const client: AiClient = {
    model: 'anthropic.claude-opus-5-5',
    callTool: async () => {
      throw new Error('not used');
    },
    converse: async () => {
      const step = steps.shift();
      if (!step) throw new Error('the script ran out');
      return step();
    },
  };
  fakeAi.client = client;
}
const withCal = async (cal: Partial<CalSettings>) => saveSettings({ ...(await getSettings()), cal: { name: 'Cal', style: 'warm', motion: 'system', ...cal } });
async function stored(slots: Record<string, Uint8Array>) {
  const backend = await getTestBackend();
  for (const [slot, bytes] of Object.entries(slots)) await backend.app.fetch(new Request(`http://localhost/api/cal/media/${slot}`, { method: 'POST', body: bytes }));
}
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });
});
afterEach(() => {
  release();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a reply in the chat', () => {
  test('a finished reply never blanks what was already showing, nor shows in full before it is marked busy', async () => {
    await withCal({ motion: 'still' });
    const gate = held();
    const final = Array.from({ length: 50 }, (_, i) => `word${i}`).join(' ');
    scriptedModel([
      () => ({
        content: [
          { type: 'text', text: 'Let me check.', citations: null },
          { type: 'tool_use', id: 'call-1', name: 'calculate', input: { expression: '1+1' } },
        ] as Anthropic.ContentBlock[],
        stopReason: 'tool_use',
        usage,
      }),
      async () => {
        await gate;
        return { content: [{ type: 'text', text: `<mood>neutral</mood>${final}`, citations: null }] as Anthropic.ContentBlock[], stopReason: 'end_turn', usage };
      },
    ]);
    const user = userEvent.setup();
    render(<ChatPage />);
    await user.type(await screen.findByRole('textbox', { name: 'Your question' }), 'Two?{Enter}');
    await screen.findByText('Let me check.', {}, ANSWER);

    const seen: { text: string; busy: string | null }[] = [];
    const observer = new MutationObserver(() => {
      const answer = [...document.querySelectorAll('[data-message="assistant"]')].at(-1);
      if (answer) seen.push({ text: answer.textContent ?? '', busy: answer.getAttribute('aria-busy') });
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    release();
    await waitFor(() => expect(seen.at(-1)?.text).toContain('word49'), ANSWER);
    await waitFor(() => expect(seen.at(-1)?.busy).toBeNull());
    observer.disconnect();

    expect(seen.filter((snapshot) => !snapshot.text.includes('Let me check.'))).toEqual([]);
    const firstFull = seen.findIndex((snapshot) => snapshot.text.includes('word49'));
    expect(seen.slice(0, firstFull).some((snapshot) => snapshot.busy === 'true')).toBe(true);
  }, 30_000);

  test('a reply that failed gets no reaction (no nod) and no word-by-word reveal', async () => {
    await withCal({ motion: 'still' });
    const gate = held();
    scriptedModel([
      () => ({
        content: [
          { type: 'text', text: 'Looking.', citations: null },
          { type: 'tool_use', id: 'call-1', name: 'calculate', input: { expression: '1+1' } },
        ] as Anthropic.ContentBlock[],
        stopReason: 'tool_use',
        usage,
      }),
      async () => {
        await gate;
        throw new Error('network down');
      },
    ]);
    const user = userEvent.setup();
    render(<ChatPage />);
    await user.type(await screen.findByRole('textbox', { name: 'Your question' }), 'Two?{Enter}');
    await screen.findByText('Looking.', {}, ANSWER);
    release();
    expect(await screen.findByRole('alert', {}, ANSWER)).toHaveTextContent(/unexpected error/);
    expect(screen.getByRole('img', { name: 'Cal' })).toHaveAttribute('data-state', 'idle');
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  }, 30_000);
});

describe('the clip layers', () => {
  const portrait = (url: string) => <CalPortrait name="Cal" picture={{ kind: 'clip', url }} lookups={[]} state="idle" looping onClipEnded={() => undefined} />;
  const front = () => document.querySelector('video[data-front]')?.getAttribute('src');
  const playing = () => document.querySelectorAll('video[src]').length;

  test('a clip asked for and taken back before it loaded leaves the first one showing — never a stuck or empty picture', async () => {
    const view = render(portrait('/a'));
    view.rerender(portrait('/b'));
    view.rerender(portrait('/a'));
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(front()).toBe('/a');
    expect(playing()).toBe(1);
  });

  test('a new clip asked for while the last one is fading in still comes forward', async () => {
    const view = render(portrait('/a'));
    view.rerender(portrait('/b'));
    const loading = [...document.querySelectorAll('video')].find((video) => video.getAttribute('src') === '/b')!;
    fireEvent.loadedData(loading);
    await new Promise((resolve) => setTimeout(resolve, 100));
    view.rerender(portrait('/c'));
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(front()).toBe('/c');
    expect(playing()).toBe(1);
  });

  test('a clip let go is stopped, not just hidden (it would keep decoding)', async () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    const view = render(portrait('/a'));
    view.rerender(portrait('/b'));
    fireEvent.loadedData([...document.querySelectorAll('video')].find((video) => video.getAttribute('src') === '/b')!);
    await waitFor(() => expect(playing()).toBe(1));
    expect(pause).toHaveBeenCalled();
  });
});

describe('Cal around the app', () => {
  test('the greeting’s pictures are stills — nothing plays there, and a celebration stays put through a settings save', async () => {
    await withCal({ motion: 'full' });
    await stored({ photo: JPEG, idle: WEBM, pleased: WEBM });
    const backend = await getTestBackend();
    const checking = await backend.repos.createAccount({ name: 'Checking', startingBalanceCents: 500_000, startingBalanceDate: addDaysISO(today, -60), createdAt: '' });
    // Two celebrations waiting: the first sync, and a budget kept last month.
    await backend.db.query(`INSERT INTO simplefin_sync_runs (trigger, status, imported) VALUES ('manual', 'ok', 12)`);
    await backend.repos.createTransaction({ accountId: checking, date: addDaysISO(addMonthsISO(monthStartISO(today), -1), 3), description: 'CORNER MARKET', amountCents: -5_000, category: 'Groceries', source: 'manual', createdAt: '' });
    await saveSettings({ ...(await getSettings()), budgets: [{ id: 'b-food', name: 'Groceries', monthlyLimitCents: 30_000, rule: { categories: ['Groceries'] } }] });

    render(<CalGreeting />);
    const note = await screen.findByRole('region', { name: 'Cal’s note' });
    const shown = await within(note).findByRole('status');
    const first = shown.textContent;
    expect(note.querySelector('video')).toBeNull();
    // Any settings save (the header's account filter makes one on every change) must not swap it.
    await act(async () => {
      await saveSettings({ ...(await getSettings()), lowBalanceThresholdCents: 9_000 });
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(within(note).getByRole('status').textContent).toBe(first);
  }, 30_000);

  test('with Cal off, a waiting or error note is plain from its very first moment — no flash of Cal', async () => {
    await withCal({ around: false });
    render(
      <CalNote pose="concerned" role="alert">
        Something went wrong.
      </CalNote>,
    );
    expect(document.querySelector('[data-cal-pose]')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(document.querySelector('[data-cal-pose]')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong.');
  });
});
