import { z } from 'zod';
import { AWS_REGION_PATTERN, MAX_AI_PROMPT, MAX_CHAT_INSTRUCTIONS, MAX_CHAT_MESSAGE, MODEL_ID_PATTERN } from '../src/services/aiModels';
import { CAL_NAME_PATTERN, MAX_CAL_NAME } from '../src/services/cal';
import { isEmailAddress, MAX_RECIPIENTS } from '../src/services/emailAddress';
import { SIZE_UNITS } from '../src/services/products';
import { MAX_MONTHLY_LOOKUPS, RADIUS_CHOICES } from '../src/services/shopLocalSettings';
import type { AiPromptId, RepoApi } from '../src/types';

/**
 * Boundary validation for POST /api/rpc/<method>: each method's argument
 * tuple is parsed here before it reaches a repository, so the domain
 * invariants (real "YYYY-MM-DD" dates, integer cents) are enforced at the
 * door rather than trusted from the client.
 *
 * The JSON wire format cannot carry `undefined`, so the client sends `null`
 * for "absent/clear this optional field"; `.nullish()` accepts both.
 */

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected "YYYY-MM-DD"')
  .refine((value) => {
    const [y, m, d] = value.split('-').map(Number) as [number, number, number];
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  }, 'not a real calendar date');

const cents = z.number().int().safe();
const id = z.number().int().positive();
/** Some accounts (the header's selection): one or more ids. */
const accountIds = z.array(id).min(1).max(500);
const text = (max: number) => z.string().max(max);
const optionalText = (max: number) => text(max).nullish();
/** Invalid/missing timestamps fall back to the server clock. */
const createdAt = z.string().nullish();

const account = z.object({
  name: text(200).trim().min(1),
  kind: z.enum(['deposit', 'debt']).nullish(),
  aprBps: z.number().int().min(0).max(10_000).nullish(),
  minimumPaymentCents: cents.nonnegative().nullish(),
  startingBalanceCents: cents,
  startingBalanceDate: isoDate,
  simplefinId: optionalText(200),
  createdAt,
});

const transaction = z.object({
  accountId: id,
  date: isoDate,
  description: text(500),
  amountCents: cents,
  category: optionalText(200),
  source: z.enum(['manual', 'import', 'simplefin', 'recurring-exception']),
  importHash: optionalText(300),
  createdAt,
});

const weekday = z.number().int().min(0).max(6);
const dayOfMonth = z.number().int().min(1).max(31);
const frequency = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('weekly'), intervalWeeks: z.union([z.literal(1), z.literal(2)]) }),
  z.object({ kind: z.literal('semimonthly'), days: z.tuple([dayOfMonth, dayOfMonth]) }),
  z.object({ kind: z.literal('monthlyDay'), day: dayOfMonth }),
  z.object({
    kind: z.literal('monthlyNthWeekday'),
    nth: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal('last')]),
    weekday,
  }),
  z.object({ kind: z.literal('everyNMonths'), months: z.union([z.literal(2), z.literal(3), z.literal(6), z.literal(12)]), day: dayOfMonth }),
]);

const rule = z.object({
  accountId: id,
  description: text(500),
  amountCents: cents,
  category: optionalText(200),
  frequency,
  startDate: isoDate,
  endDate: isoDate.nullish(),
  purpose: z.enum(['occasion', 'goal']).nullish(),
  createdAt,
});

const exception = z.object({
  ruleId: id,
  originalDate: isoDate,
  kind: z.enum(['skip', 'override']),
  override: z
    .object({ date: isoDate, description: text(500), amountCents: cents, category: optionalText(200) })
    .nullish(),
});

const recipientList = z
  .array(z.string().trim().refine(isEmailAddress, 'not an email address'))
  .max(MAX_RECIPIENTS, `at most ${MAX_RECIPIENTS} addresses`)
  // The same person twice (whatever the case) gets one email.
  .transform((list) => list.filter((address, i) => list.findIndex((other) => other.toLowerCase() === address.toLowerCase()) === i));

