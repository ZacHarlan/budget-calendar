import type { CalMediaItem, CalMediaSlot } from '../types';
import { notifySettingsChanged } from './changeBus';
import { apiRequest, datasetQuery } from './http';

/**
 * Cal's picture: the owner's photo and clips, kept in the database. A file
 * is sent as its own bytes; the server checks what it really is. A change
 * tells settings readers (the chat's portrait) to look again.
 */

const changed = (media: CalMediaItem[]): CalMediaItem[] => {
  notifySettingsChanged();
  return media;
};

export async function getCalMedia(): Promise<CalMediaItem[]> {
  return (await apiRequest<{ media: CalMediaItem[] }>('GET', 'cal/media')).media;
}

export async function uploadCalMedia(slot: CalMediaSlot, file: Blob): Promise<CalMediaItem[]> {
  return changed((await apiRequest<{ media: CalMediaItem[] }>('POST', `cal/media/${slot}`, file)).media);
}

export async function removeCalMedia(slot: CalMediaSlot): Promise<CalMediaItem[]> {
  return changed((await apiRequest<{ media: CalMediaItem[] }>('POST', `cal/media/${slot}/remove`)).media);
}

export async function removeAllCalMedia(): Promise<CalMediaItem[]> {
  return changed((await apiRequest<{ media: CalMediaItem[] }>('POST', 'cal/media/remove-all')).media);
}

/** The address the page loads a picture or clip from; its version makes a replaced one a new address. */
export const calMediaUrl = (slot: CalMediaSlot, version: string): string => {
  const dataset = datasetQuery();
  return `/api/cal/media/${slot}?v=${encodeURIComponent(version)}${dataset ? `&${dataset.slice(1)}` : ''}`;
};

/** Cal around the app: today's greeting (kept for the day) and the next celebration not yet shown. */
export function getCalToday(): Promise<{ around: boolean; greeting?: string; celebration?: { key: string; text: string } }> {
  return apiRequest('GET', 'cal/today');
}

/** A celebration was shown: it never shows again. */
export async function markCelebrationSeen(key: string): Promise<void> {
  await apiRequest('POST', 'cal/celebrations/seen', { key });
}
