import type Anthropic from '@anthropic-ai/sdk';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { AiClient, AiConverseResponse } from '../../server/ai/client';
import { ChatPage } from '../../src/components/chat/ChatPage';
import { SettingsModal } from '../../src/components/settings/SettingsModal';
import { getSettings, saveSettings } from '../../src/db/settingsRepo';
import { CLIP_SLOTS } from '../../src/services/cal';
import type { CalSettings } from '../../src/types';
import { fakeAi, getTestBackend } from '../support/backend';
import { db } from '../support/testDb';

// jsdom has no canvas or video decoding: the page's crop and length check are stood in for. Everything after them is real.
vi.mock('../../src/services/calPictures', () => ({
  toPortraitJpeg: async () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])], { type: 'image/jpeg' }),
  clipSeconds: async (file: File) => (file.name.startsWith('long') ? 12 : 3),
}));

// Tiny invented files — never anyone's photo or clip.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);

const usage = { inputTokens: 1, outputTokens: 1, requests: 1 };
const say = (text: string): AiConverseResponse => ({ content: [{ type: 'text', text, citations: null }] as Anthropic.ContentBlock[], stopReason: 'end_turn', usage });
const lookUp = (name: string, input: object): AiConverseResponse => ({ content: [{ type: 'tool_use', id: `call-${name}`, name, input }] as Anthropic.ContentBlock[], stopReason: 'tool_use', usage });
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

/** Puts files in Cal's slots straight through the API. */
async function stored(slots: Record<string, Uint8Array>) {
  const backend = await getTestBackend();
  for (const [slot, bytes] of Object.entries(slots)) await backend.app.fetch(new Request(`http://localhost/api/cal/media/${slot}`, { method: 'POST', body: bytes }));
}
const withCal = async (cal: Partial<CalSettings>) => saveSettings({ ...(await getSettings()), cal: { name: 'Cal', style: 'warm', motion: 'system', ...cal } });
const portrait = () => screen.getByRole('img', { name: /^(Cal|Penny)$/ });
const frontVideo = () => portrait().querySelector<HTMLVideoElement>('video[data-front]');
const frontClip = () => frontVideo()?.getAttribute('src') ?? '';
const ANSWER = { timeout: 6_000 };
/** A reply held back until the test lets it go (always let go after each test, so none is left running). */
let release: () => void = () => undefined;
const held = () => new Promise<void>((resolve) => (release = resolve));

/** The computer asks for reduced motion (or not). */
const reducedMotion = (reduce: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce && query.includes('reduce'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await saveSettings({ lowBalanceThresholdCents: 10_000, setupDone: true });
});
afterEach(() => {
  release();
  vi.unstubAllGlobals();
});

