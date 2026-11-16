/**
 * A file chosen for one of Cal's picture slots, checked and made ready in
 * the page: what it really is (its first bytes, the server's own check),
 * its size, and — for a clip — its length; the photo cropped square and
 * shrunk first. Problems are said in the user's words.
 */
import type { CalMediaSlot } from '../types';
import { MAX_CLIP_SECONDS, mediaProblem, sniffMedia } from './cal';
import { clipSeconds, toPortraitJpeg } from './calPictures';

class CalUploadProblem extends Error {}

export async function prepareCalFile(slot: CalMediaSlot, file: File): Promise<Blob> {
  const type = sniffMedia(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  const problem = mediaProblem(slot, type, file.size);
  if (problem) throw new CalUploadProblem(problem);
  if (slot === 'photo') {
    const portrait = await toPortraitJpeg(file);
    if (!portrait) throw new CalUploadProblem('That photo couldn’t be read. Try a JPEG or PNG.');
    return portrait;
  }
  const seconds = await clipSeconds(file);
  if (seconds === null) throw new CalUploadProblem('That clip couldn’t be played here. Try an MP4 (H.264) or WebM video.');
  if (seconds > MAX_CLIP_SECONDS + 0.25) throw new CalUploadProblem(`That clip runs ${Math.round(seconds)} seconds; Cal’s clips can be ${MAX_CLIP_SECONDS} seconds at most.`);
  return new Blob([file], { type: type! });
}
