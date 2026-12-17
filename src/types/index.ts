/**
 * Canonical shared types for Budget Calendar.
 *
 * All cross-layer types live here. Dates are always "YYYY-MM-DD" strings
 * (never serialized Date objects — UTC drift corrupts day placement).
 * Money is always integer cents; formatting happens only at the display edge.
 */

/** A calendar date as "YYYY-MM-DD". */
export type ISODate = string;

/** Holds money (checking, savings) or owes it (credit card, loan). */
export type AccountKind = 'deposit' | 'debt';

export interface Account {
  id?: number;
  name: string;
  /** Inferred from the balance sign when not given; the user can correct it. */
  kind?: AccountKind;
  /** Whether the kind follows the bank's balance ('inferred', re-checked each sync) or was chosen ('user'). Set by the server. */
  kindSource?: 'inferred' | 'user';
  /** A debt's interest rate in basis points (2999 = 29.99%); estimated from interest charges when unset. */
  aprBps?: number;
  /** A debt's required monthly payment; estimated from its history when unset. */
  minimumPaymentCents?: number;
  /** Balance of the account as of `startingBalanceDate`, in integer cents. */
  startingBalanceCents: number;
  /** The date the starting balance was accurate ("as-of" date). */
  startingBalanceDate: ISODate;
  /** SimpleFIN account id this account syncs from, once linked. */
  simplefinId?: string;
  createdAt: string;
}

export type TransactionSource = 'manual' | 'import' | 'simplefin' | 'recurring-exception';

export interface Transaction {
  id?: number;
  accountId: number;
  date: ISODate;
  description: string;
  /** Signed cents: credits positive, debits negative. Never zero-ambiguous floats. */
  amountCents: number;
  category?: string;
  source: TransactionSource;
  /** Dedup key on bank-synced rows ("simplefin:<id>"); older CSV-imported rows carry a content hash. */
  importHash?: string;
  createdAt: string;
}

/** Recurrence frequency — a discriminated union, one variant per supported rule. */
export type Frequency =
  | { kind: 'weekly'; intervalWeeks: 1 | 2 }
  | { kind: 'semimonthly'; days: [number, number] }
  | { kind: 'monthlyDay'; day: number }
  | { kind: 'monthlyNthWeekday'; nth: 1 | 2 | 3 | 4 | 'last'; weekday: Weekday }
  /** Every 2, 3, 6 or 12 months on a day, in phase with the start date's month (quarterly insurance, annual renewals). */
  | { kind: 'everyNMonths'; months: 2 | 3 | 6 | 12; day: number };

/** 0 = Sunday … 6 = Saturday (matches Date.getDay()). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface RecurringRule {
  id?: number;
  accountId: number;
  description: string;
  /** Signed cents: credits positive, debits negative. */
  amountCents: number;
  category?: string;
  frequency: Frequency;
  startDate: ISODate;
  endDate?: ISODate;
  /**
   * 'occasion': planned spending for a birthday or anniversary — projected like
   * any rule, but not a bill: never linked to a payee, never overdue, never a
   * "bill due" email, and taken out of the everyday-spending average so it is
   * counted once.
   * 'goal': a savings goal — its target going out once, on its date (the rule
   * starts and ends that day); planned spending in the same way.
   */
  purpose?: 'occasion' | 'goal';
  createdAt: string;
}

/** Savings goals and where each one's saving stands by its plan (services/goals.ts). */
export interface GoalPlan {
  /** Goals still ahead first, soonest first; then those whose day has come. */
  goals: {
    ruleId: number;
    name: string;
    /** The day the money is needed. */
    date: ISODate;
    targetCents: number;
    accountId: number;
    /** Negative once the day has gone by. */
    daysAway: number;
    past: boolean;
    /** This month's share (0 when none is due, or the day has gone by). */
    thisMonthCents: number;
    /** What the plan has aside by the end of this month. */
    asideCents: number;
    /** Months with a share still to come after this one. */
    monthsLeft: number;
  }[];
  /** Across the goals still ahead. */
  thisMonthCents: number;
  asideCents: number;
  targetCents: number;
}

/**
 * The yearly occasions, and when to set money aside for them: each one's
 * budget in a month before it, spread so no month carries several (see
 * services/occasions.ts).
 */
export interface OccasionPlan {
  /**
   * Each occasion's next date (today counts), soonest first, with the month ("YYYY-MM") its money goes aside.
   * `saved`: that month has passed and the occasion was already planned then, so the money is taken to be set aside.
   */
  upcoming: { ruleId: number; name: string; date: ISODate; budgetCents: number; daysAway: number; accountId: number; fundMonth: string; saved: boolean }[];
  /** Every occasion once: a year's worth. */
  annualCents: number;
  /** The months with something to set aside, soonest first, and for which occasions. */
  schedule: { month: string; cents: number; names: string[] }[];
  /** What to set aside this month (0 when nothing is due yet). */
  thisMonthCents: number;
}

/**
 * An exception to a recurring rule for one occurrence, keyed by the
 * occurrence's original date. History is never mutated silently:
 * "this occurrence only" edits/deletes become exception rows.
 */
export interface RecurringException {
  id?: number;
  ruleId: number;
  /** The original (pre-override) occurrence date this exception applies to. */
  originalDate: ISODate;
  kind: 'skip' | 'override';
  override?: {
    date: ISODate;
    description: string;
    amountCents: number;
    category?: string;
  };
}

/** A projected occurrence of a recurring rule, generated on the fly. */
export interface Occurrence {
  ruleId: number;
  accountId: number;
  /** Effective date (after applying any override). */
  date: ISODate;
  /** The rule-generated date, used as the exception key. */
  originalDate: ISODate;
  description: string;
  amountCents: number;
  category?: string;
  isOverride: boolean;
}

/** A bank description broken into display parts (see services/descriptionParser). */
export interface ParsedDescription {
  /** The readable name: "Hy-Vee", "Transfer to Emergency Fund", "Mobile deposit". */
  title: string;
  /** How the money moved: "Card", "ACH", "Bill pay", "ATM", "Transfer", "Fee", … */
  method?: string;
  /** Extra meaning worth keeping: ACH type ("Payroll"), "Refund", "Loan advance". */
  detail?: string;
  /** "Maple Groves, KS" */
  location?: string;
  /** The bank flagged it as a recurring charge. */
  recurring: boolean;
  /** The original text, always available to show on demand. */
  raw: string;
  /** False when the text was left untouched (e.g. something the user typed). */
  parsed: boolean;
}

/** What the parser learns from the user's own data (never hardcoded). */
export interface DescriptionContext {
  /** Upper-case city names seen in unambiguous rows. */
  cities: ReadonlySet<string>;
  /** Transfer reference ("SHARE 10") → readable account name. */
  accountRefs: ReadonlyMap<string, string>;
}

/** Either an actual transaction or a projected recurring occurrence. */
export type CalendarEntry =
  | { kind: 'transaction'; transaction: EnrichedTransaction; display?: ParsedDescription }
  | { kind: 'occurrence'; occurrence: Occurrence };

/** Per-day rollup shown in a calendar cell footer. */
export interface DaySummary {
  date: ISODate;
  /** Sum of that day's entries (credits − debits), signed cents. */
  netCents: number;
  /**
   * Projected balance entering the day (= previous day's end balance).
   * Drives the entry-level danger cascade: a day that BEGINS below the
   * low-balance threshold renders its entries red; the dip day itself
   * (which begins healthy) keeps normal entry tones.
   */
  startBalanceCents: number;
  /** Projected balance at end of that day for the active account filter. */
  endBalanceCents: number;
}

export interface DayData extends DaySummary {
  /** True when the day belongs to the displayed month (not a leading/trailing day). */
  inMonth: boolean;
  entries: CalendarEntry[];
}

