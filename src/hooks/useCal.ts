import { useCallback, useEffect, useRef, useState } from 'react';
import type { CalClipSlot, CalMediaItem, CalMediaSlot, CalMood, CalMotion, CalSettings, ChatConversation } from '../types';
import { type CalPicture, calNameProblem, calOf, calPicture, calState, CLIP_SLOTS, DEFAULT_CAL, effectiveMotion, reactionFor } from '../services/cal';
import { prepareCalFile } from '../services/calUpload';
import { calMediaUrl, getCalMedia, getCalToday, markCelebrationSeen, removeAllCalMedia, removeCalMedia, uploadCalMedia } from '../services/dataService';
import { useMediaQuery } from './useMediaQuery';
import { useSettingsVersion } from './useDataVersion';
import { useSettings } from './useSettings';

/** How long a finished reply's reaction shows as a still before Cal goes back to idle. */
const REACTION_MS = 4_000;
/** A reaction clip plays once, to its end (clips are 10 s at most); this is only in case it never says it ended. */
const REACTION_CLIP_MAX_MS = 15_000;
/** The thinking clip finishes its pass (10 s at most) before anything else shows; this is only in case it never says it ended. */
const THINKING_PASS_MAX_MS = 12_000;

/** The picture's slots as stored, re-read whenever Settings changes them. */
function useStoredMedia(): [CalMediaItem[], (media: CalMediaItem[]) => void] {
  const version = useSettingsVersion();
  const [media, setMedia] = useState<CalMediaItem[]>([]);
  useEffect(() => {
    let alive = true;
    getCalMedia().then(
      (next) => alive && setMedia(next),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [version]);
  return [media, setMedia];
}

/**
 * Cal in the chat: the settings (name, style, motion — "as the computer
 * asks" follows reduced motion), the stored picture, and where each piece is
 * loaded from.
 */
export function useCal(): {
  cal: Required<CalSettings>;
  /** The saved settings have arrived (until then Cal neither moves nor shows around the app). */
  loaded: boolean;
  motion: Exclude<CalMotion, 'system'>;
  media: CalMediaItem[];
  urlOf: (slot: CalMediaSlot, version: string) => string;
} {
  const { settings, loaded } = useSettings();
  const [media] = useStoredMedia();
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const canAsk = typeof window !== 'undefined' && typeof window.matchMedia === 'function';
  const cal = calOf(settings);
  return { cal, loaded, motion: loaded ? effectiveMotion(cal.motion, canAsk ? reduced : null) : 'off', media, urlOf: calMediaUrl };
}

/**
 * Cal around the app (outside the chat): whether to show Cal at all
 * (Settings › AI › Cal, "Show Cal around the app") and the picture for a
 * pose — the pose's clip when motion is full and it's there, else the still
 * photo, else the calendar page.
 */
export function useCalAround(): { on: boolean; name: string; pictureFor: (pose: CalClipSlot) => ShownPicture; stillFor: (pose: CalClipSlot) => ShownPicture } {
  const { cal, loaded, motion, media, urlOf } = useCal();
  // Not until the settings are known: someone who turned Cal off never sees a flash of Cal.
  return {
    on: loaded && cal.around,
    name: cal.name,
    pictureFor: (pose) => shown(calPicture(pose, media, motion), urlOf),
    stillFor: (pose) => shown(calPicture(pose, media, 'off'), urlOf),
  };
}

/**
 * The calendar's greeting and the next celebration (worked out on the server
 * from the data; no model). Asked for when the calendar opens (not on every
 * settings save — the header's account filter makes one each change). A
 * celebration counts as seen once it has been shown, never comes back even
 * after a reload, and stays on screen until dismissed.
 */
export function useCalToday(active: boolean): { greeting: string | null; celebration: { key: string; text: string } | null; dismiss: () => void } {
  const [greeting, setGreeting] = useState<string | null>(null);
  const [celebration, setCelebration] = useState<{ key: string; text: string } | null>(null);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (!active) return undefined;
    let alive = true;
    getCalToday().then(
      (next) => {
        if (!alive || !next.around) return;
        setGreeting(next.greeting ?? null);
        // The one on screen stays: a later answer never swaps it for another.
        setCelebration((current) => current ?? next.celebration ?? null);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [active]);
  useEffect(() => {
    if (celebration) void markCelebrationSeen(celebration.key).catch(() => undefined);
  }, [celebration]);
  return { greeting, celebration: dismissed ? null : celebration, dismiss: () => setDismissed(true) };
}

export type ShownPicture = { kind: 'clip'; url: string } | { kind: 'photo'; url: string } | { kind: 'icon' };

const shown = (picture: CalPicture, urlOf: (slot: CalMediaSlot, version: string) => string): ShownPicture =>
  picture.kind === 'clip'
    ? { kind: 'clip', url: urlOf(picture.slot, picture.version) }
    : picture.kind === 'photo'
      ? { kind: 'photo', url: urlOf('photo', picture.version) }
      : { kind: 'icon' };

/**
 * What the portrait shows for the open conversation: thinking while a reply
 * is worked on (with a badge per lookup running), then the finished reply's
 * reaction, then idle; the last reply's mood as a ring. Only the picture
 * waits for a clip: a thinking clip finishes its pass (it starts and ends on
 * the calm frame) before the next fades in, and a reaction clip plays once to
 * its end — while the answer, the mood and the badges change at once. A
 * reply that arrives while watching is `fresh` (its words can appear one by
 * one); one already there when the conversation opened is not.
 */
export function useCalPortrait(
  active: ChatConversation | null,
  { media, motion, urlOf }: Pick<ReturnType<typeof useCal>, 'media' | 'motion' | 'urlOf'>,
): {
  /** Where the reply is (thinking, its reaction, idle) — what the picture is heading for. */
  state: CalClipSlot;
  picture: ShownPicture;
  photo: ShownPicture;
  lookups: string[];
  mood?: CalMood;
  freshId: number | null;
  /** Idle repeats, and thinking while it's still wanted; a reaction (or thinking on its way out) plays to its end. */
  looping: boolean;
  /** The clip on screen played to its end: thinking's pass is over, or the reaction is. */
  clipEnded: () => void;
} {
  const [reaction, setReaction] = useState<CalClipSlot | null>(null);
  const seen = useRef<{ id: number | null; status: string | null }>({ id: null, status: null });
  const running = active?.status === 'running';
  const last = active?.messages.at(-1);
  const answer = last?.role === 'assistant' ? last : undefined;

  // Fresh = a reply this view watched being written, finished well — decided while drawing, so its words never show
  // whole (or blank) before they start appearing. A conversation opened with its replies already there has none.
  const watched = useRef<{ id: number | null; sawRunning: boolean }>({ id: null, sawRunning: false });
  if (watched.current.id !== (active?.id ?? null)) watched.current = { id: active?.id ?? null, sawRunning: false };
  if (running) watched.current.sawRunning = true;
  const freshId = active?.status === 'idle' && watched.current.sawRunning && answer ? answer.id : null;

  useEffect(() => {
    const before = seen.current;
    seen.current = { id: active?.id ?? null, status: active?.status ?? null };
    if (before.id !== (active?.id ?? null)) {
      setReaction(null);
      return;
    }
    // A new question: whatever the last answer was reacting to is over.
    if (running) {
      setReaction(null);
      return;
    }
    // Only a reply that finished well gets a reaction — a failed one keeps Cal as is.
    if (before.status !== 'running' || active?.status !== 'idle' || !answer) return;
    setReaction(reactionFor(answer.mood));
  }, [active?.id, active?.status, running, answer]);

  const state = calState({ running, reaction });
  // What the picture shows: the state — except that a thinking clip on screen finishes its pass first.
  const [onScreen, setOnScreen] = useState<CalClipSlot>(state);
  const thinkingClip = calPicture('thinking', media, motion).kind === 'clip';
  const finishingPass = onScreen === 'thinking' && state !== 'thinking' && thinkingClip;
  useEffect(() => {
    if (onScreen !== state && !finishingPass) setOnScreen(state);
  }, [onScreen, state, finishingPass]);
  useEffect(() => {
    if (!finishingPass) return undefined;
    const timer = setTimeout(() => setOnScreen(state), THINKING_PASS_MAX_MS);
    return () => clearTimeout(timer);
  }, [finishingPass, state]);

  // A reaction lasts from when it's on screen: its clip's one play (it says when it's over), or a moment as a still.
  useEffect(() => {
    if (!reaction || onScreen !== reaction) return undefined;
    const timer = setTimeout(() => setReaction(null), calPicture(reaction, media, motion).kind === 'clip' ? REACTION_CLIP_MAX_MS : REACTION_MS);
    return () => clearTimeout(timer);
  }, [reaction, onScreen, media, motion]);

  return {
    state,
    picture: shown(calPicture(onScreen, media, motion), urlOf),
    // The faces beside replies are always the still.
    photo: shown(calPicture(state, media, 'off'), urlOf),
    lookups: running && (active?.step === 'lookup' || active?.step === 'reading') ? (active.lookupNames ?? []) : [],
    ...(!running && answer?.mood && { mood: answer.mood }),
    freshId,
    looping: onScreen === 'idle' || (onScreen === 'thinking' && !finishingPass),
    clipEnded: () => {
      if (onScreen === 'thinking') setOnScreen(state);
      else if (onScreen !== 'idle') setReaction(null);
    },
  };
}

const wordsOf = (text: string) => text.split(/(?<=\s)/);

/**
 * A fresh reply's words, a few at a time — about a second for the whole
 * answer. Presentation only. Whatever was already on screen stays there (a
 * reply's first round of words shows while it's worked on): only the rest
 * appears word by word. Worked out while drawing, so the whole answer never
 * flashes up before it starts.
 */
export function useReveal(text: string, on: boolean): { text: string; revealing: boolean } {
  const words = wordsOf(text);
  const [state, setState] = useState(() => ({ text, on, count: on ? 0 : words.length }));
  if (state.text !== text || state.on !== on) {
    const onScreen = state.on ? wordsOf(state.text).slice(0, state.count).join('') : state.text;
    const start = on && text.startsWith(onScreen) ? wordsOf(onScreen).length : on ? 0 : words.length;
    setState({ text, on, count: Math.min(start, words.length) });
  }
  const count = state.text === text && state.on === on ? state.count : words.length;
  const done = count >= words.length;
  useEffect(() => {
    if (!on || done) return undefined;
    const step = Math.max(1, Math.ceil(words.length / 40));
    const timer = setInterval(() => setState((current) => ({ ...current, count: Math.min(words.length, current.count + step) })), 25);
    return () => clearInterval(timer);
  }, [on, done, text, words.length]);
  const revealing = on && count < words.length;
  return { text: revealing ? words.slice(0, count).join('') : text, revealing };
}

/** Settings' Cal fields: the defaults, and why a name can't be saved (null when it can). */
export function useCalRules(): { defaults: CalSettings; nameProblem: (name: string) => string | null } {
  return { defaults: DEFAULT_CAL, nameProblem: calNameProblem };
}

/**
 * Settings › AI › Chat › Cal's picture: what's in each slot (and what each
 * clip is for, with the text to make it), and putting a
 * file in one (checked and prepared in the page first), taking it out, or
 * clearing them all. Changes are saved at once, not with the form.
 */
export function useCalMedia(): {
  media: CalMediaItem[];
  busy: CalMediaSlot | 'all' | null;
  problem: { slot: CalMediaSlot | 'all'; message: string } | null;
  upload: (slot: CalMediaSlot, file: File) => Promise<void>;
  remove: (slot: CalMediaSlot) => Promise<void>;
  removeAll: () => Promise<void>;
  urlOf: (slot: CalMediaSlot, version: string) => string;
  clipSlots: typeof CLIP_SLOTS;
} {
  const [media, setMedia] = useStoredMedia();
  const [busy, setBusy] = useState<CalMediaSlot | 'all' | null>(null);
  const [problem, setProblem] = useState<{ slot: CalMediaSlot | 'all'; message: string } | null>(null);

  const act = useCallback(
    async (slot: CalMediaSlot | 'all', work: () => Promise<CalMediaItem[]>) => {
      setBusy(slot);
      setProblem(null);
      try {
        setMedia(await work());
      } catch (caught) {
        setProblem({ slot, message: caught instanceof Error ? caught.message : 'That didn’t work.' });
      } finally {
        setBusy(null);
      }
    },
    [setMedia],
  );

  return {
    media,
    busy,
    problem,
    // A problem the page finds is said before anything is sent; the server's own check says the rest.
    upload: (slot, file) => act(slot, async () => uploadCalMedia(slot, await prepareCalFile(slot, file))),
    remove: (slot) => act(slot, () => removeCalMedia(slot)),
    removeAll: () => act('all', removeAllCalMedia),
    urlOf: calMediaUrl,
    clipSlots: CLIP_SLOTS,
  };
}
