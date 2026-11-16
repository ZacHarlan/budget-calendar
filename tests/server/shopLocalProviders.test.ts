import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, test } from 'vitest';
import { createNominatim, createOverpass, OsmError } from '../../server/shopLocal/osm';
import type { ResearchQuery } from '../../server/shopLocal/privacy';
import { createClaudeProductSearch, ProductSearchError } from '../../server/shopLocal/webSearch';

/** A fetch that answers from a script and records what was asked (tests never reach the network). */
function scripted(answers: (Response | Error)[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push({ url, ...(init && { init }) });
    const answer = answers.shift();
    if (!answer || answer instanceof Error) throw answer ?? new Error('nothing scripted');
    return answer;
  };
  return { calls, fetchImpl };
}

describe('OpenStreetMap', () => {
  test('Nominatim: asked for the typed place (US only), saying who asks; the point kept to two decimals', async () => {
    const { calls, fetchImpl } = scripted([
      Response.json([{ lat: '38.512345', lon: '-97.256789', display_name: 'Maple Groves, Contoso County, Kansas, United States', address: { town: 'Maple Groves', state: 'Kansas' } }]),
      Response.json([]),
      new Response('busy', { status: 503 }),
    ]);
    const nominatim = createNominatim(fetchImpl);
    expect(await nominatim.locate('Maple Groves, KS')).toEqual({
      query: 'Maple Groves, KS',
      label: 'Maple Groves, Contoso County, Kansas, United States',
      city: 'Maple Groves',
      state: 'Kansas',
      lat: 38.51,
      lon: -97.26,
    });
    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe('https://nominatim.openstreetmap.org/search');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ q: 'Maple Groves, KS', format: 'jsonv2', countrycodes: 'us', limit: '1' });
    expect(new Headers(calls[0]!.init!.headers).get('User-Agent')).toMatch(/^BudgetCalendar\//);
    expect(await nominatim.locate('Nowhere')).toBeNull();
    await expect(nominatim.locate('Anywhere')).rejects.toThrow(OsmError);
  });

  test('Overpass: shops with a name around the point; services, nameless places and odd websites left out', async () => {
    const { calls, fetchImpl } = scripted([
      Response.json({
        elements: [
          { type: 'node', id: 1, lat: 38.51, lon: -97.25, tags: { name: 'Fabrikam Feed & Pet', shop: 'pet', website: 'https://fabrikamfeed.example', 'addr:housenumber': '12', 'addr:street': 'Main St', 'addr:city': 'Maple Groves' } },
          { type: 'way', id: 2, center: { lat: 38.52, lon: -97.24 }, tags: { name: 'Big Box', shop: 'department_store', brand: 'Contoso Mart', 'brand:wikidata': 'Q0000001', website: 'javascript:alert(1)' } },
          { type: 'node', id: 3, lat: 38.5, lon: -97.25, tags: { name: 'Corner Salon', shop: 'hairdresser' } },
          { type: 'node', id: 4, lat: 38.5, lon: -97.25, tags: { shop: 'convenience' } },
        ],
      }),
    ]);
    expect(await createOverpass(fetchImpl).storesNear(38.5, -97.25, 25)).toEqual([
      { osmId: 'node/1', name: 'Fabrikam Feed & Pet', shopType: 'pet', street: '12 Main St', city: 'Maple Groves', website: 'https://fabrikamfeed.example', lat: 38.51, lon: -97.25 },
      { osmId: 'way/2', name: 'Big Box', shopType: 'department_store', brand: 'Contoso Mart', brandWikidata: 'Q0000001', lat: 38.52, lon: -97.24 },
    ]);
    expect(calls[0]!.url).toBe('https://overpass-api.de/api/interpreter');
    expect(new URLSearchParams(String(calls[0]!.init!.body)).get('data')).toContain('around:40234,38.5,-97.25');
  });
});