/** Which top-level view the shell is showing. */
/** Every page in the app; the header groups them into sections (see components/layout/AppHeader). */
export type AppView = 'calendar' | 'spending' | 'budgets' | 'burndown' | 'networth' | 'year' | 'subscriptions' | 'receipts' | 'forecast' | 'debt' | 'local' | 'chat';

/** The header's account selection: "all" (All combined), or the accounts picked — one or several, ids ascending. */
export type AccountFilter = 'all' | number[];

/** The daily email: what to include, where to send it, when. */
export interface AlertSettings {
  enabled: boolean;
  /** Who gets the emails (at most MAX_RECIPIENTS); the connected Gmail address when empty. */
  recipients?: string[];
  lowBalance: boolean;
  billsDue: boolean;
  overdue: boolean;
  /** A Monday summary, whether or not anything needs attention. */
  weekly: boolean;
  /** Add an AI check-in to the Monday summary: the week, month and year against the ones before (one model call a week). */
  aiAssessment?: boolean;
  /** A subscription that went up in price, or one paid for twice (or several alike). Default on. */
  subscriptions?: boolean;
  /** Local hour (0–23) the day's email may go out from. */
  sendHour: number;
  /**
   * The desktop app only: show what needs attention as a notification on the
   * computer, once a day from the same hour — with or without email. Default on.
   */
  notifications?: boolean;
  /**
   * Accounts to email about — any kind; every account when empty. Bills due
   * and overdue items come from all of them; low balance and the Monday cash
   * lines only from those that hold money.
   */
  accountIds?: number[];
}

export type AlertKind = 'low-balance' | 'bill-due' | 'overdue' | 'cancelled-charged' | 'price-increase' | 'subscription-overlap' | 'local-deal';

/** One thing worth telling the user about, today. */
export interface Alert {
  kind: AlertKind;
  /** Stable identity: an alert with the same key is not sent again (a low balance: not within a week). */
  key: string;
  title: string;
  detail?: string;
  amountCents?: number;
  date?: ISODate;
}

/** A notification on the computer (the desktop app shows it; a click opens the app). */
export interface DesktopNotice {
  title: string;
  body: string;
}

/** The Monday summary. */
export interface WeeklySummary {
  key: string;
  /** What the watched accounts that hold money have today; absent when only cards and loans are watched. */
  balanceCents?: number;
  safeToSpend: SafeToSpend;
  billsNextWeek: { description: string; date: ISODate; amountCents: number }[];
  /** Each watched account's lowest point in the next 30 days. */
  lows: { accountId: number; name: string; date: ISODate; balanceCents: number }[];
  debt?: { owedCents: number; debtFreeMonth?: string; interestCents: number };
  /** The AI check-in, when switched on and it could be written. */
  assessment?: WeeklyAssessment;
  /** Cal's line for the day, when Settings › AI › Cal says to sign the email (code, never a model). */
  signOff?: { name: string; text: string };
}

/** The Monday email's AI check-in (server/ai/weeklyAssessment.ts): the model's words about figures the app computed. */
export interface WeeklyAssessment {
  headline: string;
  summary: string;
  points: { title: string; detail: string; tone: 'good' | 'watch' | 'neutral' }[];
  modelName: string;
}

export interface AlertDigest {
  alerts: Alert[];
  weekly?: WeeklySummary;
}

export interface AlertRun {
  createdAt: string;
  trigger: 'scheduled' | 'test';
  /** 'sending': the day is claimed and the send has not finished (or was interrupted — it is not retried). */
  status: 'sending' | 'sent' | 'nothing' | 'error';
  alertCount: number;
  message?: string;
}

/** Gmail connection as the app sees it — never the token itself. */
export interface GmailStatus {
  /** The OAuth client id and secret are in .env. */
  configured: boolean;
  /** Mail can be sent: an app password, or Google sign-in's refresh token, is stored. */
  connected: boolean;
  address?: string;
  /** How it sends, once connected. */
  via?: 'app-password' | 'google-sign-in';
}

export interface AlertStatus {
  gmail: GmailStatus;
  lastRun?: AlertRun;
}

/** Settings on the Settings form that are not saved yet — a test email can use them without saving. */
export interface UnsavedAlertSettings {
  alerts?: AlertSettings;
  lowBalanceThresholdCents?: number;
}

/** What one alert run did (or why it did nothing). */
export type AlertRunOutcome =
  | { ran: false; reason: 'disabled' | 'not-connected' | 'not-yet' | 'already-ran' | 'retry-later' }
  | { ran: true; status: AlertRun['status']; alertCount: number; message?: string };

/** The AI jobs outside the chat whose instructions can be edited in Settings. */
export type AiPromptId = 'categorize' | 'insights' | 'weekly' | 'receipt';
export type AiPromptTexts = Partial<Record<AiPromptId, string>>;

/** One editable prompt, as Settings shows it. */
export interface AiPromptInfo {
  id: AiPromptId;
  name: string;
  /** What the job is, and when an edit takes effect. */
  usedFor: string;
  /** The app's own instructions: what Reset puts back. */
  builtIn: string;
  /** Always added after the instructions, whatever they say: exact figures, privacy, the answer's format. */
  rules: string;
}

export interface AiPromptsConfig {
  prompts: AiPromptInfo[];
  maxLength: number;
  /**
   * The user's own versions (Settings › AI › Prompts), each replacing that
   * job's built-in instructions; the rules are added after them regardless.
   * Stored on their own, apart from the other settings. A job not here uses its built-in prompt.
   */
  saved: AiPromptTexts;
}

export interface AppSettings {
  /** Balances below this render amber as a low-balance warning. */
  lowBalanceThresholdCents: number;
  alerts?: AlertSettings;
  /** Categorize newly synced transactions right away (a small model call per sync). Default on. */
  autoCategorize?: boolean;
  /** The Bedrock model for everything AI (reports, categorizing, chat); BEDROCK_MODEL_ID from .env when unset. */
  aiModel?: string;
  /** The user's system prompt for the chat, added after the app's own instructions. */
  chatInstructions?: string;
  /** The chat's personality (Settings › AI › Chat): its name, how it talks, how much it moves. */
  cal?: CalSettings;
  /** The first-run welcome was finished or skipped: it never shows again. */
  setupDone?: boolean;
  /** Shop Local: local stores selling what the household buys. */
  shopLocal?: ShopLocalSettings;
  /** The folder receipt pictures arrive in, on a Mac (Settings › Receipts). Unset: RECEIPTS_DIR, else iCloud Drive/Receipts. */
  receiptsFolder?: string;
  /** Hours between automatic syncs of linked accounts (Settings › Bank; 0 = off). Unset: SIMPLEFIN_AUTO_SYNC_HOURS, else 12. */
  autoSyncHours?: number;
  /** The account filter the user last picked; the app opens on it. */
  defaultAccountFilter?: AccountFilter;
  /**
   * Forecast proposals the user turned off (their series keys): listed on the
   * Forecast page, never projected — there, in safe to spend, or in emails.
   */
  ignoredRecurring?: string[];
  /** SimpleFIN account ids the user chose not to sync (remembered default). */
  simplefinIgnoredIds?: string[];
  /** Price changes and overlaps the user has seen and is fine with (their keys): no longer shown or emailed. */
  dismissedSubscriptionFindings?: string[];
  /**
   * Subscriptions the user said they cancelled: each one's key and the day it
   * counts from. Not running from then on, unless it is charged again after it.
   */
  cancelledSubscriptions?: { key: string; on: ISODate }[];
  /** Monthly spending limits (Reports → Budgets), each with its own optional email. */
  budgets?: Budget[];
}

