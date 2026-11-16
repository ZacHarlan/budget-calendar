import { useEffect, useRef, useState } from 'react';
import type { CalMood } from '../../types';
import type { ShownPicture } from '../../hooks/useCal';

/** A badge per lookup running — the caption says the same in words. */
const LOOKUP_BADGES: Record<string, { icon: string; label: string }> = {
  find_transactions: { icon: '🔍', label: 'Searching transactions' },
  spending_summary: { icon: '🪙', label: 'Adding up spending' },
  forecast: { icon: '📅', label: 'Looking ahead' },
  calculate: { icon: '🧮', label: 'Calculating' },
  receipt_items: { icon: '🧾', label: 'Reading receipts' },
  balance_history: { icon: '📈', label: 'Checking balances' },
  debts: { icon: '💳', label: 'Checking debts' },
  recurring: { icon: '🔁', label: 'Checking repeating bills' },
};

/** The mood as a ring: a warm glow for good news, steady amber for news that needs attention. */
const RING: Partial<Record<CalMood, string>> = {
  pleased: 'ring-4 ring-amber-300 shadow-[0_0_18px_4px_rgba(251,191,36,0.55)]',
  concerned: 'ring-4 ring-amber-500',
};

/** No photo yet: a plain calendar page. */
export function CalIcon({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" className={className}>
      <rect x="6" y="9" width="36" height="33" rx="5" fill="#eef2ff" stroke="#6366f1" strokeWidth="2.5" />
      <path d="M6 18h36" stroke="#6366f1" strokeWidth="2.5" />
      <path d="M15 5v8M33 5v8" stroke="#6366f1" strokeWidth="2.5" strokeLinecap="round" />
      <g fill="#a5b4fc">
        <rect x="13" y="23" width="5" height="5" rx="1" />
        <rect x="21.5" y="23" width="5" height="5" rx="1" />
        <rect x="30" y="23" width="5" height="5" rx="1" />
        <rect x="13" y="31" width="5" height="5" rx="1" />
        <rect x="21.5" y="31" width="5" height="5" rx="1" />
      </g>
    </svg>
  );
}

/** How long a cross-fade takes, and how long to wait for a clip that never says it's ready. */
const FADE_MS = 300;
const READY_FALLBACK_MS = 700;

type Layer = string | null;

/**
 * Two stacked clips: a new one loads behind the one playing and fades in
 * once it can play, so a change never jumps; then the old one is let go, so
 * only one plays at a time. The clip asked for repeats while `loop` says so;
 * otherwise it plays to its end and says so (a reaction's one play, or
 * thinking finishing its pass).
 */