export const alertSettings = z.object({
  enabled: z.boolean(),
  recipients: recipientList.nullish(),
  lowBalance: z.boolean(),
  billsDue: z.boolean(),
  overdue: z.boolean(),
  weekly: z.boolean(),
  aiAssessment: z.boolean().nullish(),
  notifications: z.boolean().nullish(),
  subscriptions: z.boolean().nullish(),
  sendHour: z.number().int().min(0).max(23),
  accountIds: z.array(id).max(50).nullish(),
});

const budget = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/, 'not a budget id'),
  name: z.string().trim().min(1).max(80),
  monthlyLimitCents: z.number().int().positive().max(100_000_000),
  createdAt: isoDate.nullish().transform((v) => v ?? undefined),
  rule: z
    .object({
      categories: z.array(text(80)).max(40),
      stores: z.array(z.string().trim().min(1).max(80)).max(40).nullish().transform((v) => v ?? undefined),
      weekdaysOnly: z.boolean().nullish().transform((v) => v ?? undefined),
      maxPerPurchaseCents: z.number().int().positive().max(100_000_000).nullish().transform((v) => v ?? undefined),
    })
    .refine((rule) => rule.categories.length > 0 || (rule.stores?.length ?? 0) > 0, 'pick at least one category or store'),
  email: z.object({ enabled: z.boolean(), recipients: recipientList.nullish().transform((v) => v ?? undefined) }).nullish().transform((v) => v ?? undefined),
});

const settings = z.object({
  lowBalanceThresholdCents: cents,
  autoCategorize: z.boolean().nullish(),
  aiModel: z.string().regex(MODEL_ID_PATTERN, 'not a model id').nullish(),
  chatInstructions: z.string().max(MAX_CHAT_INSTRUCTIONS).nullish(),
  // Cal's name goes into the chat's instructions (CAL_NAME_PATTERN).
  cal: z
    .object({
      name: z
        .string()
        .trim()
        .min(1, 'Give Cal a name.')
        .max(MAX_CAL_NAME)
        .regex(CAL_NAME_PATTERN, 'Use letters, numbers and spaces in the name.'),
      style: z.enum(['playful', 'warm', 'plain']),
      motion: z.enum(['system', 'full', 'still', 'off']),
      around: z.boolean().nullish(),
      signOff: z.boolean().nullish(),
    })
    .nullish(),
  autoSyncHours: z.number().int().min(0).max(168).nullish(),
  receiptsFolder: z.string().trim().min(1).max(1_000).nullish(),
  setupDone: z.boolean().nullish(),
  shopLocal: z
    .object({
      enabled: z.boolean(),
      area: z
        .object({
          query: z.string().trim().min(1).max(200),
          label: z.string().trim().min(1).max(200),
          city: z.string().max(100).nullish().transform((value) => value ?? undefined),
          state: z.string().max(100).nullish().transform((value) => value ?? undefined),
          // To two decimals (about a kilometre): never a precise point.
          lat: z.number().min(-90).max(90).transform((value) => Math.round(value * 100) / 100),
          lon: z.number().min(-180).max(180).transform((value) => Math.round(value * 100) / 100),
        })
        .nullish()
        .transform((value) => value ?? undefined),
      radiusMiles: z.number().refine((miles) => (RADIUS_CHOICES as readonly number[]).includes(miles), 'not one of the radius choices'),
      priceTolerance: z.enum(['cheaper', '5', '10', '20', 'any']),
      includeEquivalents: z.boolean(),
      includeChains: z.boolean(),
      autoResearch: z.boolean(),
      // Saved before this existed: on, like the default.
      emailDeals: z.boolean().nullish().transform((value) => value ?? true),
      monthlyLookups: z.number().int().min(0).max(MAX_MONTHLY_LOOKUPS),
    })
    .nullish(),
  // The user's versions of the four AI prompts: known jobs only.
  alerts: alertSettings.nullish(),
  defaultAccountFilter: z.union([z.literal('all'), accountIds]).nullish(),
  ignoredRecurring: z.array(text(300)).max(1_000).nullish(),
  simplefinIgnoredIds: z.array(text(200)).max(500).nullish(),
  dismissedSubscriptionFindings: z.array(text(1_000)).max(2_000).nullish(),
  cancelledSubscriptions: z
    .array(z.object({ key: text(1_000), on: isoDate }))
    .max(2_000)
    .nullish(),
  budgets: z
    .array(budget)
    .max(30)
    .refine((list) => new Set(list.map((item) => item.id)).size === list.length, 'two budgets share an id')
    .nullish(),
});