/** Which transactions count against a budget: all of the given conditions. */
export interface BudgetRule {
  /** Effective categories (the user's own, else the AI's); any of them. Empty = any category. */
  categories: string[];
  /** Store names, matched as words in the name the app shows or the bank's text; any of them. Empty = any store. */
  stores?: string[];
  /** Monday to Friday only. */
  weekdaysOnly?: boolean;
  /** Purchases larger than this don't count (a family dinner is not a lunch). */
  maxPerPurchaseCents?: number;
}

export interface Budget {
  id: string;
  name: string;
  monthlyLimitCents: number;
  /** The day it was made (none on budgets made before this was kept: treated as always there). */
  createdAt?: ISODate;
  rule: BudgetRule;
  /** Its own email: Monday progress, and a heads-up at 80% and when over. Empty recipients = the connected Gmail address. */
  email?: { enabled: boolean; recipients?: string[] };
}

/** One budget's month: what counted, and how that compares with the limit. */
export interface BudgetMonth {
  /** "YYYY-MM". */
  month: string;
  spentCents: number;
  limitCents: number;
  /** Matching purchases (refunds included, as negatives), oldest first. */
  purchases: { id?: number; date: ISODate; name: string; amountCents: number }[];
  /** Days left after today in this month that the rule counts (weekdays for a weekdays-only budget); 0 for a past month. */
  daysLeft: number;
  /** Where the month ends at this pace; absent too early in the month to say. */
  projectedCents?: number;
}

// ---------------------------------------------------------------------------
// SimpleFIN bank sync types (wire shapes per simplefin.org/protocol.html)
// ---------------------------------------------------------------------------

export interface SimplefinTransaction {
  /** Unique within its account. */
  id: string;
  /** Unix epoch seconds; 0 while the transaction is still pending. */
  posted: number;
  /** Numeric string, signed: deposits positive, withdrawals negative. */
  amount: string;
  description: string;
  pending?: boolean;
}

export interface SimplefinAccount {
  id: string;
  name: string;
  currency?: string;
  /** Numeric string. */
  balance: string;
  /** Unix epoch seconds the balance was accurate. */
  'balance-date': number;
  /** Protocol v1: the institution, inline. */
  org?: { name?: string; domain?: string };
  /** Protocol v2: key into `SimplefinAccountSet.connections`. */
  conn_id?: string;
  transactions?: SimplefinTransaction[];
}

export interface SimplefinAccountSet {
  /** Protocol v1: human-readable messages. */
  errors?: string[];
  /** Protocol v2: structured errors. */
  errlist?: { code: string; msg: string }[];
  connections?: { conn_id: string; name: string }[];
  accounts: SimplefinAccount[];
}

/** One bank account as shown in the sync modal (no transaction data). */
export interface SimplefinAccountPreview {
  simplefinId: string;
  /** "Institution – Account name", sanitized. */
  label: string;
  transactionCount: number;
  /** Existing link → remembered skip → create. */
  defaultChoice: SimplefinLinkChoice;
}

export interface SimplefinPreview {
  accounts: SimplefinAccountPreview[];
  warnings: string[];
}

export interface SimplefinSyncRun {
  startedAt: string;
  trigger: 'manual' | 'scheduled';
  status: 'running' | 'ok' | 'error';
  imported: number;
  message?: string;
}

/** Settings › Your data: backups of the built-in database (server/backup.ts). */
export type BackupStatus =
  | {
      supported: true;
      /** Where the automatic ones are kept. */
      backupsDir: string;
      /** Newest first: daily (7 kept), before an update, before a restore. */
      automatic: { name: string; kind: 'daily' | 'before-update' | 'before-restore'; createdAt: string; bytes: number }[];
    }
  | { supported: false; reason: string };

/** What a notice about something that stopped working is about. */
export type AttentionArea = 'email' | 'ai' | 'bank' | 'backup';
/** The Settings section where each kind of problem is put right (a subset of the Settings dialog's sections). */
export type AttentionSection = 'email' | 'ai' | 'bank' | 'data';

/**
 * Something the app depends on has stopped working (GET /api/attention):
 * shown under the header with a button to the Settings section that fixes it.
 */
export interface AttentionProblem {
  /** Stable per kind of problem ("email", "bank-warning"…), so hiding one lasts while it stays the same kind. */
  id: string;
  area: AttentionArea;
  /** Plain words, ending with what to do. */
  message: string;
  section: AttentionSection;
}

export interface SimplefinStatus {
  /** True once .env holds a setup token or an access URL. */
  configured: boolean;
  /** Connected to the bank: an access URL is saved (never sent here). */
  connected: boolean;
  /** A sync's new transactions are being categorized right now; the outcome lands on lastRun.message. */
  categorizing?: boolean;
  lastRun?: SimplefinSyncRun;
}

/** What to do with one SimpleFIN account during a sync. */
export type SimplefinLinkChoice =
  | { kind: 'create' }
  | { kind: 'link'; accountId: number }
  | { kind: 'skip' };

export interface SimplefinAccountResult {
  simplefinId: string;
  accountName: string;
  imported: number;
  skippedDuplicates: number;
  skippedPending: number;
}

export interface SimplefinSyncResult {
  accounts: SimplefinAccountResult[];
  /** The new transactions are being categorized in the background (see SimplefinStatus.categorizing). */
  categorizing?: boolean;
  /** Sanitized messages from the bank connection + per-row problems. */
  warnings: string[];
}

// ---------------------------------------------------------------------------
// API contract: the repository functions the server exposes over
// POST /api/rpc/<method>. src/db/ (client) and server/repos.ts (Postgres)
// both implement this interface, so the two sides cannot drift apart.
// ---------------------------------------------------------------------------

export interface RepoApi {
  listAccounts(): Promise<Account[]>;
  createAccount(account: Omit<Account, 'id'>): Promise<number>;
  updateAccount(id: number, changes: Partial<Account>): Promise<void>;
  /** Deletes the account AND its transactions, rules, and exceptions. */
  deleteAccount(id: number): Promise<void>;

  /** `accountIds` narrows to those accounts (the header's selection); absent = all. The same for the methods below. */
  listTransactionsThrough(through: ISODate, accountIds?: number[]): Promise<EnrichedTransaction[]>;
  createTransaction(tx: Omit<Transaction, 'id'>): Promise<number>;
  updateTransaction(id: number, changes: Partial<Transaction>): Promise<void>;
  deleteTransaction(id: number): Promise<void>;
  bulkCreateTransactions(txs: Omit<Transaction, 'id'>[]): Promise<void>;
  listCategories(): Promise<string[]>;
  /** Finds transactions across all history. */
  searchTransactions(query: string, accountIds?: number[]): Promise<TransactionSearchResult>;
  /** The transactions behind one report category (effective category: the user's, else the AI's, else "Uncategorized"), newest first. */
  /** The Reports page follows the header's account selection. */
  listTransactionsByCategory(periodStart: ISODate, periodEnd: ISODate, category: string, accountIds?: number[] | null): Promise<EnrichedTransaction[]>;

  listRules(accountIds?: number[]): Promise<RecurringRule[]>;
  createRule(rule: Omit<RecurringRule, 'id'>): Promise<number>;
  /** Several rules in one transaction (all or none); ids in the same order. */
  createRules(rules: Omit<RecurringRule, 'id'>[]): Promise<number[]>;
  updateRule(id: number, changes: Partial<RecurringRule>): Promise<void>;
  deleteRule(id: number): Promise<void>;
  listExceptions(): Promise<RecurringException[]>;
  putException(exception: Omit<RecurringException, 'id'>): Promise<void>;

  getSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<void>;

  importLegacyData(dump: LegacyDump): Promise<LegacyImportResult>;
}

/**
 * A stored transaction plus what the app has learned about it: the AI's
 * clean merchant name and the category it counts under. Returned wherever
 * the UI shows transactions (calendar, search, report drill-down), so every
 * view agrees on a transaction's category.
 */
