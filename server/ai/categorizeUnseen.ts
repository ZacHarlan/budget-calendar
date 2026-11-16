import type { AiUsage } from '../../src/types';
import type { Db } from '../db/client';
import { BATCH_SIZE, categorizeKeys, type KeySample } from './categorize';
import type { AiClient } from './client';
import { descriptionKey } from './descriptionKey';

/**
 * The only way anything reaches the model for categorizing: send the
 * description SHAPES it has never seen, store its answers, and never ask
 * about the same shape twice. Used by an explicit report run (no cap) and
 * by sync (capped, so a large backfill cannot run up a surprise bill).
 *
 * One request per batch, and each batch's answers are stored as soon as
 * they arrive: a later batch failing never throws away answers already paid
 * for, and the next run asks only about what is still unanswered. A failure
 * is returned, not thrown, with what was learned and spent before it.
 */

export interface CategorizeOutcome {
  newlyCategorized: number;
  /** Unseen shapes left for next time (the cap, or a batch that failed). */
  deferred: number;
  usage: AiUsage;
  /** Why it stopped early, when it did. */
  failure?: unknown;
}

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

export async function categorizeUnseen(
  db: Db,
  ai: AiClient,
  rows: { description: string; amount_cents: string | number }[],
  options: {
    maxShapes?: number;
    onProgress?: (done: number, total: number) => void;
    /** Descriptions to ask about first (what a sync just brought in), whatever their frequency. */
    priority?: Iterable<string>;
    /** The user's version of the categorizing instructions (Settings › AI › Prompts). */
    instructions?: string;
  } = {},
): Promise<CategorizeOutcome> {
  const { rows: knownRows } = await db.query<{ description_key: string }>('SELECT description_key FROM ai_description_categories');
  const known = new Set(knownRows.map((row) => row.description_key));
  const first = new Set([...(options.priority ?? [])].map(descriptionKey));

  const unseen = new Map<string, number[]>();
  for (const row of rows) {
    const key = descriptionKey(row.description);
    if (!key || known.has(key)) continue;
    unseen.set(key, [...(unseen.get(key) ?? []), Number(row.amount_cents)]);
  }
  // The newest first (a sync's own rows), then the most frequent: under a cap, those are the answers that matter most.
  const samples: KeySample[] = [...unseen]
    .map(([key, amounts]) => ({ key, count: amounts.length, typicalAmount: median(amounts) / 100 }))
    .sort((a, b) => Number(first.has(b.key)) - Number(first.has(a.key)) || b.count - a.count || a.key.localeCompare(b.key));
  const chosen = options.maxShapes === undefined ? samples : samples.slice(0, options.maxShapes);
  const usage: AiUsage = { inputTokens: 0, outputTokens: 0, requests: 0 };
  let newlyCategorized = 0;

  for (let start = 0; start < chosen.length; start += BATCH_SIZE) {
    const batch = chosen.slice(start, start + BATCH_SIZE);
    let result: Awaited<ReturnType<typeof categorizeKeys>>;
    try {
      result = await categorizeKeys(ai, batch, undefined, options.instructions);
    } catch (failure) {
      return { newlyCategorized, deferred: samples.length - newlyCategorized, usage, failure };
    }
    usage.inputTokens += result.usage.inputTokens;
    usage.outputTokens += result.usage.outputTokens;
    usage.requests += result.usage.requests;
    await db.transaction(async (tx) => {
      for (const item of result.categories) {
        await tx.query(
          `INSERT INTO ai_description_categories (description_key, merchant, category, confidence, model)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT (description_key) DO NOTHING`,
          [item.key, item.merchant, item.category, item.confidence, ai.model],
        );
      }
    });
    newlyCategorized += result.categories.length;
    options.onProgress?.(start + batch.length, chosen.length);
  }
  return { newlyCategorized, deferred: samples.length - chosen.length, usage };
}