/** POST /api/ai/connection: which AI service to use, and (when given) its new key and Bedrock's region. */
export const aiConnectionRequest = z.object({
  provider: z.enum(['anthropic', 'openai', 'bedrock']),
  // Keys are single tokens: nothing that could break out of a .env line (spaces, quotes, line breaks).
  apiKey: z
    .string()
    .trim()
    .min(20, "That's too short to be an API key.")
    // Short-term Bedrock keys are long (a signed address, base64-encoded).
    .max(4_096, "That's too long to be an API key.")
    .regex(/^[A-Za-z0-9_\-.:=+/]+$/, "That doesn't look like an API key — paste just the key.")
    .optional(),
  region: z.string().regex(AWS_REGION_PATTERN, 'Not an AWS region (like us-east-1).').optional(),
  /** false: save the key only, and keep using the service in use (Shop Local's web search key). */
  use: z.boolean().optional(),
});

const aiPrompt = z.string().max(MAX_AI_PROMPT, `A prompt can be at most ${MAX_AI_PROMPT.toLocaleString('en-US')} characters.`).optional();

/**
 * POST /api/ai/prompts: the user's versions of the four prompts. Every id is
 * listed (`satisfies` fails the build when one is added to AiPromptId and not
 * here); one the app no longer knows is dropped, never refused, so a leftover
 * can't block a save.
 */
export const aiPromptsRequest = z.object({
  prompts: z.object({ categorize: aiPrompt, insights: aiPrompt, weekly: aiPrompt, receipt: aiPrompt } satisfies Record<AiPromptId, z.ZodTypeAny>),
});

/** POST /api/simplefin/connection: a SimpleFIN setup token (base64), claimed at once and never stored. */
export const simplefinConnectRequest = z.object({
  token: z
    .string()
    .transform((value) => value.replace(/\s+/g, ''))
    .pipe(z.string().min(20, "That's too short to be a setup token.").max(4_096).regex(/^[A-Za-z0-9+/=_-]+$/, "That isn't a SimpleFIN setup token — paste just the token.")),
});

/** POST /api/ai/connection/remove: which service's key to forget. */
export const aiConnectionRemoveRequest = z.object({ provider: z.enum(['anthropic', 'openai', 'bedrock']) });

/** POST /api/alerts/gmail/app-password: the Gmail address and its app password (16 letters; Google shows them in groups of four). */
export const gmailAppPasswordRequest = z.object({
  address: z.string().trim().refine(isEmailAddress, 'Not an email address.'),
  appPassword: z
    .string()
    .transform((value) => value.replace(/\s+/g, ''))
    .refine((value) => /^[a-zA-Z]{16}$/.test(value), 'An app password is 16 letters (Google shows them in four groups of four).'),
});

/** POST /api/alerts/budget-test: which saved budget's email to send now. */
export const budgetTestRequest = z.object({ budgetId: z.string().regex(/^[a-z0-9-]{1,40}$/) });

const withId = <T extends z.ZodRawShape>(shape: z.ZodObject<T>) => shape.extend({ id });
const legacyDump = z.object({
  accounts: z.array(withId(account)).max(1_000),
  transactions: z.array(withId(transaction)).max(500_000),
  recurringRules: z.array(withId(rule)).max(10_000),
  recurringExceptions: z.array(withId(exception)).max(100_000),
  settings: settings.nullish(),
});