export interface EnrichedTransaction extends Transaction {
  /** e.g. "Sunrise Family Chiropractic" for the bank's "SUNRISE FAMILY CH". */
  merchant?: string;
  /** What this counts under in reports: the user's own category, else the AI's. */
  effectiveCategory?: string;
  /** True when `effectiveCategory` came from the AI rather than from the user. */
  categoryFromAi?: boolean;
}

/** What one merchant cost inside a category, for the drill-down breakdown. */
export interface MerchantTotal {
  merchant: string;
  /** Money out, positive cents. */
  spentCents: number;
  /** Money back (refunds), positive cents. */
  refundedCents: number;
  /** spent − refunded: what this merchant actually cost. */
  netCents: number;
  count: number;
}

/** A category transaction with the name it is shown and grouped under. */
export interface NamedTransaction extends EnrichedTransaction {
  displayMerchant: string;
}

export interface TransactionSearchResult {
  /** Newest first, capped (see `totalCount` for how many matched in all). */
  hits: EnrichedTransaction[];
  totalCount: number;
  /** Signed sum over ALL matches, not just the returned hits. */
  totalCents: number;
  firstDate?: ISODate;
  lastDate?: ISODate;
}

/** Everything the pre-Postgres app kept in the browser's IndexedDB. */
export interface LegacyDump {
  accounts: Account[];
  transactions: Transaction[];
  recurringRules: RecurringRule[];
  recurringExceptions: RecurringException[];
  settings?: AppSettings;
}

export interface LegacyImportResult {
  accounts: number;
  transactions: number;
  recurringRules: number;
  recurringExceptions: number;
}

// ---------------------------------------------------------------------------
// AI reporting (Claude on Amazon Bedrock; all model calls happen server-side)
// ---------------------------------------------------------------------------

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  requests: number;
}

/** The AI service the app uses: the Anthropic API, OpenAI, or Claude on Amazon Bedrock. */
export type AiProviderName = 'anthropic' | 'openai' | 'bedrock';

export interface AiStatus {
  provider: AiProviderName;
  /** How the service is named in a sentence: "the Anthropic API", "OpenAI", "Amazon Bedrock". */
  serviceName: string;
  /** True once .env holds the key for that service. */
  configured: boolean;
  /** Every service with a key saved in .env — Settings can switch to these without a new one. */
  savedKeys: AiProviderName[];
  /** The model id in effect: the one picked in Settings, else .env's, else the service's default. */
  model: string;
  /** Its everyday name ("Claude Opus 5.5"). */
  modelName: string;
  region: string;
  /** The categories the model chooses from (offered when correcting one). */
  categories: string[];
  /** When the user last corrected a merchant/category — a write-up older than this is out of date. */
  lastCorrectionAt?: string;
}

export interface AiModelOption {
  id: string;
  name: string;
}

// ---------------------------------------------------------------------------
// History from a bank's OFX export (server/import)
// ---------------------------------------------------------------------------

/** What an OFX file holds, before anything is imported. */
export interface OfxPreview {
  statements: {
    index: number;
    /** The account number's last digits ("…1234"): never the whole number. */
    accountHint: string;
    kind: 'bank' | 'card';
    transactionCount: number;
    from?: ISODate;
    to?: ISODate;
    balance?: { amountCents: number; date: ISODate };
    /** The account it most likely is (the one it overlaps most, else named with its last digits); null: none — a new one is suggested. */
    suggestedAccountId: number | null;
    /** What choosing "New account" makes: named from the file (bank, type, last four digits) and typed from it. */
    newAccount: { name: string; kind: AccountKind };
    /** For each account it could go into: how many rows are new, and how many it already has. */
    byAccount: Record<number, { newCount: number; duplicateCount: number }>;
  }[];
}

/** One history import (a file's statement into one account), which can be undone. */
export interface ImportBatch {
  id: number;
  accountId: number;
  accountName: string;
  fileName?: string;
  createdAt: string;
  count: number;
  firstDate: ISODate;
  lastDate: ISODate;
  netCents: number;
}

export interface OfxImportResult {
  /** `created`: the account was made from the file ("New account"). */
  accounts: { accountId: number; accountName: string; imported: number; duplicates: number; created?: boolean }[];
  /** New kinds of transactions are being categorized in the background. */
  categorizing: boolean;
}

// ---------------------------------------------------------------------------
// Receipts (server/receipts): pictures from a synced folder, read by the model
// ---------------------------------------------------------------------------

/** Units a package size (or a price by weight) is given in. */
export type SizeUnit = 'oz' | 'lb' | 'g' | 'kg' | 'fl oz' | 'ml' | 'l' | 'gal' | 'qt' | 'pt' | 'ct' | 'ft' | 'sq ft';

/**
 * What a receipt line says the product is (Shop Local) — read off the
 * receipt, never invented: a field the receipt doesn't support is absent.
 */
export interface ReceiptProduct {
  /** As a shopper would say it ("Pro Plan Chicken & Rice Adult Dog Food"). */
  name: string;
  brand?: string;
  /** Flavour, scent, colour… */
  variant?: string;
  /** The package's size ("30" "lb"); a weight sold by the pound is the item's quantity, not this. */
  sizeValue?: number;
  sizeUnit?: SizeUnit;
  /** How many in the pack (24 cans). */
  packCount?: number;
  /** A UPC/EAN printed on the line, as 14 digits — kept only when its check digit is right. */
  gtin?: string;
  /** The store's own number for it, printed on the line. */
  itemNumber?: string;
  /** Amazon's product id (from an Amazon order history import). */
  asin?: string;
  /** The price for one — or per `unitPriceUnit` ("0.59" per "lb") — when printed. */
  unitPriceCents?: number;
  unitPriceUnit?: SizeUnit;
  /** 0–1: how sure the reading of what it is. */
  confidence: number;
}

export interface ReceiptItem {
  description: string;
  quantity?: number;
  /** Positive for what was bought; a discount or return is negative. */
  amountCents: number;
  category: string;
  /** What the product is, when the receipt says enough (not for fees, deposits, discounts). */
  product?: ReceiptProduct;
  /** A discount or coupon line for the item just above it. */
  appliesToPrevious?: boolean;
  /** The product this line is linked to (shown with the receipt; the link is kept apart from what was read). */
  productId?: number;
}

/**
 * A product the household buys: the receipt lines that are the same thing,
 * found again by its barcode, the store's item number, or brand + name +
 * size. The user can rename it and merge or split; a later reading never
 * changes what the user set.
 */
export interface Product {
  id: number;
  name: string;
  brand?: string;
  variant?: string;
  sizeValue?: number;
  sizeUnit?: SizeUnit;
  packCount?: number;
  gtin?: string;
  category?: string;
  /** The user named, merged or split it. */
  editedByUser: boolean;
  /** Receipt lines linked to it (receipts still on the list). */
  purchaseCount: number;
  lastBought?: ISODate;
}

/** One item of an Amazon order, as read from Amazon's order history file in the page. */
export interface AmazonItem {
  name: string;
  asin?: string;
  quantity: number;
  /** Price for one, before tax. */
  unitPriceCents: number;
  shippingCents: number;
  discountCents: number;
}

/**
 * What Amazon charged at once: an order's items that shipped together — or,
 * from a JSON export of Your Orders (which has no shipments), the whole order.
 */
export interface AmazonShipment {
  orderId: string;
  orderDate: ISODate;
  shipDate?: ISODate;
  /** The whole order, not one of its shipments: the file didn't say how it shipped. */
  wholeOrder?: true;
  items: AmazonItem[];
  /** A discount on the order that the file doesn't tie to one item. */
  discountCents?: number;
  /** What was charged for it, when the file says. */
  totalCents?: number;
}

export interface AmazonImportPreview {
  shipments: number;
  items: number;
  /** Shipments not imported before. */
  newShipments: number;
  from?: ISODate;
  to?: ISODate;
}