describe('Cal in the chat', () => {
  test('no photo: a calendar page, in the header and beside replies; the empty chat greets by name with three questions from the data', async () => {
    await withCal({ name: 'Penny' });
    render(<ChatPage />);
    expect(await screen.findByText(/Hi, I’m Penny\./)).toBeInTheDocument();
    expect(portrait()).toHaveAttribute('data-picture', 'icon');
    expect(await screen.findByRole('button', { name: 'How much did I spend on groceries last month?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'What is safe to spend until my next paycheck?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'What did I spend the most on this month?' })).toBeInTheDocument();
  });

  test('motion full: the state’s clip plays — thinking, then (once thinking has finished its pass) the reply’s reaction, then idle — one video at a time, and a fresh reply appears word by word', async () => {
    await withCal({ motion: 'full' });
    await stored({ photo: JPEG, idle: WEBM, thinking: WEBM, pleased: WEBM });
    const gate = held();
    const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
    scriptedModel([
      async () => {
        await gate;
        return say(`<mood>pleased</mood>Good news: ${words}.`);
      },
    ]);
    const user = userEvent.setup();
    render(<ChatPage />);
    await waitFor(() => expect(frontClip()).toContain('/api/cal/media/idle'));

    await user.type(await screen.findByRole('textbox', { name: 'Your question' }), 'How am I doing?{Enter}');
    await waitFor(() => expect(portrait()).toHaveAttribute('data-state', 'thinking'));
    await waitFor(() => expect(frontClip()).toContain('/api/cal/media/thinking'));
    await waitFor(() => expect(portrait().querySelectorAll('video[src]')).toHaveLength(1));
    expect(frontVideo()).toHaveAttribute('loop');

    release();
    // Marked busy while its words appear, so it's read out once, whole.
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).not.toBeNull(), ANSWER);
    expect(await screen.findByText(`Good news: ${words}.`, {}, ANSWER)).toBeInTheDocument();
    expect(screen.queryByText(/<mood>/)).toBeNull();
    // The answer and its mood show at once …
    expect(portrait()).toHaveAttribute('data-state', 'pleased');
    expect(portrait()).toHaveAttribute('data-mood', 'pleased');
    // … but the thinking clip finishes its pass (it stops looping) before anything fades in: never cut away mid-pose.
    expect(frontClip()).toContain('/api/cal/media/thinking');
    expect(frontVideo()).not.toHaveAttribute('loop');
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(frontClip()).toContain('/api/cal/media/thinking');
    fireEvent.ended(frontVideo()!);
    await waitFor(() => expect(frontClip()).toContain('/api/cal/media/pleased'));
    // A reaction clip plays once, to its end — a long smile isn't cut off after a few seconds; then idle.
    expect(frontVideo()).not.toHaveAttribute('loop');
    await new Promise((resolve) => setTimeout(resolve, 4_500));
    expect(frontClip()).toContain('/api/cal/media/pleased');
    expect(portrait()).toHaveAttribute('data-state', 'pleased');
    fireEvent.ended(frontVideo()!);
    await waitFor(() => expect(portrait()).toHaveAttribute('data-state', 'idle'));
    await waitFor(() => expect(frontClip()).toContain('/api/cal/media/idle'));
    expect(frontVideo()).toHaveAttribute('loop');
  }, 30_000);

  test('a new question before thinking has finished its pass: thinking just keeps looping, no fade', async () => {
    await withCal({ motion: 'full' });
    await stored({ photo: JPEG, idle: WEBM, thinking: WEBM, pleased: WEBM });
    const first = held();
    let second: Promise<void> = Promise.resolve();
    scriptedModel([
      async () => {
        await first;
        return say('<mood>pleased</mood>Yes.');
      },
      async () => {
        await second;
        return say('<mood>neutral</mood>Still yes.');
      },
    ]);
    const user = userEvent.setup();
    render(<ChatPage />);
    const box = await screen.findByRole('textbox', { name: 'Your question' });
    await user.type(box, 'First?{Enter}');
    await waitFor(() => expect(frontClip()).toContain('/api/cal/media/thinking'));
    release();
    // The second reply is held until the test ends (afterEach lets it go).
    second = held();
    // (Its word appears by reveal, so the element is redrawn: wait on the text, not an element.)
    await waitFor(() => expect(screen.getByText('Yes.')).toBeInTheDocument(), ANSWER);
    expect(frontVideo()).not.toHaveAttribute('loop');

    await user.type(box, 'Second?{Enter}');
    await waitFor(() => expect(portrait()).toHaveAttribute('data-state', 'thinking'));
    await waitFor(() => expect(frontVideo()).toHaveAttribute('loop'));
    expect(frontClip()).toContain('/api/cal/media/thinking');
    expect(portrait().querySelectorAll('video[src]')).toHaveLength(1);
  }, 30_000);

  test('REGRESSION: a clip starts as soon as it can play — muted as an attribute too, which is what lets a browser autoplay it', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => undefined);
    await withCal({ motion: 'full' });
    await stored({ photo: JPEG, idle: WEBM });
    render(<ChatPage />);
    await waitFor(() => expect(frontClip()).toContain('/api/cal/media/idle'));
    expect(frontVideo()).toHaveAttribute('muted');
    fireEvent.canPlay(frontVideo()!);
    expect(play).toHaveBeenCalled();
    play.mockRestore();
  });

  test('reduced motion: the still photo and the lookup badges only; the caption still says each step; words appear at once', async () => {
    reducedMotion(true);
    await stored({ photo: JPEG, idle: WEBM, thinking: WEBM });
    const gate = held();
    scriptedModel([
      () => lookUp('find_transactions', { text: 'costco' }),
      async () => {
        await gate;
        return say('<mood>neutral</mood>Nothing at Costco yet.');
      },
    ]);
    const user = userEvent.setup();
    render(<ChatPage />);
    await waitFor(() => expect(portrait()).toHaveAttribute('data-picture', 'photo'));
    await user.type(await screen.findByRole('textbox', { name: 'Your question' }), 'Costco?{Enter}');

    expect(await screen.findByText('Reading what it found…', {}, ANSWER)).toHaveAttribute('role', 'status');
    await waitFor(() => expect(portrait().parentElement!.querySelector('[data-lookup="find_transactions"]')).not.toBeNull(), ANSWER);
    expect(portrait()).toHaveAttribute('data-picture', 'photo');
    expect(document.querySelector('video')).toBeNull();

    release();
    expect(await screen.findByText('Nothing at Costco yet.', {}, ANSWER)).toBeInTheDocument();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(document.querySelector('video')).toBeNull();
    // Beside the reply: the still photo.
    const faces = [...document.querySelectorAll('span[aria-hidden="true"] > img')];
    expect(faces.length).toBeGreaterThan(0);
    for (const face of faces) expect(face).toHaveAttribute('src', expect.stringContaining('/api/cal/media/photo'));
  }, 30_000);

  test('Motion still: the photo even with clips, and nothing plays', async () => {
    reducedMotion(false);
    await withCal({ motion: 'still' });
    await stored({ photo: JPEG, idle: WEBM });
    render(<ChatPage />);
    await waitFor(() => expect(portrait()).toHaveAttribute('data-picture', 'photo'));
    expect(document.querySelector('video')).toBeNull();
  });
});

