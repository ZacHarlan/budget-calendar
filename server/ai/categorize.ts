import { z } from 'zod';
import type { AiUsage } from '../../src/types';
import { CATEGORIES } from './categories';
import type { AiClient } from './client';
import { systemPrompt, TOOL_NAMES } from './prompts';

/** One distinct description shape, with enough context to classify it. */
export interface KeySample {
  key: string;
  count: number;
  /** Signed typical (median) amount in dollars — direction matters (refund vs purchase). */
  typicalAmount: number;
}

export interface KeyCategory {
  key: string;
  merchant: string;
  category: string;
  confidence: number;
}

/** Items per request: keeps each response well inside the output limit. */
export const BATCH_SIZE = 120;

const resultSchema = z.object({
  items: z.array(
    z.object({
      key: z.string(),
      merchant: z.string().trim().min(1).max(80),
      category: z.enum(CATEGORIES),
      confidence: z.number().min(0).max(1),
    }),
  ),
});

const TOOL = {
  name: TOOL_NAMES.categorize,
  description: 'Record the merchant name, category, and confidence for every description item.',
  input_schema: {
    type: 'object' as const,
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            key: { type: 'string', description: 'The description exactly as given.' },
            merchant: { type: 'string' },
            category: { type: 'string', enum: [...CATEGORIES] },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
          },
          required: ['key', 'merchant', 'category', 'confidence'],
        },
      },
    },
    required: ['items'],
  },
};

export async function categorizeKeys(
  ai: AiClient,
  samples: KeySample[],
  onProgress: (done: number, total: number) => void = () => undefined,
  /** The user's version of the instructions (Settings › AI › Prompts); the built-in ones otherwise. */
  instructions?: string,
): Promise<{ categories: KeyCategory[]; usage: AiUsage }> {
  const system = systemPrompt('categorize', instructions);
  const usage: AiUsage = { inputTokens: 0, outputTokens: 0, requests: 0 };
  const categories: KeyCategory[] = [];

  for (let start = 0; start < samples.length; start += BATCH_SIZE) {
    const batch = samples.slice(start, start + BATCH_SIZE);
    const wanted = new Set(batch.map((sample) => sample.key));
    const result = await ai.callTool({
      system,
      user: `Classify these ${batch.length} items. "amount" is the typical signed amount in USD (negative = money out), "count" is how often it occurs.\n\n${JSON.stringify(
        batch.map((sample) => ({ key: sample.key, amount: sample.typicalAmount, count: sample.count })),
      )}`,
      tool: TOOL,
      schema: resultSchema,
      maxTokens: 32_000,
      effort: 'medium',
    });
    usage.inputTokens += result.usage.inputTokens;
    usage.outputTokens += result.usage.outputTokens;
    usage.requests += result.usage.requests;

    // Keep only answers for keys we asked about; anything the model skipped
    // simply stays uncategorized and is retried on the next run.
    for (const item of result.data.items) {
      if (!wanted.delete(item.key)) continue;
      categories.push(item);
    }
    onProgress(Math.min(start + BATCH_SIZE, samples.length), samples.length);
  }
  return { categories, usage };
}