export interface AmazonImportResult {
  added: number;
  alreadyThere: number;
  items: number;
  /** New shipments matched to their card charge. */
  matched: number;
}

/** An import of receipts (Amazon's order history), undone as one. */
export interface ReceiptImport {
  id: number;
  fileName?: string;
  createdAt: string;
  receipts: number;
  from?: ISODate;
  to?: ISODate;
}

/** How much more a local store may charge and still be recommended. */
export type PriceTolerance = 'cheaper' | '5' | '10' | '20' | 'any';

/** Where to look for local stores: what the person typed, and the place OpenStreetMap found for it (a point to 2 decimals, about 1 km). */
export interface ShopLocalArea {
  query: string;
  /** The place as OpenStreetMap names it ("Maple Groves, Kansas, United States"). */
  label: string;
  city?: string;
  state?: string;
  lat: number;
  lon: number;
}

/** Settings › Shop Local. Off until turned on: nothing is looked up without it. */
export interface ShopLocalSettings {
  enabled: boolean;
  area?: ShopLocalArea;
  radiusMiles: number;
  priceTolerance: PriceTolerance;
  /** Show equivalent alternatives too (apart from exact matches). */
  includeEquivalents: boolean;
  /** Show national chains too (marked as such). */
  includeChains: boolean;
  /** Look products up in the background; else only when asked. */
  autoResearch: boolean;
  /** Mention a cheaper local price in the daily email when something bought regularly is coming up. */
  emailDeals: boolean;
  /** At most this many product lookups a month (each is a paid web search). */
  monthlyLookups: number;
}

/** How close a store's listing is to the product (judged from the store's page). */
export type MatchTier = 'exact' | 'strong' | 'equivalent' | 'possible';
/** What the store's page says about stock. */
export type ListingAvailability = 'in-stock' | 'listed' | 'possibly' | 'out-of-stock' | 'unknown';
/** Who owns a store — only on evidence. */
export type StoreOwnership = 'independent' | 'local-chain' | 'regional' | 'national' | 'unknown';

export interface LocalStore {
  id: number;
  name: string;
  /** As the crow flies from the shopping area. */
  miles?: number;
  ownership: StoreOwnership;
  /** What the ownership rests on, said plainly. */
  ownershipDetail?: string;
  ownershipSource?: 'user' | 'map' | 'page';
  website?: string;
  address?: string;
  phone?: string;
  lat: number;
  lon: number;
}

/** A store's page that lists (something like) a product, as checked. */
export interface LocalListing {
  id: number;
  storeName: string;
  store?: LocalStore;
  url: string;
  title: string;
  /** Null until the page was checked. */
  tier: MatchTier | null;
  availability: ListingAvailability | null;
  /** The price the page shows; absent when it shows none. */
  priceCents?: number;
  /** What the search reported (not trusted as a price). */
  priceText?: string;
  checkedAt?: string;
  /** Checked more than two weeks ago: shown as such, left out of savings. */
  stale: boolean;
  pageStatus?: 'ok' | 'blocked' | 'unreachable' | 'refused' | 'not-a-page';
  /** The user said it isn't the same product: it no longer counts. */
  flagged: boolean;
}

/** Where a purchase was made, as far as the evidence goes. */
export type RetailerKind = 'amazon' | 'walmart' | 'target' | 'national' | 'regional' | 'local' | 'unknown';

/** One product's local opportunity (Shop Local › Local Shopping Opportunities). */
export interface ProductOpportunity {
  productId: number;
  name: string;
  /** The category most of its money went to. */
  category: string;
  /** Bought in the period: how often, and what it cost (after discounts). */
  purchases: number;
  spentCents: number;
  /** Where it was bought (most of the money). */
  retailer: RetailerKind;
  retailerName?: string;
  /** The best local listing that qualifies (an exact or strong match, at a store not known to be a chain unless chains are included). */
  best?: { listingId: number; storeId?: number; storeName: string; tier: MatchTier; otherSize: boolean; miles?: number; ownership: StoreOwnership; priceCents?: number; stale: boolean; url: string };
  /** Distinct stores with a qualifying listing. */
  localStores: number;
  /** Only an equivalent (another size, flavour or brand) is sold locally. */
  equivalentOnly: boolean;
  /**
   * What the period's purchases would have cost at the local price, for the
   * same amount — package for package, or per pound/ounce/count when the
   * store sells another size (negative difference = cheaper locally).
   */
  comparison?: {
    basis: 'package' | 'unit';
    localPriceCents: number;
    /** The store's package, when it's another size ("18 lb"). */
    localPackage?: string;
    localCostCents: number;
    paidCents: number;
    differenceCents: number;
    withinTolerance: boolean;
  };
  /** A year of it, when its history supports one: at least 3 purchases over 60+ days. */
  yearly?: { purchasesPerYear: number; spendCents: number; differenceCents?: number };
  /** Bought too few times (or over too short a time) to say what a year looks like. */
  limitedHistory: boolean;
  /** The user's say: kept handy, not interested, or on the shopping list. */
  saved?: boolean;
  dismissed?: boolean;
  onList?: boolean;
}

/** One part of the Local Shopping Opportunity Score, with what it measures. */
export interface ScorePart {
  id: 'coverage' | 'confidence' | 'choice' | 'price' | 'distance' | 'repeat';
  label: string;
  points: number;
  max: number;
  explanation: string;
}

/** The Local Shopping Opportunities figures for a period — every one computed in code (src/services/shopLocal.ts). */
export interface ShopLocalSummary {
  from: ISODate;
  to: ISODate;
  /** Product spending on itemized receipts and Amazon orders, in the categories a local store could sell. */
  analyzedCents: number;
  /** Bank charges in those categories without an itemized receipt: not analyzed at the product level. */
  unitemizedCents: number;
  /** Purchases whose product has a qualifying local listing — each counted once. */
  potentialLocalCents: number;
  /** Of that, at stores confirmed locally owned. */
  confirmedLocalCents: number;
  /** Purchases with only an equivalent sold locally (not in the potential). */
  equivalentOnlyCents: number;
  /** potentialLocalCents ÷ analyzedCents × 100 (whole percent). */
  coveragePercent: number;
  productsMatched: number;
  businesses: number;
  /** Over the period's actual purchases, at the local prices checked (fresh, same package). */
  savings: { savingsCents: number; extraCostCents: number; netCents: number; comparedProducts: number };
  score: { total: number; parts: ScorePart[] };
  /** Purchases at stores with local evidence — what already goes to local businesses. */
  actualLocalCents: number;
  actualLocalPercent: number;
  /** Mutually exclusive: every analyzed cent is in exactly one. */
  split: { actualLocalCents: number; withAlternativeCents: number; withoutAlternativeCents: number };
  /** By where it was bought; sums to analyzedCents. */
  breakdown: { kind: RetailerKind; cents: number; withAlternativeCents: number }[];
  products: ProductOpportunity[];
}

/**
 * Something bought regularly, due again soon, with a cheaper local price
 * (Plan › Shop Local › Coming up, and one line in the daily email).
 */
export interface LocalDeal {
  /** Stable: said once per product and due date. */
  key: string;
  productId: number;
  name: string;
  /** When it's usually bought next (last purchase + the usual gap). */
  dueDate: ISODate;
  storeId?: number;
  storeName: string;
  priceCents: number;
  lastPaidCents: number;
  /** The store's page says it's in stock (never assumed). */
  inStock: boolean;
  /** A recurring entry that stands for it, when there is one. */
  recurringName?: string;
}

/** A product on the local shopping list. */
export interface ShoppingListItem {
  id: number;
  productId: number;
  name: string;
  /** What one package cost the last time it was bought. */
  lastPaidCents?: number;
}