describe('Settings › AI › Cal', () => {
  const pictureSection = async () => within(await screen.findByRole('group', { name: 'Cal’s picture' }));

  test('a photo uploaded shows at once; a clip is checked first — a picture or a clip too long is refused with the reason — and the text to make each is there to copy', async () => {
    // userEvent stands in its own clipboard.
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="chat" />);
    const section = await pictureSection();
    expect(section.getByText(/No photo yet — a calendar page shows instead/)).toBeInTheDocument();

    await user.upload(section.getByLabelText('Upload photo'), new File([PNG], 'me.png', { type: 'image/png' }));
    expect(await section.findByRole('img', { name: 'Cal’s photo' })).toHaveAttribute('src', expect.stringContaining('/api/cal/media/photo'));

    // The five clip slots are folded away until wanted.
    const fold = section.getByText(/^Moving clips \(optional\)/).closest('details')!;
    expect(fold.open).toBe(false);
    await user.click(section.getByText(/^Moving clips \(optional\)/));
    expect(fold.open).toBe(true);
    const clips = within(section.getByRole('list', { name: 'Cal’s clips' }));
    const idle = () => within(clips.getAllByRole('listitem')[0]!);
    await user.upload(idle().getByLabelText('Upload the Idle clip'), new File([JPEG], 'idle.webm', { type: 'video/webm' }));
    expect(await idle().findByRole('alert')).toHaveTextContent('A clip must be an MP4 (H.264) or WebM video.');
    await user.upload(idle().getByLabelText('Upload the Idle clip'), new File([WEBM], 'long.webm', { type: 'video/webm' }));
    expect(await idle().findByRole('alert')).toHaveTextContent('That clip runs 12 seconds; clips can be 10 seconds at most.');
    await user.upload(idle().getByLabelText('Upload the Idle clip'), new File([WEBM], 'idle.webm', { type: 'video/webm' }));
    expect(await idle().findByText(/Uploaded · 1 KB/)).toBeInTheDocument();
    expect(section.getByText(/^Moving clips \(optional\) · 1 of 5 uploaded/)).toBeInTheDocument();

    await user.click(idle().getByRole('button', { name: 'Copy the text for the Idle clip' }));
    expect(await navigator.clipboard.readText()).toBe(CLIP_SLOTS[0]!.prompt);
    expect(idle().getByRole('button', { name: 'Copy the text for the Idle clip' })).toHaveTextContent('Copied');

    await user.click(idle().getByRole('button', { name: 'Remove the Idle clip' }));
    expect(await idle().findByText('Empty')).toBeInTheDocument();
    await user.click(section.getByRole('button', { name: 'Remove all' }));
    await user.click(section.getByRole('button', { name: 'Yes, remove all' }));
    expect(await section.findByText(/No photo yet/)).toBeInTheDocument();
  }, 30_000);

  test('with clips already uploaded, the clips open by themselves', async () => {
    await stored({ photo: JPEG, idle: WEBM });
    render(<SettingsModal onClose={vi.fn()} section="chat" />);
    const section = await pictureSection();
    const summary = await section.findByText(/^Moving clips \(optional\) · 1 of 5 uploaded/);
    await waitFor(() => expect(summary.closest('details')!.open).toBe(true));
  });

  test('a renamed chat: its photo is described by the new name, not Cal', async () => {
    await withCal({ name: 'Penny' });
    await stored({ photo: JPEG });
    render(<SettingsModal onClose={vi.fn()} section="chat" />);
    const section = within(await screen.findByRole('group', { name: 'Penny’s picture' }));
    expect(await section.findByRole('img', { name: 'Penny’s photo' })).toBeInTheDocument();
    expect(section.queryByRole('img', { name: /Cal/ })).not.toBeInTheDocument();
  });

  test('name, style and motion are saved with the form; a name that can’t be used is not', async () => {
    const user = userEvent.setup();
    render(<SettingsModal onClose={vi.fn()} section="chat" />);
    const cal = within(await screen.findByRole('group', { name: 'Cal, who answers in the chat' }));
    const name = cal.getByLabelText('Name');
    expect(name).toHaveValue('Cal');
    await user.clear(name);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Give the chat a name.')).toBeInTheDocument();

    await user.type(name, 'Penny');
    await user.selectOptions(cal.getByLabelText('Style'), 'playful');
    await user.selectOptions(cal.getByLabelText('Motion'), 'still');
    // Around the app is on by default, the Monday sign-off off.
    const aroundBox = cal.getByRole('checkbox', { name: /Show Penny around the app/ });
    const signOffBox = cal.getByRole('checkbox', { name: /Sign the Monday email/ });
    expect(aroundBox).toBeChecked();
    expect(signOffBox).not.toBeChecked();
    await user.click(aroundBox);
    await user.click(signOffBox);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await getSettings()).cal).toEqual({ name: 'Penny', style: 'playful', motion: 'still', around: false, signOff: true }));
  });
});