/** Argument-tuple schema per RPC method. A method missing here is not callable. */
export const rpcArgs: { [K in keyof RepoApi]: z.ZodTypeAny } = {
  listAccounts: z.tuple([]),
  createAccount: z.tuple([account]),
  updateAccount: z.tuple([id, account.partial()]),
  deleteAccount: z.tuple([id]),

  listTransactionsThrough: z.union([z.tuple([isoDate]), z.tuple([isoDate, accountIds.nullish()])]),
  createTransaction: z.tuple([transaction]),
  updateTransaction: z.tuple([id, transaction.partial()]),
  deleteTransaction: z.tuple([id]),
  bulkCreateTransactions: z.tuple([z.array(transaction).max(100_000)]),
  listCategories: z.tuple([]),
  listTransactionsByCategory: z.union([z.tuple([isoDate, isoDate, text(200).trim().min(1)]), z.tuple([isoDate, isoDate, text(200).trim().min(1), accountIds.nullable()])]),
  searchTransactions: z.union([z.tuple([text(100)]), z.tuple([text(100), accountIds.nullish()])]),

  listRules: z.union([z.tuple([]), z.tuple([accountIds.nullish()])]),
  createRule: z.tuple([rule]),
  createRules: z.tuple([z.array(rule).max(500)]),
  updateRule: z.tuple([id, rule.partial()]),
  deleteRule: z.tuple([id]),
  listExceptions: z.tuple([]),
  putException: z.tuple([exception]),

  getSettings: z.tuple([]),
  saveSettings: z.tuple([settings]),

  importLegacyData: z.tuple([legacyDump]),
};

const linkChoice = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('create') }),
  z.object({ kind: z.literal('link'), accountId: id }),
  z.object({ kind: z.literal('skip') }),
]);

export const syncRequest = z.object({ choices: z.record(text(200), linkChoice) });

export const correctionRequest = z.object({ transactionId: id, merchant: text(80).trim().min(1), category: text(200).trim().min(1), sameAmount: z.boolean().optional() });

/** POST /api/import/ofx/*: the file's text, and (to import) which account each statement goes into. */
export const ofxPreviewRequest = z.object({ text: z.string().min(1).max(20_000_000) });
/** POST /api/import/batches/remove: the imports to undo. */
export const removeBatchesRequest = z.object({ ids: z.array(id).min(1).max(1_000) });

export const ofxCommitRequest = ofxPreviewRequest.extend({
  fileName: z.string().max(255).nullish(),
  // An account's id, 'new' (make the account from the file), or null (skip).
  choices: z
    .record(z.string().regex(/^\d+$/), z.union([id, z.literal('new')]).nullable())
    .transform((choices) => Object.fromEntries(Object.entries(choices).map(([index, choice]) => [Number(index), choice]))),
});

/**
 * POST /api/receipts/upload: the shape only — the service says, plainly, what's
 * wrong with a picture (not one, too big) or the batch (too many).
 */
export const receiptUploadRequest = z.object({
  pictures: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(255),
        jpeg: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, 'not base64'),
        hash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
      }),
    )
    .max(100),
});

/** A receipt id in a URL. */
export const receiptId = z.coerce.number().int().positive().max(2_147_483_647);

/** POST /api/receipts/:id/link: which transaction it is, or null for none. */
export const receiptLinkRequest = z.object({ transactionId: z.number().int().positive().nullable() });

/** A receipt's line (its place in the items read). */
export const receiptLine = z.coerce.number().int().min(0).max(299);
export const productId = z.coerce.number().int().positive().max(2_147_483_647);

/** Blank is none. */
const blankable = (max: number) => z.string().trim().max(max).nullish().transform((value) => value || null);

/** POST /api/products/:id: the user's name and details for a product. */
export const productChangesRequest = z.object({
  name: z.string().trim().min(1, 'Give it a name.').max(160),
  brand: blankable(80),
  variant: blankable(80),
  sizeValue: z.number().positive().max(100_000).nullish(),
  sizeUnit: z.enum(SIZE_UNITS).nullish(),
  packCount: z.number().int().min(1).max(1_000).nullish(),
});

/** POST /api/products/:id/merge: "same product as" another. */
export const productMergeRequest = z.object({ into: productId });

/** Whole cents, never negative (a price, a shipping charge, a discount), up to $10M. */
const amazonCents = z.number().int().min(0).max(1_000_000_000);
const amazonShipment = z.object({
  orderId: z.string().regex(/^[\w-]{3,40}$/, 'not an Amazon order id'),
  orderDate: isoDate,
  shipDate: isoDate.nullish().transform((value) => value ?? undefined),
  wholeOrder: z.literal(true).nullish().transform((value) => value ?? undefined),
  items: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(300),
        asin: z.string().regex(/^[A-Z0-9]{10}$/).nullish().transform((value) => value ?? undefined),
        quantity: z.number().int().min(1).max(1_000),
        unitPriceCents: amazonCents,
        shippingCents: amazonCents,
        discountCents: amazonCents,
      }),
    )
    .min(1)
    .max(500),
  discountCents: amazonCents.positive().nullish().transform((value) => value ?? undefined),
  totalCents: amazonCents.positive().nullish().transform((value) => value ?? undefined),
});