/** A store that carries a product (a qualifying listing), for planning the list. */
export interface ShoppingStoreOption {
  productId: number;
  storeId: number;
  storeName: string;
  miles?: number;
  lat: number;
  lon: number;
  website?: string;
  /** A fresh price its page showed. */
  priceCents?: number;
  /** The same product in another size. */
  otherSize: boolean;
}

/** One store on the trip, with what to get there. */
export interface ShoppingStop {
  storeId: number;
  storeName: string;
  miles?: number;
  lat: number;
  lon: number;
  website?: string;
  items: (ShoppingListItem & { priceCents?: number; otherSize: boolean })[];
  /** The prices the pages showed, added up. */
  subtotalCents: number;
  /** What the items with a price here cost the last time they were bought. */
  beforeCents: number;
  /** Items with no price on this store's page. */
  unpriced: number;
}

/** The local shopping list as Plan › Shop Local shows it. */
export interface ShoppingListView {
  stops: ShoppingStop[];
  /** On the list, but no local store found for it. */
  unplaced: ShoppingListItem[];
  /** "Did you buy it there?" — a later charge at the store an item was planned at. */
  suggestions: { itemId: number; productName: string; storeId: number; storeName: string; transaction: { id: number; date: ISODate; amountCents: number; description: string } }[];
  /** Bought in the last year: by the user's word, or a charge they confirmed. */
  bought: { id: number; productName: string; storeName?: string; boughtAt: string; by: 'user' | 'confirmed' }[];
  /** Opportunities acted on in the last year: items bought, and the confirmed charges' total. */
  actedOn: { count: number; cents: number };
}

/** What Shop Local is doing (Settings › Shop Local). */
export interface ShopLocalStatus {
  settings: ShopLocalSettings;
  /** An Anthropic API key is saved (web search needs it; Bedrock has none). */
  searchReady: boolean;
  stores: { near: number; fetchedAt?: string; error?: string };
  research: { queued: number; done: number; failed: number; running: boolean; lastError?: string };
  /**
   * What lookups can choose from: products on receipts and Amazon orders, and
   * read receipts that list none (read before products were kept: Read again).
   */
  products: { known: number; receiptsWithout: number };
  /** This calendar month's lookups and what they used. */
  month: { lookups: number; limit: number; searches: number; inputTokens: number; outputTokens: number };
  /** Only in Look up now's answer: what that run did. */
  run?: ShopLocalRun;
}

/** What one Shop Local run did: products looked up, lookups that failed (counted toward the month, tried again tomorrow), what's still queued, and whether the month's cap is reached. */
export interface ShopLocalRun {
  lookedUp: number;
  failed: number;
  waiting: number;
  capReached: boolean;
}

/** Settings a person can change on a product (Receipts › an item › Edit). */
export interface ProductChanges {
  name: string;
  brand?: string | null;
  variant?: string | null;
  sizeValue?: number | null;
  sizeUnit?: SizeUnit | null;
  packCount?: number | null;
}

export interface Receipt {
  id: number;
  /** The file's name in the folder ("Amazon order …" for an imported one). */
  sourceFile: string;
  /** A picture that was read, or an order imported from Amazon's history (no picture). */
  source: 'picture' | 'amazon';
  status: 'reading' | 'read' | 'not-a-receipt' | 'error';
  error?: string;
  merchant?: string;
  date?: ISODate;
  totalCents?: number;
  subtotalCents?: number;
  taxCents?: number;
  tipCents?: number;
  items: ReceiptItem[];
  /** How sure the model was of what it read (0–1). */
  confidence?: number;
  /** The bank transaction it belongs to: found by amount and date ('auto'), or picked by the user. */
  transaction?: { id: number; accountId: number; date: ISODate; description: string; amountCents: number; matchSource: 'auto' | 'user' };
  modelName?: string;
  createdAt: string;
}

export interface ReceiptsStatus {
  /** The folder watched, as a person would say it ("iCloud Drive › Receipts"). */
  folder: string;
  readable: boolean;
  /** Why the folder can't be read, and what fixes it. */
  problem?: string;
  lastScanAt?: string;
  /** Files seen but not read yet: still downloading from iCloud, or beyond one check's limit. */
  waiting: number;
  /** An AI service is connected, so receipts can be read. */
  aiConfigured: boolean;
  /** This computer can read receipts from a folder (a Mac); everywhere, they can be added on the page. */
  folderAvailable: boolean;
  /** The folder's path (Settings › Receipts can change it). */
  folderPath?: string;
}

export interface ReceiptsOverview {
  status: ReceiptsStatus;
  receipts: Receipt[];
  /** Products bought on receipts still on the list, most often bought first. */
  products: Product[];
}

// ---------------------------------------------------------------------------
// Finance chat
// ---------------------------------------------------------------------------

/** How Cal talks: a light joke now and then, friendly (the default), or matter-of-fact. */
export type CalStyle = 'playful' | 'warm' | 'plain';
/** How much Cal moves: as the computer asks (reduced motion = still), always, still pictures only, or nothing moving at all. */
export type CalMotion = 'system' | 'full' | 'still' | 'off';

export interface CalSettings {
  name: string;
  style: CalStyle;
  motion: CalMotion;
  /** Cal around the app — the calendar's greeting, celebrations, waiting and error poses, the menu-bar picture (default on). Off: the chat only. */
  around?: boolean;
  /** Sign the Monday email with Cal's line for the day (default off). */
  signOff?: boolean;
}

/** What a reply's news felt like — the model's hidden tag, overruled by the app when a lookup found bad news. */
export type CalMood = 'pleased' | 'neutral' | 'calm' | 'concerned';
/** Cal's picture: the still photo, and a short clip per state. */
export type CalMediaSlot = 'photo' | CalClipSlot;
export type CalClipSlot = 'idle' | 'thinking' | 'nod' | 'pleased' | 'concerned';

/** One stored picture or clip (never its bytes: those are served from /api/cal/media/:slot). */
export interface CalMediaItem {
  slot: CalMediaSlot;
  mime: string;
  bytes: number;
  /** Changes with the content: part of its address, so a replaced clip is never shown from the cache. */
  version: string;
  updatedAt: string;
}

/** Where a reply is: thinking, running lookups, or reading what they found. */
export type ChatStep = 'thinking' | 'lookup' | 'reading';

export interface ChatConversationSummary {
  id: number;
  title: string;
  /** ISO timestamp of the last message. */
  updatedAt: string;
  /** 'running' while a reply is being worked on. */
  status: 'idle' | 'running' | 'error';
}

/** One message as the chat shows it. */
export interface ChatMessageView {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  /** What the assistant looked up to answer, in plain words. */
  lookups?: string[];
  /** The model that wrote an assistant message, by name. */
  modelName?: string;
  /** How the answer's news felt (assistant messages; neutral when the model gave none). */
  mood?: CalMood;
  createdAt: string;
}

export interface ChatConversation extends ChatConversationSummary {
  messages: ChatMessageView[];
  /** What the assistant is doing right now ("Searching transactions…") — the caption read out as it changes. */
  progress?: string;
  /** The same, for the picture: the step, and the lookups (by tool name) it ran or is reading. */
  step?: ChatStep;
  lookupNames?: string[];
  /** Why the last reply failed (safe to show). */
  error?: string;
}

export interface ChatConfig {
  /** The app's own instructions, always first: look things up, never guess. */
  builtInPrompt: string;
  /** Longest system prompt accepted. */
  maxInstructionsLength: number;
}

/** The models the Settings picker offers: the connected service's (Claude, or OpenAI's chat models). */
export interface AiModelList {
  /** Newest first; always includes the model in effect. */
  models: AiModelOption[];
  /** The model in effect: the one picked in Settings, else .env's. */
  current: string;
  /** The service's model from .env (or its built-in default) — what "Default" means. */
  defaultModel: string;
  /** Why the list is short (no token, Bedrock unreachable); the model in effect still works. */
  problem?: string;
}