describe('the web search (Claude on the Anthropic API)', () => {
  const QUERY: ResearchQuery = { product: { name: 'Pro Plan Adult Dog Food', brand: 'Purina', size: '30 lb', gtin: '00036000291452' }, area: { city: 'Maple Groves', state: 'Kansas' }, radiusMiles: 25, includeChains: false };
  const usage = (input: number, searches = 0) => ({ input_tokens: input, output_tokens: 50, server_tool_use: { web_search_requests: searches, web_fetch_requests: 0 } });
  const message = (fields: Partial<Anthropic.Message>) => ({ id: 'msg', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: 'end_turn', ...fields }) as unknown as Anthropic.Message;
  const LISTING = {
    store_name: 'Fabrikam Feed & Pet',
    store_website: 'https://fabrikamfeed.example',
    url: 'https://fabrikamfeed.example/p/pro-plan-30',
    title: 'Purina Pro Plan Adult Chicken & Rice 30 lb',
    price_text: '$67.99',
    availability_text: null,
    quote: 'Pro Plan Adult Chicken & Rice, 30 lb bag. UPC 036000291452',
    ownership_quote: 'Family owned in Maple Groves since 1962.',
    ownership_url: 'https://fabrikamfeed.example/about',
  };

  /** The SDK's messages.stream, answering from a script and keeping each request. */
  function fakeSdk(answers: (Anthropic.Message | Error)[]) {
    const requests: Anthropic.MessageCreateParams[] = [];
    const sdk = {
      messages: {
        stream: (params: Anthropic.MessageCreateParams) => {
          requests.push(structuredClone(params));
          const answer = answers.shift()!;
          return { finalMessage: async () => (answer instanceof Error ? Promise.reject(answer) : answer) };
        },
      },
    } as unknown as Pick<Anthropic, 'messages'>;
    return { requests, sdk };
  }

  test('a paused search is resumed as it is; the listings come back as the page showed them, with every search counted', async () => {
    const paused = [{ type: 'server_tool_use', id: 'srv_1', name: 'web_search', input: { query: 'Purina Pro Plan 30 lb Maple Groves' } }];
    const { requests, sdk } = fakeSdk([
      message({ content: paused as never, stop_reason: 'pause_turn', usage: usage(4_000, 2) as never }),
      message({ content: [{ type: 'tool_use', id: 'tu_1', name: 'record_listings', input: { listings: [LISTING] } }] as never, stop_reason: 'tool_use', usage: usage(6_000, 1) as never }),
    ]);
    const result = await createClaudeProductSearch({ apiKey: 'sk-ant-test', sdk }).search(QUERY);
    expect(result).toEqual({
      listings: [
        {
          storeName: 'Fabrikam Feed & Pet',
          storeWebsite: 'https://fabrikamfeed.example',
          url: 'https://fabrikamfeed.example/p/pro-plan-30',
          title: 'Purina Pro Plan Adult Chicken & Rice 30 lb',
          priceText: '$67.99',
          quote: 'Pro Plan Adult Chicken & Rice, 30 lb bag. UPC 036000291452',
          ownershipQuote: 'Family owned in Maple Groves since 1962.',
          ownershipUrl: 'https://fabrikamfeed.example/about',
        },
      ],
      usage: { model: 'claude-sonnet-5-5', searches: 3, fetches: 0, inputTokens: 10_000, outputTokens: 100 },
    });
    const [first, second] = requests;
    expect(first!.model).toBe('claude-sonnet-5-5');
    expect(first!.tools).toEqual(
      expect.arrayContaining([
        { type: 'web_search_20260209', name: 'web_search', max_uses: 4, user_location: { type: 'approximate', country: 'US', city: 'Maple Groves', region: 'Kansas' } },
        { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 4 },
      ]),
    );
    expect(first!.system).toMatch(/Leave out national chains/);
    expect(first!.messages).toEqual([{ role: 'user', content: expect.stringContaining('Product: Purina Pro Plan Adult Dog Food') }]);
    // Resumed with the paused turn as it was — no "continue" message added.
    expect(second!.messages).toEqual([first!.messages[0], { role: 'assistant', content: paused }]);
  });

  test('an answer it can’t use, a refused key, or a lookup that never finishes: said plainly, with what was used', async () => {
    const bad = fakeSdk([message({ content: [{ type: 'tool_use', id: 'tu', name: 'record_listings', input: { listings: [{ ...LISTING, url: 'not a link' }] } }] as never, stop_reason: 'tool_use', usage: usage(1_000, 1) as never })]);
    const refused = fakeSdk([new Anthropic.AuthenticationError(401, { error: { message: 'invalid x-api-key sk-ant-test' } }, 'invalid x-api-key sk-ant-test', new Headers())]);
    const never = fakeSdk(Array.from({ length: 4 }, () => message({ content: [{ type: 'text', text: 'Still looking.' }] as never, stop_reason: 'end_turn', usage: usage(100) as never })));

    await expect(createClaudeProductSearch({ apiKey: 'k', sdk: bad.sdk }).search(QUERY)).rejects.toMatchObject({ usage: { searches: 1, inputTokens: 1_000 } });
    const error = await createClaudeProductSearch({ apiKey: 'k', sdk: refused.sdk }).search(QUERY).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProductSearchError);
    expect((error as Error).message).toBe('The Anthropic API refused the key. Check it in Settings › AI.');
    // The SDK's own words (which can carry the key) are never repeated.
    expect((error as Error).message).not.toContain('sk-ant');
    await expect(createClaudeProductSearch({ apiKey: 'k', sdk: never.sdk }).search(QUERY)).rejects.toThrow('The lookup did not finish.');
    // Seen live: an account with no prepaid credit.
    const lowCredit = { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' } };
    const broke = fakeSdk([new Anthropic.BadRequestError(400, lowCredit, lowCredit.error.message, new Headers())]);
    await expect(createClaudeProductSearch({ apiKey: 'k', sdk: broke.sdk }).search(QUERY)).rejects.toThrow(/no credit left\. Add credits at console\.anthropic\.com › Plans & Billing/);
    // A finished turn without an answer is asked for it.
    expect(never.requests[1]!.messages.at(-1)).toEqual({ role: 'user', content: 'Call record_listings now with what you found (an empty list if nothing).' });
  });
});