/** POST /api/import/amazon/preview and /commit: what the page read from Amazon's order history (no addresses or cards — the page never reads them). */
export const amazonImportRequest = z.object({ shipments: z.array(amazonShipment).min(1).max(50_000), fileName: z.string().max(255).nullish() });
export const amazonRemoveRequest = z.object({ ids: z.array(id).min(1).max(500) });

/** GET /api/shop-local/summary?from=&to=: a period, at most a few years. */
export const shopLocalPeriod = z
  .object({ from: isoDate, to: isoDate })
  .refine((period) => period.from <= period.to, 'from must not be after to');

/** The local shopping list and the user's say on recommendations. */
export const shoppingAddRequest = z.object({ productId: id });
export const shoppingBoughtRequest = z.object({ storeId: id.nullish().transform((value) => value ?? null) });
export const shoppingAnswerRequest = z.object({ transactionId: id, yes: z.boolean(), storeId: id.nullish().transform((value) => value ?? null) });
export const productFeedbackRequest = z.object({ saved: z.boolean().optional(), dismissed: z.boolean().optional() }).refine((say) => say.saved !== undefined || say.dismissed !== undefined, 'Say saved or dismissed.');
export const listingFlagRequest = z.object({ flagged: z.boolean() });

/** POST /api/shop-local/stores/:id/ownership: the user's say-so about who owns a store. */
export const storeOwnershipRequest = z.object({ ownership: z.enum(['independent', 'local-chain', 'regional', 'national', 'unknown']) });

/** POST /api/shop-local/locate: a place as typed (a town and state, or a ZIP code). */
export const shopLocalLocateRequest = z.object({ query: z.string().trim().min(2, 'Type a town and state, or a ZIP code.').max(200) });

/** A conversation id in a chat URL. */
export const chatId = z.coerce.number().int().positive().max(2_147_483_647);

/** POST /api/ai/chat/:id/messages: one question. */
export const chatMessageRequest = z.object({ text: z.string().trim().min(1, 'Type a question.').max(MAX_CHAT_MESSAGE) });

/** The header's account selection, as a list or — in an address — "3,7". */
const accountIdsOf = z.preprocess((value) => (typeof value === 'string' ? value.split(',').filter(Boolean).map(Number) : value), accountIds.nullish());

export const reportRequest = z
  .object({ periodStart: isoDate, periodEnd: isoDate, accountIds: accountIdsOf })
  .refine((value) => value.periodStart <= value.periodEnd, 'periodStart must not be after periodEnd');

/** POST /api/alerts/test: the Settings form's unsaved values, when it sends them. */
export const testEmailRequest = z
  .object({ alerts: alertSettings.nullish(), lowBalanceThresholdCents: cents.nullish() })
  .transform(({ alerts, lowBalanceThresholdCents }) => ({
    ...(alerts && { alerts: { ...alerts, recipients: alerts.recipients ?? undefined, accountIds: alerts.accountIds ?? undefined, aiAssessment: alerts.aiAssessment ?? undefined, notifications: alerts.notifications ?? undefined, subscriptions: alerts.subscriptions ?? undefined } }),
    ...(lowBalanceThresholdCents !== null && lowBalanceThresholdCents !== undefined && { lowBalanceThresholdCents }),
  }));

/** POST /api/alerts/gmail/start: whether the app was in demo mode (it returns there). */
export const gmailStartRequest = z.object({ demo: z.boolean().nullish() }).transform(({ demo }) => ({ demo: demo === true }));

/** POST /api/desktop: open the desktop app at login, or not. */
export const desktopRequest = z.object({ openAtLogin: z.boolean() }).strict();

/** POST /api/cal/celebrations/seen: a celebration was shown. */
export const celebrationSeenRequest = z.object({ key: z.string().min(1).max(200) }).strict();