/** The result of correcting what the AI learned about one kind of transaction. */
export interface AiCorrectionResult {
  /** Every transaction with the same description shape now reports under the new merchant/category. */
  matchingTransactions: number;
  /** Of those, how many had the old AI category written onto them (via Apply categories) and were updated. */
  updatedTransactions: number;
}

export interface AiCategoryTotal {
  category: string;
  /** Positive cents spent (outflows) in the period. */
  spentCents: number;
  /** Positive cents received (inflows) in the period. */
  incomeCents: number;
  count: number;
}

export interface AiMonthTotal {
  /** "YYYY-MM" */
  month: string;
  incomeCents: number;
  spendingCents: number;
}

export interface AiMerchantTotal {
  merchant: string;
  category: string;
  spentCents: number;
  count: number;
}

export interface AiRecurringCharge {
  merchant: string;
  category: string;
  typicalCents: number;
  /** Median days between charges. */
  cadenceDays: number;
  count: number;
  lastDate: ISODate;
}

/** Numbers computed deterministically in code — the model interprets them, it never does the math. */
export interface AiAggregates {
  periodStart: ISODate;
  periodEnd: ISODate;
  transactionCount: number;
  incomeCents: number;
  spendingCents: number;
  netCents: number;
  /** Moves between the user's own accounts, excluded from income/spending. */
  internalTransferCents: number;
  feesCents: number;
  uncategorizedCount: number;
  byCategory: AiCategoryTotal[];
  byMonth: AiMonthTotal[];
  topMerchants: AiMerchantTotal[];
  recurring: AiRecurringCharge[];
  largest: { date: ISODate; merchant: string; category: string; amountCents: number }[];
}

export interface AiInsight {
  title: string;
  detail: string;
  kind: 'positive' | 'warning' | 'info';
}

export interface AiNarrative {
  summary: string;
  insights: AiInsight[];
  subscriptions: { merchant: string; monthlyCents: number; note?: string }[];
  anomalies: { title: string; detail: string }[];
  suggestions: { title: string; detail: string; estimatedMonthlySavingsCents?: number }[];
}

export interface AiReportPayload {
  aggregates: AiAggregates;
  narrative: AiNarrative;
  /** Description shapes classified during THIS run (the rest came from the cache). */
  newlyCategorized: number;
}

/**
 * One repeating money movement found in the history — a paycheck or a bill —
 * shaped so the recurrence engine can project it and the user can save it.
 */
export interface DetectedRecurring {
  /** Stable across runs — the payee and direction it was grouped by. */
  key: string;
  description: string;
  accountId: number;
  /** Signed cents: income positive, expense negative. */
  amountCents: number;
  category?: string;
  cadenceLabel: string;
  occurrences: number;
  firstDate: ISODate;
  /** The last payment that fits the rhythm and the typical amount. */
  lastDate: ISODate;
  /** The last payment to this payee in this direction, whatever its amount (a price rise still counts as paid). */
  lastSeen: ISODate;
  /** 0..1 — how steady the timing and the amount are. */
  confidence: number;
  /** A move between the user's own accounts: affects the balance, but is not income or spending. */
  internal: boolean;
  /** Ready to project (synthetic negative id) or to save as a real rule. */
  rule: RecurringRule;
}

/** A subscription's price moving: the first charge at the new price. */
export interface PriceChange {
  /** Stable: the payee series, the date and the new price — said once. */
  key: string;
  date: ISODate;
  /** Positive cents. */
  fromCents: number;
  toCents: number;
}

/**
 * A charge that comes back at a steady price on a steady rhythm — followed
 * through its price changes, so "Netflix" stays one subscription when it
 * gets dearer.
 */
export interface Subscription {
  key: string;
  /** The payee series it was grouped by (payee, direction, account). */
  seriesKey: string;
  name: string;
  accountId: number;
  category?: string;
  /** A known service it was recognized as (Netflix, Spotify, …), and what kind of thing that is. */
  service?: { id: string; name: string; kind: string; kindLabel: string };
  cadenceDays: number;
  /** "monthly", "every 2 weeks", "yearly", … */
  cadenceLabel: string;
  /** What it costs now, positive cents per charge. */
  amountCents: number;
  /** The same, per month. */
  monthlyCents: number;
  firstDate: ISODate;
  lastDate: ISODate;
  chargeCount: number;
  /** Charged recently enough to still be running — and not cancelled by the user, unless charged again since. */
  active: boolean;
  /** The day the user said it was cancelled (Subscriptions › We cancelled it). */
  cancelledOn?: ISODate;
  /** Charged after that day (allowing for late posting): it is still billing. */
  chargedAfterCancel?: true;
  /** Oldest first. */
  changes: PriceChange[];
}

/** Paying for one service more than once, or for several that do the same job. */
export interface SubscriptionOverlap {
  /** Stable while the same subscriptions overlap — said once. */
  key: string;
  kind: 'same-service' | 'similar';
  /** "Spotify" or "video streaming services". */
  label: string;
  subscriptions: Subscription[];
  monthlyCents: number;
}

/** An expected payment — a bill or a paycheck — that has not happened yet, and should have. */
export interface OverdueItem {
  /** Stable per missed occurrence, so an alert about it is sent once. */
  key: string;
  description: string;
  accountId: number;
  /** Signed: a bill is negative, income positive. */
  expectedCents: number;
  expectedDate: ISODate;
  daysLate: number;
  kind: 'bill' | 'income';
}

/** The averaged, undated part of a month: what has no fixed day but still happens. */
export interface IrregularEstimate {
  incomeCentsPerMonth: number;
  spendCentsPerMonth: number;
  /** Net of non-recurring moves between the user's own accounts (signed). */
  internalNetCentsPerMonth: number;
  /** Where the everyday spending goes, biggest first. */
  spendByCategory: { category: string; centsPerMonth: number }[];
  /** The lowest and highest everyday spending seen in a 30-day stretch of the lookback. */
  spendRange: { lowCents: number; highCents: number };
}

/** One month of the forward look: what is expected in, out, and left. */
export interface ForecastMonth {
  /** "YYYY-MM" */
  month: string;
  /** Last day covered (the horizon may cut the final month short). */
  monthEnd: ISODate;
  /**
   * The current month only: what already happened in it (its first day through
   * today). Every other figure on the row is still to come (tomorrow on), so a
   * whole-month total is `actual` plus the rest.
   */
  actual?: { through: ISODate; incomeCents: number; expenseCents: number; transfersNetCents: number; netCents: number };
  /** Expected inflows, excluding moves between the user's own accounts. */
  incomeCents: number;
  /** The part of `incomeCents` that comes from repeating pay. */
  recurringIncomeCents: number;
  /** The part that is irregular income (an average). */
  irregularIncomeCents: number;
  /** Expected outflows, excluding own-account moves and card payments. */
  expenseCents: number;
  /** The part of `expenseCents` that comes from repeating bills. */
  recurringExpenseCents: number;
  /** The part that is everyday, non-repeating spending (an average). */
  variableSpendCents: number;
  /**
   * Money moved between the user's own accounts — card and loan payments,
   * transfers — signed (out negative). Not income or spending, but it moves
   * the balance: income − expenses + this = `netCents`.
   */
  transfersNetCents: number;
  /** How much the balance changes over the part of the month forecast: exactly the end balance minus the one before. */
  netCents: number;
  /** Projected balance on the last day of the month. */
  endBalanceCents: number;
  /** The lowest the balance is expected to get this month, and when. */
  lowBalanceCents: number;
  lowDate: ISODate;
}

