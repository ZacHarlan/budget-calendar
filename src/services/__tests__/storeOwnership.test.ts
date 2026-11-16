import { describe, expect, test } from 'vitest';
import { claimsLocalOwnership, ownershipFromMap, replaces } from '../storeOwnership';

describe('who owns a store — only on evidence', () => {
  test('a national chain’s brand tag (or its own name) is national; another brand is a regional chain', () => {
    expect(ownershipFromMap({ name: 'Petco', brand: 'Petco', brandWikidata: 'Q7171798' })).toMatchObject({ ownership: 'national', evidence: { source: 'map' } });
    expect(ownershipFromMap({ name: 'Walmart Supercenter' })).toMatchObject({ ownership: 'national' });
    expect(ownershipFromMap({ name: 'Northwind Foods #12', brand: 'Northwind Foods' })).toMatchObject({ ownership: 'regional', evidence: { detail: 'OpenStreetMap lists it as part of the Northwind Foods chain.' } });
  });

  test('no tag and no known name: the map says nothing — never "local" by default', () => {
    expect(ownershipFromMap({ name: 'Fabrikam Feed & Pet' })).toBeNull();
  });

  test('a cooperative’s store is unknown, with why', () => {
    expect(ownershipFromMap({ name: 'Maple Groves Ace', brand: 'Ace Hardware' })).toMatchObject({ ownership: 'unknown', evidence: { detail: expect.stringMatching(/cooperative/) } });
  });

  test('what a page says counts only when it says local ownership', () => {
    expect(claimsLocalOwnership('Family owned in Maple Groves since 1962.')).toBe(true);
    expect(claimsLocalOwnership('We are a locally-owned and operated feed store.')).toBe(true);
    expect(claimsLocalOwnership('Proudly serving Maple Groves since 1962.')).toBe(false);
  });

  test('the user’s say-so beats everything; the map’s chain beats a page’s claim; a page’s claim beats a cooperative’s “unknown”', () => {
    const user = { ownership: 'local-chain' as const, evidence: { source: 'user' as const, detail: 'You said so.' } };
    const chain = { ownership: 'regional' as const, evidence: { source: 'map' as const, detail: 'OpenStreetMap lists it as part of a chain.' } };
    const cooperative = { ownership: 'unknown' as const, evidence: { source: 'map' as const, detail: 'A cooperative.' } };
    const page = { ownership: 'independent' as const, evidence: { source: 'page' as const, detail: 'The store’s page says so.' } };
    expect(replaces(page, chain)).toBe(false);
    expect(replaces(chain, page)).toBe(true);
    expect(replaces(page, cooperative)).toBe(true);
    // A refresh of the map doesn't wipe out what the store's page said.
    expect(replaces(cooperative, page)).toBe(false);
    expect(replaces(chain, user)).toBe(false);
    expect(replaces(page, user)).toBe(false);
    expect(replaces(user, chain)).toBe(true);
    expect(replaces(page, null)).toBe(true);
  });
});
