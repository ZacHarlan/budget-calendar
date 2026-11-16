import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { clipSeconds } from '../calPictures';

/** A stand-in video element: what the browser would do is scripted per test. */
function fakeVideo(script: (video: FakeVideo) => void) {
  const video = new FakeVideo(script);
  return () => video as unknown as HTMLVideoElement;
}
class FakeVideo {
  preload = '';
  muted = false;
  duration = Number.NaN;
  onloadedmetadata: (() => void) | null = null;
  ondurationchange: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private time = 0;
  constructor(private script: (video: FakeVideo) => void) {}
  set src(_url: string) {
    queueMicrotask(() => this.script(this));
  }
  get currentTime() {
    return this.time;
  }
  set currentTime(value: number) {
    this.time = value;
    this.onSeek?.();
  }
  onSeek: (() => void) | null = null;
  removeAttribute() {}
}

const urls = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };
beforeEach(() => {
  URL.createObjectURL = () => 'blob:clip';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => Object.assign(URL, urls));

describe('how long a clip runs (in the page)', () => {
  test('from its metadata', async () => {
    const createVideo = fakeVideo((video) => {
      video.duration = 5.2;
      video.onloadedmetadata?.();
    });
    expect(await clipSeconds(new Blob(['x']), { createVideo })).toBe(5.2);
  });

  test('REGRESSION: a WebM that says “no length yet” (recorded in a browser) is asked to find its end, not refused', async () => {
    const createVideo = fakeVideo((video) => {
      video.duration = Number.POSITIVE_INFINITY;
      video.onSeek = () => {
        video.duration = 3.4;
        video.ondurationchange?.();
      };
      video.onloadedmetadata?.();
    });
    expect(await clipSeconds(new Blob(['x']), { createVideo })).toBe(3.4);
  });

  test('REGRESSION: a file the browser never answers about gives up after a while — the uploads never stay stuck', async () => {
    const createVideo = fakeVideo(() => undefined);
    expect(await clipSeconds(new Blob(['x']), { createVideo, timeoutMs: 50 })).toBeNull();
  });
});
