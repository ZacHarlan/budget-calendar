import { z } from 'zod';
import type { AiAggregates, AiNarrative, AiUsage } from '../../src/types';
import type { AiClient } from './client';
import { systemPrompt, TOOL_NAMES } from './prompts';

const narrativeSchema = z.object({
  summary: z.string().trim().min(1).max(1_500),
  insights: z.array(z.object({ title: z.string().max(120), detail: z.string().max(600), kind: z.enum(['positive', 'warning', 'info']) })).max(10),
  subscriptions: z.array(z.object({ merchant: z.string().max(80), monthlyCents: z.number().int().nonnegative(), note: z.string().max(300).optional() })).max(30),
  anomalies: z.array(z.object({ title: z.string().max(120), detail: z.string().max(600) })).max(8),
  suggestions: z
    .array(z.object({ title: z.string().max(120), detail: z.string().max(600), estimatedMonthlySavingsCents: z.number().int().nonnegative().optional() }))
    .max(8),
});

const text = { type: 'string' };
const TOOL = {
  name: TOOL_NAMES.insights,
  description: 'Record the written analysis of the budget report.',
  input_schema: {
    type: 'object' as const,
    properties: {
      summary: { type: 'string', description: '3-5 sentence plain-language overview of the period.' },
      insights: {
        type: 'array',
        description: '4-8 specific observations, most important first.',
        items: { type: 'object', properties: { title: text, detail: text, kind: { type: 'string', enum: ['positive', 'warning', 'info'] } }, required: ['title', 'detail', 'kind'] },
      },
      subscriptions: {
        type: 'array',
        description: 'Recurring charges that are subscriptions or memberships, with their cost normalized to a month, in integer cents.',
        items: { type: 'object', properties: { merchant: text, monthlyCents: { type: 'integer' }, note: text }, required: ['merchant', 'monthlyCents'] },
      },
      anomalies: { type: 'array', description: 'Unusual items worth a second look; empty if none.', items: { type: 'object', properties: { title: text, detail: text }, required: ['title', 'detail'] } },
      suggestions: {
        type: 'array',
        description: '2-5 concrete actions grounded in the data.',
        items: { type: 'object', properties: { title: text, detail: text, estimatedMonthlySavingsCents: { type: 'integer' } }, required: ['title', 'detail'] },
      },
    },
    required: ['summary', 'insights', 'subscriptions', 'anomalies', 'suggestions'],
  },
};

const dollars = (cents: number): number => Math.round(cents) / 100;

/** The aggregates as the model sees them: dollars, no ids, nothing row-level beyond the ten largest purchases. */
function forModel(a: AiAggregates): unknown {
  return {
    period: { start: a.periodStart, end: a.periodEnd, transactions: a.transactionCount },
    totals: { income: dollars(a.incomeCents), spending: dollars(a.spendingCents), net: dollars(a.netCents), fees_and_interest: dollars(a.feesCents), internal_transfers_excluded: dollars(a.internalTransferCents) },
    spending_by_category: a.byCategory.filter((c) => c.spentCents > 0).map((c) => ({ category: c.category, spent: dollars(c.spentCents), transactions: c.count })),
    income_by_category: a.byCategory.filter((c) => c.incomeCents > 0).map((c) => ({ category: c.category, received: dollars(c.incomeCents) })),
    by_month: a.byMonth.map((m) => ({ month: m.month, income: dollars(m.incomeCents), spending: dollars(m.spendingCents) })),
    top_merchants: a.topMerchants.map((m) => ({ merchant: m.merchant, category: m.category, spent: dollars(m.spentCents), transactions: m.count })),
    recurring_charges: a.recurring.map((r) => ({ merchant: r.merchant, category: r.category, typical_amount: dollars(r.typicalCents), every_days: r.cadenceDays, times_seen: r.count, last_seen: r.lastDate })),
    largest_purchases: a.largest.map((l) => ({ date: l.date, merchant: l.merchant, category: l.category, amount: dollars(-l.amountCents) })),
    uncategorized_transactions: a.uncategorizedCount,
  };
}

/** `instructions`: the user's version (Settings › AI › Prompts); the built-in ones otherwise. */
export async function writeNarrative(ai: AiClient, aggregates: AiAggregates, instructions?: string): Promise<{ narrative: AiNarrative; usage: AiUsage }> {
  const result = await ai.callTool({
    system: systemPrompt('insights', instructions),
    user: `Here is the report data.\n\n${JSON.stringify(forModel(aggregates), null, 1)}`,
    tool: TOOL,
    schema: narrativeSchema,
    maxTokens: 16_000,
    effort: 'high',
  });
  return { narrative: result.data, usage: result.usage };
}
