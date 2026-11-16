import type { HeifModule } from 'libheif-js/libheif-wasm/libheif-bundle.mjs';
import { MAX_UPLOAD_PICTURES } from './receipts';

/**
 * Receipt pictures added on the Receipts page, made ready in the page itself
 * so the server needs no Mac tools: any picture the browser can open — and
 * HEIC (iPhone photos), which Windows browsers can't, through a WebAssembly
 * decoder (libheif, LGPL-3.0) loaded only when one is added — becomes a JPEG
 * at most MAX_EDGE pixels on its long side. The original file's SHA-256 goes
 * with it, so the same picture also saved in the receipts folder is read once.
 */

/** The long edge the model is shown, as for the folder's pictures. */
const MAX_EDGE = 2000;

/** Something about one file, said plainly; the other files still go. */
export class PictureError extends Error {}

export const isHeic = (file: { name: string; type: string }): boolean => /^image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);

interface DecodedPicture {
  width: number;
  height: number;
  /** RGBA, four bytes a pixel. */
  data: Uint8ClampedArray;
}

let heif: Promise<HeifModule> | null = null;

/** A HEIC picture's pixels. The decoder (about 2 MB) is fetched the first time it's needed. */
export async function decodeHeic(bytes: Uint8Array): Promise<DecodedPicture> {
  heif ??= import('libheif-js/libheif-wasm/libheif-bundle.mjs').then((module) => module.default());
  const libheif = await heif;
  const [image] = new libheif.HeifDecoder().decode(bytes);
  if (!image) throw new PictureError('That HEIC file has no picture in it.');
  const picture: DecodedPicture = { width: image.get_width(), height: image.get_height(), data: new Uint8ClampedArray(image.get_width() * image.get_height() * 4) };
  await new Promise<void>((resolve, reject) => image.display(picture, (result) => (result ? resolve() : reject(new PictureError('That HEIC picture couldn’t be opened.')))));
  image.free?.();
  return picture;
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** One dropped file as a JPEG for the server (drawn on a canvas: the browser's own decoding, or the HEIC decoder's). */
export async function toReceiptJpeg(file: File): Promise<Blob> {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    throw new PictureError(`${file.name}: a PDF can't be added here — save the receipt as a picture (a photo or a screenshot) instead.`);
  }
  let source: ImageBitmap;
  try {
    if (isHeic(file)) {
      const decoded = await decodeHeic(new Uint8Array(await file.arrayBuffer()));
      source = await createImageBitmap(new ImageData(decoded.data, decoded.width, decoded.height));
    } else {
      source = await createImageBitmap(file);
    }
  } catch (error) {
    if (error instanceof PictureError) throw new PictureError(`${file.name}: ${error.message}`);
    throw new PictureError(`${file.name} isn't a picture the app can read.`);
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(source.width, source.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
  source.close();
  const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!jpeg) throw new PictureError(`${file.name} couldn't be turned into a picture to send.`);
  return jpeg;
}

interface PreparedPicture {
  name: string;
  jpeg: Blob;
  /** The original file's SHA-256. */
  hash: string;
}

/**
 * Up to MAX_UPLOAD_PICTURES of the files, made ready (`leftOut`: how many
 * more there were). A file that can't be is said in `problems`; the rest go.
 */
export async function prepareReceiptPictures(
  files: File[],
  convert: (file: File) => Promise<Blob> = toReceiptJpeg,
): Promise<{ ready: PreparedPicture[]; problems: string[]; leftOut: number }> {
  const taken = files.slice(0, MAX_UPLOAD_PICTURES);
  const ready: PreparedPicture[] = [];
  const problems: string[] = [];
  for (const file of taken) {
    try {
      ready.push({ name: file.name.replace(/\.[^.]+$/, '') + '.jpg', jpeg: await convert(file), hash: await sha256Hex(await file.arrayBuffer()) });
    } catch (error) {
      problems.push(error instanceof PictureError ? error.message : `${file.name} couldn't be added.`);
    }
  }
  return { ready, problems, leftOut: files.length - taken.length };
}
