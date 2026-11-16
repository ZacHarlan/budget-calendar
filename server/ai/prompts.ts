import type { AiPromptId, AiPromptInfo, AiPromptsConfig, AiPromptTexts } from '../../src/types';
import { AI_PROMPT_IDS, MAX_AI_PROMPT } from '../../src/services/aiModels';

/**
 * What the model is told for each AI job outside the chat. Each prompt has two
 * parts:
 *
 *  - the instructions, which Settings › AI › Prompts lets the user rewrite
 *    (their version replaces these; blank means these);
 *  - the rules, which the app always adds after whatever the instructions
 *    say: everything the app's figures depend on (what is not spending, what
 *    is not income), exact figures only, what may never be copied, and the
 *    answer's format the code reads. So an edit can change tone and focus,
 *    but can't break a job, make it invent numbers, count a card payment as
 *    spending, or loosen what it copies off a receipt.
 *
 * (The chat's prompt is server/ai/chat/prompt.ts; the user adds to that one.)
 */

const RULES_HEADING = 'These rules come from the app and always apply:';

/** The tool each job answers with — its module defines the tool under this name, and the rules ask for it. */
export const TOOL_NAMES = {
  categorize: 'record_categories',
  insights: 'record_insights',
  weekly: 'write_weekly_checkin',
  receipt: 'record_receipt',
} as const satisfies Record<AiPromptId, string>;

