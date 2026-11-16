// Global test setup: jest-dom matchers, an in-memory IndexedDB (only the
// legacy-migration reader uses it), and a `fetch` that routes /api/* to the
// in-process API + PGlite backend (tests/support/backend.ts) and blocks
// everything else — tests can never touch the network or a real database.
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { testFetch } from './support/backend';

globalThis.fetch = testFetch as typeof fetch;

// jsdom's Blob lacks arrayBuffer(), which PGlite needs to unpack its data
// bundle when a UI (jsdom) test boots the backend. Spec-compliant polyfill.
if (typeof Blob !== 'undefined' && typeof Blob.prototype.arrayBuffer !== 'function') {
  Blob.prototype.arrayBuffer = function arrayBuffer(this: Blob): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
    });
  };
}
