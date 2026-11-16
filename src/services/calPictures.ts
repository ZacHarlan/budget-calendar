/**
 * The browser's own decoding for Cal's picture (no network, nothing sent
 * anywhere but this app's server): the photo cropped square and shrunk on a
 * canvas, and a clip's length from its video metadata.
 */
import { PORTRAIT_PIXELS } from './cal';

/** The middle square of the photo, PORTRAIT_PIXELS a side (or smaller, never enlarged), as a JPEG. */
export async function toPortraitJpeg(file: Blob): Promise<Blob | null> {
  let source: ImageBitmap;
  try {
    source = await createImageBitmap(file);
  } catch {
    return null;
  }
  const side = Math.min(source.width, source.height);
  const size = Math.max(1, Math.min(PORTRAIT_PIXELS, side));
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  canvas.getContext('2d')!.drawImage(source, (source.width - side) / 2, (source.height - side) / 2, side, side, 0, 0, size, size);
  source.close();
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
}

/**
 * How long a clip runs, in seconds, from its metadata; null when the browser
 * can't tell (within `timeoutMs`, so a file it never answers about can't
 * leave the uploads waiting). A WebM recorded in a browser says its length is
 * unknown until asked to seek to its end, so it is.
 */
export function clipSeconds(file: Blob, { timeoutMs = 10_000, createVideo = () => document.createElement('video') }: { timeoutMs?: number; createVideo?: () => HTMLVideoElement } = {}): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = createVideo();
    let settled = false;
    const done = (seconds: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      video.removeAttribute('src');
      resolve(seconds);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration)) return done(video.duration);
      if (video.duration !== Number.POSITIVE_INFINITY) return done(null);
      video.ondurationchange = () => {
        if (Number.isFinite(video.duration)) done(video.duration);
      };
      video.currentTime = Number.MAX_SAFE_INTEGER;
    };
    video.onerror = () => done(null);
    video.src = url;
  });
}