function Clips({ url, loop, onEnded }: { url: string; loop: boolean; onEnded: () => void }) {
  const [layers, setLayers] = useState<{ urls: [Layer, Layer]; front: 0 | 1 }>({ urls: [url, null], front: 0 });
  const pending = useRef<0 | 1 | null>(null);
  const fade = useRef<ReturnType<typeof setTimeout> | null>(null);
  const videos = useRef<(HTMLVideoElement | null)[]>([null, null]);
  const had = useRef<[Layer, Layer]>([url, null]);

  useEffect(() => {
    // A new clip replaces whatever is fading out in the back layer: that one must not be cleared under it.
    if (fade.current) clearTimeout(fade.current);
    fade.current = null;
    setLayers((current) => {
      const back = current.front === 0 ? 1 : 0;
      if (current.urls[current.front] === url) {
        // Asked for what's already showing (one asked for meanwhile was taken back): forget the one on its way.
        pending.current = null;
        if (current.urls[back] === null) return current;
        const urls: [Layer, Layer] = [...current.urls];
        urls[back] = null;
        return { ...current, urls };
      }
      pending.current = back;
      const urls: [Layer, Layer] = [...current.urls];
      urls[back] = url;
      return { ...current, urls };
    });
    const fallback = setTimeout(() => bringForward(), READY_FALLBACK_MS);
    return () => clearTimeout(fallback);
  }, [url]);

  useEffect(
    () => () => {
      if (fade.current) clearTimeout(fade.current);
    },
    [],
  );

  // A clip let go is stopped, not just hidden: a hidden <video> keeps decoding to its end. Only one plays at a time.
  useEffect(() => {
    layers.urls.forEach((src, index) => {
      const video = videos.current[index];
      if (had.current[index] && !src && video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
    });
    had.current = [...layers.urls];
  }, [layers.urls]);

  const bringForward = () => {
    const back = pending.current;
    if (back === null) return;
    pending.current = null;
    setLayers((current) => ({ ...current, front: back }));
    fade.current = setTimeout(() => {
      fade.current = null;
      setLayers((current) => {
        const other = current.front === 0 ? 1 : 0;
        if (current.urls[other] === null) return current;
        const urls: [Layer, Layer] = [...current.urls];
        urls[other] = null;
        return { ...current, urls };
      });
    }, FADE_MS);
  };

  return (
    <>
      {layers.urls.map((layer, index) => (
        <video
          // The layers stay put; only their sources change.
          key={index}
          // React sets `muted` only as a property; browsers allow autoplay on the attribute.
          ref={(video) => {
            videos.current[index] = video;
            video?.setAttribute('muted', '');
          }}
          data-front={layers.front === index ? 'true' : undefined}
          src={layer ?? undefined}
          autoPlay
          muted
          // Only the clip asked for follows `loop`; one fading out just plays on.
          loop={layer === url && loop}
          playsInline
          aria-hidden="true"
          onLoadedData={() => pending.current === index && bringForward()}
          // Started outright too: a muted clip may always play.
          onCanPlay={(event) => {
            if (event.currentTarget.paused) void event.currentTarget.play()?.catch(() => undefined);
          }}
          onEnded={() => layers.front === index && layer === url && onEnded()}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${layers.front === index ? 'opacity-100' : 'opacity-0'}`}
        />
      ))}
    </>
  );
}

/**
 * Cal in the chat's header: the owner's photo, playing the clip for what's
 * happening (thinking, a reaction, idle) when motion is on; the still photo
 * when it isn't, or the clip isn't there; a calendar page with no photo.
 * Lookup badges and the mood ring sit on top. Its name is its label; the
 * caption beside the messages reads out each step.
 */
export function CalPortrait({
  name,
  picture,
  lookups,
  mood,
  state,
  looping,
  onClipEnded,
}: {
  name: string;
  picture: ShownPicture;
  lookups: string[];
  mood?: CalMood;
  state: string;
  /** Whether the clip repeats; when it doesn't, it plays to its end and `onClipEnded` says so. */
  looping: boolean;
  onClipEnded: () => void;
}) {
  return (
    <div className="relative shrink-0">
      <div
        role="img"
        aria-label={name}
        data-state={state}
        data-picture={picture.kind}
        data-mood={mood}
        className={`relative h-24 w-24 overflow-hidden rounded-full bg-indigo-50 transition-shadow duration-300 sm:h-[120px] sm:w-[120px] ${mood ? (RING[mood] ?? '') : ''}`}
      >
        {picture.kind === 'clip' && <Clips url={picture.url} loop={looping} onEnded={onClipEnded} />}
        {picture.kind === 'photo' && <img src={picture.url} alt="" className="h-full w-full object-cover" />}
        {picture.kind === 'icon' && <CalIcon className="h-full w-full p-4" />}
      </div>
      {lookups.length > 0 && (
        <ul aria-hidden="true" className="absolute -bottom-1 -right-1 flex gap-0.5">
          {[...new Set(lookups)].map((lookup) => (
            <li key={lookup} title={LOOKUP_BADGES[lookup]?.label ?? 'Looking it up'} data-lookup={lookup} className="flex h-7 w-7 items-center justify-center rounded-full border border-slate-200 bg-white text-sm shadow-sm">
              {LOOKUP_BADGES[lookup]?.icon ?? '🔎'}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Cal beside a reply: always the still photo (one video plays at a time), or the calendar page. */
export function CalFace({ picture }: { picture: ShownPicture }) {
  return (
    <span aria-hidden="true" className="mt-0.5 flex h-8 w-8 shrink-0 overflow-hidden rounded-full bg-indigo-50">
      {picture.kind === 'photo' ? <img src={picture.url} alt="" className="h-full w-full object-cover" /> : <CalIcon className="h-full w-full p-1" />}
    </span>
  );
}

/**
 * Cal outside the chat (a waiting or error note, the calendar's greeting):
 * small, round — the pose's clip when motion allows it, else the still, else
 * the calendar page — with the mood's ring.
 */
export function CalAvatar({ picture, size = 36, mood }: { picture: ShownPicture; size?: number; mood?: CalMood }) {
  return (
    <span
      aria-hidden="true"
      data-picture={picture.kind}
      style={{ width: size, height: size }}
      className={`relative flex shrink-0 overflow-hidden rounded-full bg-indigo-50 ${mood ? (RING[mood] ?? '') : ''}`}
    >
      {picture.kind === 'clip' && <Clips url={picture.url} loop onEnded={() => undefined} />}
      {picture.kind === 'photo' && <img src={picture.url} alt="" className="h-full w-full object-cover" />}
      {picture.kind === 'icon' && <CalIcon className="h-full w-full p-1" />}
    </span>
  );
}