export interface ForecastResult {
  months: ForecastMonth[];
  /** Today's projected balance — where the forecast starts from. */
  startBalanceCents: number;
  /** The lowest point across the whole horizon: the overdraft risk. */
  low: { date: ISODate; balanceCents: number };
  horizonEnd: ISODate;
  /** Projected end-of-day balance for every day from today to the horizon. */
  days: { date: ISODate; balanceCents: number }[];
  /** The scheduled items projected (after reconciling against early payments), in date order. */
  occurrences: Occurrence[];
}

/** One month of net worth (services/netWorth.ts): what the accounts held and owed at its end (this month: today). */
export interface NetWorthPoint {
  /** "YYYY-MM" */
  month: string;
  /** What the accounts that hold money had (an overdrawn one counts as less than nothing). */
  ownedCents: number;
  /** What the cards and loans owed (a card holding a credit owes nothing). */
  owedCents: number;
  /** `ownedCents` − `owedCents`. */
  netCents: number;
  /** Each account's balance, signed; null before its history starts. */
  balanceCents: Record<number, number | null>;
  /** Every account has a figure this month. */
  complete: boolean;
}

/** A year at a glance (services/yearInReview.ts): the Reports totals for it, beside the year before where the history allows. */
export interface YearInReview {
  year: number;
  periodStart: ISODate;
  /** Dec 31, or today for the year under way. */
  periodEnd: ISODate;
  partial: boolean;
  hasData: boolean;
  incomeCents: number;
  spendingCents: number;
  /** Income − spending (negative: more went out than came in). */
  keptCents: number;
  /** `keptCents` as a percentage of income; absent with no income. */
  keptShare?: number;
  feesCents: number;
  /** The same stretch a year earlier; absent when the history doesn't reach back to its start. */
  before?: { incomeCents: number; spendingCents: number; keptCents: number };
  /** The biggest spending categories; `beforeCents` only with `before`. */
  categories: { category: string; spentCents: number; beforeCents?: number }[];
  /** Spending in every category not listed: listed + rest = `spendingCents`. */
  restCents: number;
  months: { month: string; incomeCents: number; spendingCents: number; keptCents: number }[];
  /** Among whole months (two or more): the one that kept the most, and the one that spent the most. */
  bestMonth?: { month: string; keptCents: number };
  dearestMonth?: { month: string; spendingCents: number };
  stores: { merchant: string; spentCents: number; count: number }[];
  purchases: { date: ISODate; merchant: string; cents: number }[];
  /** Net worth and debt at the end of the December before and at the year's end (or today); absent unless both count every account. */
  worth?: { fromMonth: string; toMonth: string; netStartCents: number; netEndCents: number; owedStartCents: number; owedEndCents: number };
}

/** A pretend item on the Forecast page (services/whatIf.ts): compared with the plan, never saved. */
export interface WhatIfItem {
  id: string;
  label: string;
  /** Once, on `date`; or every month on that day of the month, from `date` on. */
  kind: 'once' | 'monthly';
  /** Signed cents: money out negative, money in positive. */
  amountCents: number;
  date: ISODate;
}

/**
 * One past month of the forecast's backtest (services/forecastAccuracy.ts):
 * what the forecast would have said on `asOf` (the day before the month began)
 * beside what happened. Not judgeable when an account in view was connected
 * after `asOf`, or there was no history yet.
 */
export type ForecastAccuracyMonth =
  | {
      /** "YYYY-MM" */
      month: string;
      asOf: ISODate;
      judgeable: true;
      expectedEndCents: number;
      actualEndCents: number;
      /** Actual − expected: positive when the month ended better than forecast. */
      offByCents: number;
      expectedLowCents: number;
      actualLowCents: number;
    }
  | { month: string; asOf: ISODate; judgeable: false; reason: 'connected-later' | 'no-history' };

export interface ForecastAccuracy {
  /** Oldest first. */
  months: ForecastAccuracyMonth[];
  /** The average size of the month-end miss over the judgeable months; null when none could be judged. */
  averageOffCents: number | null;
}

/** The plan as it stands beside the plan with the what-ifs. */
export interface WhatIfComparison {
  months: { month: string; endBalanceCents: number; withCents: number; differenceCents: number }[];
  /** The lowest point across the horizon: as planned, and with the what-ifs. */
  low: { date: ISODate; balanceCents: number };
  lowWith: { date: ISODate; balanceCents: number };
  /** Where the horizon ends up: the what-ifs' whole effect by then. */
  endDifferenceCents: number;
}

/** What can be spent before the next paycheck without dropping below the threshold. */
export interface SafeToSpend {
  /** False when there is no account that holds money in view (e.g. only cards). */
  applicable: boolean;
  /** Never negative: 0 means nothing spare. */
  amountCents: number;
  /** The day it is good until — the next paycheck, or the end of the window when none is due. */
  untilDate: ISODate;
  /** The tightest point before then, and how far below the threshold it goes when short. */
  lowDate: ISODate;
  lowBalanceCents: number;
  thresholdCents: number;
  nextIncome?: { date: ISODate; description: string; amountCents: number };
  /** Held back for savings goals (their shares through this month): already taken out of `amountCents`. Absent when none. */
  reservedCents?: number;
}

export type PayoffStrategy = 'avalanche' | 'snowball';

/** One debt as the payoff planner sees it, in amounts owed (positive). */
export interface PayoffDebt {
  accountId: number;
  name: string;
  owedCents: number;
  aprBps: number;
  /** 'set' by the user, 'estimated' from interest charged, or 'unknown' (treated as 0% until entered). */
  aprSource: 'set' | 'estimated' | 'unknown';
  minimumCents: number;
  minimumSource: 'set' | 'estimated';
  /** Average paid into it per month recently — "the pace you're on". */
  recentMonthlyPaymentCents: number;
}

export interface PayoffResult {
  strategy: PayoffStrategy;
  monthlyBudgetCents: number;
  minimumsCents: number;
  /** False when the budget does not cover every minimum. */
  feasible: boolean;
  shortfallCents: number;
  months: number;
  totalInterestCents: number;
  /** Interest over the first twelve months — the honest figure when the plan never finishes. */
  firstYearInterestCents: number;
  /** False when interest outruns the budget and the plan never finishes. */
  finishes: boolean;
  /** "YYYY-MM" of the last payment. */
  debtFreeMonth?: string;
  /** In the order extra money goes to them. */
  perDebt: { accountId: number; name: string; order: number; interestCents: number; paidOffMonth?: string }[];
  /** What each debt owes after each month's payments ("YYYY-MM", from next month on), for charts. Empty when the budget is short. */
  schedule: { month: string; owedCents: Record<number, number> }[];
}

/** One month of the debt burn-down: what each debt owed at its end (null before its history begins), actual or planned. */
export interface BurnDownPoint {
  /** "YYYY-MM". The current month's actual point is today. */
  month: string;
  kind: 'actual' | 'plan';
  owedCents: Record<number, number | null>;
  totalCents: number;
  /** Every debt shown has a figure (actual months before a debt's history began are not). */
  complete: boolean;
}

/** A credit line at zero that is nonetheless being drawn and repaid within the lookback. */
export interface CreditFloat {
  accountId: number;
  name: string;
  borrowedCents: number;
  draws: number;
}

/** A lender being paid from checking that has no connected account. */
export interface UnconnectedLender {
  merchant: string;
  totalCents: number;
  count: number;
  lastDate: ISODate;
}

/** A selectable report period: a calendar month or a trailing window. */
export interface ReportPeriod {
  id: string;
  group: 'month' | 'trailing';
  label: string;
  periodStart: ISODate;
  periodEnd: ISODate;
}

export interface AiReport {
  id: number;
  /** The accounts it was written about (ids ascending); absent for all accounts. */
  accountIds?: number[];
  status: 'running' | 'ok' | 'error';
  progress?: string;
  startedAt: string;
  finishedAt?: string;
  periodStart: ISODate;
  periodEnd: ISODate;
  model: string;
  payload?: AiReportPayload;
  usage?: AiUsage;
  error?: string;
}
