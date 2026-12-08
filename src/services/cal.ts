/**
 * Cal, the chat's personality — the rules both the page and the server use.
 * Pure: no React, no network.
 *
 * Cal's picture is the owner's own photo and short clips of it (uploaded in
 * Settings › AI › Chat, kept in the database, never in the repo and never
 * sent to a model). What's shown follows the reply: thinking while it's
 * worked on, then a reaction to its mood, then idle. Anything missing falls
 * back — a clip to the still photo, the photo to a calendar-page icon — and
 * reduced motion (or Motion set to still/off) shows the still only.
 */
import type { AppSettings, CalClipSlot, CalMediaItem, CalMediaSlot, CalMood, CalMotion, CalSettings } from '../types';

export const DEFAULT_CAL: Required<CalSettings> = { name: 'Cal', style: 'warm', motion: 'system', around: true, signOff: false };
export const MAX_CAL_NAME = 30;
/** The name goes into the chat's instructions: letters, digits, spaces and simple punctuation only. */
export const CAL_NAME_PATTERN = /^[\p{L}\p{N} .'’-]+$/u;

/** Why a name can't be used, in the user's words; null when it can. */
export function calNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Give the chat a name.';
  if (trimmed.length > MAX_CAL_NAME) return `The chat’s name can be ${MAX_CAL_NAME} characters at most.`;
  if (!CAL_NAME_PATTERN.test(trimmed)) return 'Use letters, numbers and spaces in the chat’s name.';
  return null;
}

export const calOf = (settings: AppSettings): Required<CalSettings> => ({ ...DEFAULT_CAL, ...settings.cal });

/** A photo as uploaded (the page crops and shrinks it first); a clip. */
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const MAX_CLIP_BYTES = 15 * 1024 * 1024;
export const MAX_CLIP_SECONDS = 10;
/** The photo is cropped square and shrunk to this many pixels a side in the page. */
export const PORTRAIT_PIXELS = 512;

const CLIP_REQUEST = '2–4 second loop of the person in this photo, head and shoulders, camera still, plain background, no talking, small natural movement only, ends where it starts';
/**
 * What made usable clips with an image-to-video model (2026-10-17): start
 * from a photo with a relaxed, closed mouth — a smiling photo smiles in every
 * clip — keep the mouth closed except when pleased, and keep hands out of
 * frame (a thinking pose otherwise covers the face). Only "pleased" smiles,
 * and it fades back: a constant smile looks wrong.
 */
const CLOSED_MOUTH = 'mouth closed, lips together';

/** Each clip's slot: what it's for, and the text to give an image-to-video service with the photo. */
export const CLIP_SLOTS: { slot: CalClipSlot; label: string; when: string; prompt: string }[] = [
  { slot: 'idle', label: 'Idle', when: 'Between replies', prompt: `${CLIP_REQUEST}, ${CLOSED_MOUTH}, blinks and glances` },
  { slot: 'thinking', label: 'Thinking', when: 'While a reply is worked on and lookups run', prompt: `${CLIP_REQUEST}, ${CLOSED_MOUTH}, hands stay out of frame, thoughtful look` },
  { slot: 'nod', label: 'Nod', when: 'When a reply arrives with plain or careful news', prompt: `${CLIP_REQUEST}, ${CLOSED_MOUTH}, one small slow nod` },
  { slot: 'pleased', label: 'Pleased', when: 'When a reply arrives with good news (played once)', prompt: `${CLIP_REQUEST}, a warm smile grows, holds, then fades back to a relaxed face` },
  { slot: 'concerned', label: 'Concerned', when: 'When a reply arrives with news that needs attention', prompt: `${CLIP_REQUEST}, ${CLOSED_MOUTH}, gentle concerned look` },
];

export const CAL_SLOTS: readonly CalMediaSlot[] = ['photo', ...CLIP_SLOTS.map((each) => each.slot)];

/** "ftyp" brands of still pictures, not videos. */
const PICTURE_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1', 'avif', 'avis']);

type CalMediaType = 'image/jpeg' | 'image/png' | 'image/webp' | 'video/mp4' | 'video/webm';

/** What a file really is, from its first bytes — never its name or the type it claims. */
export function sniffMedia(bytes: Uint8Array): CalMediaType | null {
  const at = (offset: number, ...expected: number[]) => expected.every((byte, i) => bytes[offset + i] === byte);
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  // The MP4 box layout is shared by still pictures (iPhone HEIC, AVIF): their brand says which.
  if (at(4, 0x66, 0x74, 0x79, 0x70)) return PICTURE_BRANDS.has(String.fromCharCode(...bytes.subarray(8, 12))) ? null : 'video/mp4';
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3)) return 'video/webm';
  return null;
}

/** Why a file can't go in a slot, in the user's words; null when it can. */
export function mediaProblem(slot: CalMediaSlot, type: CalMediaType | null, size: number): string | null {
  if (size === 0) return 'That file is empty.';
  if (slot === 'photo') {
    if (!type || !type.startsWith('image/')) return 'The photo must be a JPEG, PNG or WebP picture.';
    if (size > MAX_PHOTO_BYTES) return 'That photo is over 10 MB.';
    return null;
  }
  if (!type || !type.startsWith('video/')) return 'A clip must be an MP4 (H.264) or WebM video.';
  if (size > MAX_CLIP_BYTES) return 'That clip is over 15 MB.';
  return null;
}

/** What actually moves: "as the computer asks" follows reduced motion (unknown counts as reduced). */
export function effectiveMotion(motion: CalMotion, prefersReduced: boolean | null): Exclude<CalMotion, 'system'> {
  if (motion !== 'system') return motion;
  return prefersReduced === false ? 'full' : 'off';
}

/** The clip a finished reply shows once: its mood (neutral and calm news get the nod). */
export function reactionFor(mood: CalMood | undefined): CalClipSlot {
  if (mood === 'pleased') return 'pleased';
  if (mood === 'concerned') return 'concerned';
  return 'nod';
}

/** The state Cal is in: thinking while a reply is worked on, a finished reply's reaction for a moment, else idle. */
export function calState({ running, reaction }: { running: boolean; reaction: CalClipSlot | null }): CalClipSlot {
  if (running) return 'thinking';
  return reaction ?? 'idle';
}

export type CalPicture = { kind: 'clip'; slot: CalClipSlot; version: string } | { kind: 'photo'; version: string } | { kind: 'icon' };

/**
 * What the portrait shows for a state: its clip when motion is full and the
 * clip is there, else the still photo, else the calendar-page icon.
 */
export function calPicture(state: CalClipSlot, media: CalMediaItem[], motion: Exclude<CalMotion, 'system'>): CalPicture {
  const photo = media.find((item) => item.slot === 'photo');
  const clip = media.find((item) => item.slot === state);
  if (motion === 'full' && clip) return { kind: 'clip', slot: state, version: clip.version };
  if (photo) return { kind: 'photo', version: photo.version };
  return { kind: 'icon' };
}
