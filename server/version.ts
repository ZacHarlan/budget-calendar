import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Set by the server bundle's build (scripts/build-server.mjs); unset when run from the source. */
declare const __APP_VERSION__: string | undefined;

/** package.json's version: beside this source, else in the folder the app runs from. */
function fromPackage(): string {
  const places = [() => new URL('../package.json', import.meta.url), () => path.resolve(process.cwd(), 'package.json')];
  for (const place of places) {
    try {
      return (JSON.parse(readFileSync(place(), 'utf8')) as { version: string }).version;
    } catch {
      // Not there (or not a file address, as under a browser-like test environment): try the next.
    }
  }
  return 'unknown';
}

/** The app's version: the bundle's, else package.json's. */
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : fromPackage();