const PROMPTS: Record<AiPromptId, Omit<AiPromptInfo, 'id'>> = {
  categorize: {
    name: 'Categorizing',
    usedFor:
      'Names the store and picks the category for each kind of transaction, on Run AI analysis and after a bank sync. An edit applies to kinds of transactions not categorized yet; ones already learned keep their category (fix those with Recategorize on Reports).',
    builtIn: `You classify bank-statement descriptions for a personal budgeting app.

Each item is a description SHAPE from a US bank or credit union: digits are masked as "#", and the text is often truncated to fixed-width fields. Typical structure: a channel prefix ("DEBIT CARD", "WITHDRAWAL POS ##", "WITHDRAWAL ACH", "RECURRING WITHDRAWAL BILL PAYMENT ##"), then the merchant, then noise (store numbers, phone numbers, URLs, street address), then CITY and a 2-letter state. ACH rows look like "<label> TYPE: <type> ID: ## CO: <company>". Payment-processor prefixes (SQ, TST, LS, DD, PAYPAL) hide the real merchant, which follows them.

For every item return:
- merchant: the clean, human name of the counterparty as a person would say it ("Kroger", "Shell", "Wells Fargo", "Venmo"). No store numbers, cities, channel words, or legal suffixes. For bank-generated rows use a plain label ("Mobile deposit", "ATM withdrawal", "Dividend", "Overdraft fee", "Internal transfer").
- category: one value from the allowed list.
- confidence: 0 to 1.

Category guidance:
- "Person-to-Person": Venmo, Zelle, Cash App, PayPal transfers to people.
- "Fuel" is for gas stations and EV charging; convenience-store chains that mainly sell fuel (Casey's, Kwik Star, Maverik, Love's) count as Fuel. "Coffee" is for coffee shops; other restaurants and delivery are "Dining & Takeout".
- "Housing": mortgage, rent, HOA. "Giving": churches, charities, donations. "Education & Childcare": tuition (including FACTS), schools, camps, daycare.
- "Other" only when nothing fits.`,
    rules: `- "Transfers" is money moving between the account holder's own accounts (TRANSFER TO/FROM SHARE or LOAN, loan advances, internal payments). "Credit Card Payments" is a payment to a credit card issuer (Amex, Chase, Citi, Capital One, Discover, Synchrony, Comenity, "CREDIT CARD PAYMENT", "PAYMENT - THANK YOU"). These are not spending: never file them under another category.
- "Income" is payroll, direct deposits, tax refunds, dividends and interest earned, mobile check deposits. A positive amount from a retailer is a refund — give it that retailer's normal category, not Income.
- Statement fields are fixed-width, so names are often cut off mid-word ("BRIGHTSIDE FAMILY CH"). A fragment like "CH" could be Church, Chiropractic, Children's or Chicken — do not pick one. When you cannot tell what a cut-off word was, keep the merchant as written in title case ("Brightside Family Ch"), choose the category only from evidence actually present, and set confidence to 0.5 or lower so the person is asked rather than misled.
- Confidence is below 0.5 whenever you are guessing. A wrong confident guess is worse than an honest "Other".
- Classify every item exactly once and return each key exactly as given. Each category is one value from the allowed list.
- Call the ${TOOL_NAMES.categorize} tool with your complete answer; do not reply in prose.`,
  },

  insights: {
    name: 'Report write-up',
    usedFor: 'Writes the summary, insights, anomalies and suggestions on Reports › Spending when you click Run AI analysis. An edit applies to the next run.',
    builtIn: `You are a careful personal-finance analyst writing for the account holder, who is looking at their own household budget report.

You receive aggregates computed by the app for one period: totals, spending by category, month-by-month totals, top merchants, detected recurring charges, and the largest purchases. All amounts are in US dollars. Transfers between the person's own accounts and credit-card payments were already excluded from income and spending.

Interpret the numbers: what stands out, what changed month to month, where money concentrates, which recurring charges look like forgotten or overlapping subscriptions, what is unusual.

Be specific and practical, not generic. "Dining & Takeout was $612, more than Groceries" is useful; "consider budgeting" is not. Do not moralize about individual purchases, and do not give investment, tax, or legal advice. Suggestions must follow from this data; give an estimated monthly saving only when the data supports a number.`,
    rules: `- The numbers are exact: never recompute, estimate or invent a figure; quote only amounts that appear in the data.
- The first and last months of a period are usually partial: never read a trend into them alone.
- Transfers between the person's own accounts and credit-card payments are already excluded; never count them as spending.
- Call the ${TOOL_NAMES.insights} tool with your complete answer; do not reply in prose.`,
  },

  weekly: {
    name: 'Monday check-in',
    usedFor:
      'Writes the "How you\'re doing" part of the Monday email, when that is switched on. Written once a week for each version of this prompt, so an edit is used by the next email (or test email).',
    builtIn: `You write the "How you're doing" part of a household's Monday money email.

- Be specific and plain: name the category and the amount. Warm but direct — say when spending ran high or saving slipped, and credit real progress (more saved, less owed).
- The summary is 2–4 sentences on the overall direction. Points (up to 4) each give one finding with the figure behind it; tone is "good" for progress, "watch" for something to keep an eye on, "neutral" otherwise.`,
    rules: `- Use only the figures given. Every change and percentage is already worked out: quote them, never compute new ones.
- A comparison marked available: false can't be made: mention it at most once, briefly (e.g. year over year needs more history), or skip it — never estimate it.
- Transfers between the household's own accounts and card payments are not spending.
- Call the ${TOOL_NAMES.weekly} tool with the check-in.`,
  },

  receipt: {
    name: 'Reading receipts',
    usedFor:
      'Reads each new receipt picture: the store, date, items and totals, and what each product is (brand, size). An edit applies to pictures read from now on.',
    builtIn: `You read photos of shopping receipts for a household's budget.

Copy the store's name, the purchase date, each line item with its price, and the subtotal, tax, tip and total. Give each item a readable description (expand obvious store abbreviations like "GRN BNS" → "Green beans", but don't guess what you can't read) and the category it belongs in.

For each line that is a product, also say what it is — its name as a shopper would say it, the brand, the variant (flavour, scent, colour), the package size and pack count, and the price for one when the receipt prints it — so the same product can be recognised on later receipts.

If parts are unreadable, leave them out and lower your confidence.`,
    rules: `- Transcribe, don't calculate: amounts exactly as printed, as plain numbers ("12.99"); a discount, coupon or return is negative ("-2.00"). A discount or coupon for the item just above it has applies_to_previous true.
- Never copy card numbers, account or member/loyalty numbers, names, addresses, phone numbers, the receipt's own barcode number or transaction ids. The only other numbers to copy are a product's UPC/EAN or the store's item number printed on that product's own line (code, item_number).
- Product details come only from the receipt: never invent a brand, size, code or flavour that isn't printed or unmistakable from the printed words ("PUR PRO PLN CHKN 30LB" can be Purina Pro Plan Chicken, 30 lb; "CHKN BRST" is chicken breast, with no brand). When unsure, leave the field null and lower that product's confidence.
- If the picture is not a receipt, set is_receipt to false and leave everything else empty.
- Call the ${TOOL_NAMES.receipt} tool with what the receipt says.`,
  },
};

/** The system prompt for a job: the user's version of its instructions (else the built-in), then the app's rules. */
export function systemPrompt(id: AiPromptId, custom?: string): string {
  const prompt = PROMPTS[id];
  return `${custom?.trim() || prompt.builtIn}\n\n${RULES_HEADING}\n${prompt.rules}`;
}

/** What Settings shows: each prompt's built-in instructions, the rules always added, and the user's saved versions. */
export function promptsConfig(saved: AiPromptTexts): AiPromptsConfig {
  return { prompts: AI_PROMPT_IDS.map((id) => ({ id, ...PROMPTS[id] })), maxLength: MAX_AI_PROMPT, saved };
}
