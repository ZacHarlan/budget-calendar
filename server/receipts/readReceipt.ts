import { z } from 'zod';
import type { AiUsage, ISODate, ReceiptItem, ReceiptProduct, SizeUnit } from '../../src/types';
import { parseAmountToCents } from '../../src/services/amountParse';
import { isValidISODate } from '../../src/services/dateUtils';
import { gtin14, SIZE_UNITS } from '../../src/services/products';
import { CATEGORIES } from '../ai/categories';
import type { AiClient } from '../ai/client';
import { systemPrompt, TOOL_NAMES } from '../ai/prompts';

/**
 * One receipt picture → what was bought. The model transcribes; it does not
 * add up (totals are read off the receipt, and amounts are parsed here as
 * exact strings). It is told to leave out anything that identifies a person
 * or an account, and long digit runs are masked here as well, in case.
 *
 * Each product line also says what the product is (Shop Local): name, brand,
 * variant, size, pack, unit price, and a barcode or the store's item number
 * only when printed on that line. Every field is checked here: a barcode is
 * kept only when its check digit is right (so a misread or made-up one is
 * dropped), an item number only when short (never a phone, card or member
 * number), sizes only in known units.
 */

export interface ReadReceipt {
  isReceipt: boolean;
  merchant?: string;
  date?: ISODate;
  totalCents?: number;
  subtotalCents?: number;
  taxCents?: number;
  tipCents?: number;
  items: ReceiptItem[];
  confidence: number;
}

const amount = z.string().max(20).nullable();
const unit = z.string().max(10).nullable();
const product = z.object({
  name: z.string().max(160),
  brand: z.string().max(80).nullable(),
  variant: z.string().max(80).nullable(),
  size_value: z.number().nullable(),
  size_unit: unit,
  pack_count: z.number().nullable(),
  code: z.string().max(40).nullable(),
  item_number: z.string().max(40).nullable(),
  unit_price: amount,
  unit_price_unit: unit,
  confidence: z.number().min(0).max(1),
});
const answer = z.object({
  is_receipt: z.boolean(),
  merchant: z.string().max(120).nullable(),
  date: z.string().max(10).nullable(),
  total: amount,
  subtotal: amount,
  tax: amount,
  tip: amount,
  items: z
    .array(
      z.object({
        description: z.string().min(1).max(160),
        quantity: z.number().positive().max(10_000).nullable(),
        amount: z.string().max(20),
        category: z.string().max(60),
        applies_to_previous: z.boolean().nullish(),
        product: product.nullish(),
      }),
    )
    .max(300),
  confidence: z.number().min(0).max(1),
});

const hide = (text: string) => text.replace(/\d/g, '#');

/**
 * Masks what identifies a card, an account or a person, whatever the model
 * copied (its rules forbid it too, but a user's prompt might argue): a card
 * shown by its last digits ("****1234"), phone numbers, numbers grouped like a
 * card's ("4111 1111 1111 1111", 8+ digits), a number after "member",
 * "account", "card"…, and any run of 6+ digits. Names and addresses can't be
 * told apart in code; the rules are what keep those out.
 */
const maskNumbers = (text: string) =>
  text
    .replace(/[*xX•]{2,}[\s-]?\d{2,}/g, hide)
    .replace(/\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}\b/g, hide)
    .replace(/\d+(?:[\s-]\d+){2,}/g, (run) => (run.replace(/\D/g, '').length >= 8 ? hide(run) : run))
    .replace(/\b(member(?:ship)?|account|acct|card|loyalty|rewards|ending(?:\s+in)?)(\W{0,4})(\d{4,})/gi, (_, word: string, gap: string, digits: string) => `${word}${gap}${hide(digits)}`)
    .replace(/\d{6,}/g, hide)
    .trim();

const UNITS = new Set<string>(SIZE_UNITS);
const sizeUnit = (value: string | null): SizeUnit | undefined => (value !== null && UNITS.has(value.trim().toLowerCase()) ? (value.trim().toLowerCase() as SizeUnit) : undefined);
const text = (value: string | null) => (value === null ? undefined : maskNumbers(value) || undefined);

/** What a product line says the product is, keeping only what passes the checks. */
function productOf(raw: z.infer<typeof product>): ReceiptProduct | undefined {
  const name = maskNumbers(raw.name);
  if (!name) return undefined;
  const brand = text(raw.brand);
  const variant = text(raw.variant);
  const unitOfSize = sizeUnit(raw.size_unit);
  const sizeValue = raw.size_value !== null && raw.size_value > 0 && raw.size_value <= 100_000 && unitOfSize ? raw.size_value : undefined;
  const packCount = raw.pack_count !== null && Number.isInteger(raw.pack_count) && raw.pack_count > 1 && raw.pack_count <= 1_000 ? raw.pack_count : undefined;
  const gtin = raw.code === null ? null : gtin14(raw.code);
  // A store's item number is short; anything longer could be a phone, card or member number.
  const itemNumber = raw.item_number?.trim();
  const keptItemNumber = itemNumber && /^[A-Za-z0-9-]{3,12}$/.test(itemNumber) && (itemNumber.match(/\d/g)?.length ?? 0) <= 9 ? itemNumber : undefined;
  const unitPriceCents = raw.unit_price === null ? null : parseAmountToCents(raw.unit_price);
  const unitPriceUnit = sizeUnit(raw.unit_price_unit);
  return {
    name,
    ...(brand && { brand }),
    ...(variant && { variant }),
    ...(sizeValue !== undefined && { sizeValue, sizeUnit: unitOfSize }),
    ...(packCount !== undefined && { packCount }),
    ...(gtin && { gtin }),
    ...(keptItemNumber && { itemNumber: keptItemNumber }),
    ...(unitPriceCents !== null && unitPriceCents > 0 && { unitPriceCents, ...(unitPriceUnit && { unitPriceUnit }) }),
    confidence: raw.confidence,
  };
}

/** `instructions`: the user's version (Settings › AI › Prompts); the built-in ones otherwise. The privacy rules are always added. */
export async function readReceipt(ai: AiClient, jpeg: Buffer, today: ISODate, instructions?: string): Promise<{ receipt: ReadReceipt; usage: AiUsage }> {
  const categories = [...CATEGORIES].filter((category) => category !== 'Transfers' && category !== 'Credit Card Payments');
  const { data, usage } = await ai.callTool({
    system: systemPrompt('receipt', instructions),
    user: `Today is ${today}. Read this receipt and call ${TOOL_NAMES.receipt}. Categories to choose from: ${categories.join(', ')}.`,
    images: [{ mediaType: 'image/jpeg', data: jpeg.toString('base64') }],
    tool: {
      name: TOOL_NAMES.receipt,
      description: 'What the receipt says.',
      input_schema: {
        type: 'object',
        properties: {
          is_receipt: { type: 'boolean' },
          merchant: { type: ['string', 'null'], description: "The store's name." },
          date: { type: ['string', 'null'], description: 'Purchase date, YYYY-MM-DD.' },
          total: { type: ['string', 'null'] },
          subtotal: { type: ['string', 'null'] },
          tax: { type: ['string', 'null'] },
          tip: { type: ['string', 'null'] },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                description: { type: 'string' },
                quantity: { type: ['number', 'null'] },
                amount: { type: 'string', description: 'The line total as printed; negative for a discount or return.' },
                category: { type: 'string', enum: categories },
                applies_to_previous: { type: ['boolean', 'null'], description: 'True for a discount or coupon line that belongs to the item just above it.' },
                product: {
                  type: ['object', 'null'],
                  description: 'What the item is, for product lines; null for discounts, deposits, bag fees, services and tax.',
                  properties: {
                    name: { type: 'string', description: 'The product as a shopper would say it, without its size.' },
                    brand: { type: ['string', 'null'] },
                    variant: { type: ['string', 'null'], description: 'Flavour, scent, colour…' },
                    size_value: { type: ['number', 'null'], description: "The package's size as printed (30 for 30LB) — not the weight of produce sold by the pound." },
                    size_unit: { type: ['string', 'null'], enum: [...SIZE_UNITS, null] },
                    pack_count: { type: ['integer', 'null'], description: 'How many in the pack, when printed (24PK → 24).' },
                    code: { type: ['string', 'null'], description: "The product's UPC/EAN digits, only when printed on this item's own line." },
                    item_number: { type: ['string', 'null'], description: "The store's item number, only when printed on this item's own line." },
                    unit_price: { type: ['string', 'null'], description: "The price for one, as printed (2 @ 3.99 → 3.99; 2.31 lb @ 0.59/lb → 0.59)." },
                    unit_price_unit: { type: ['string', 'null'], enum: [...SIZE_UNITS, null], description: 'What that price is per, when by weight or volume (lb).' },
                    confidence: { type: 'number', description: '0 to 1: how sure you are what the product is.' },
                  },
                  required: ['name', 'brand', 'variant', 'size_value', 'size_unit', 'pack_count', 'code', 'item_number', 'unit_price', 'unit_price_unit', 'confidence'],
                },
              },
              required: ['description', 'quantity', 'amount', 'category', 'applies_to_previous', 'product'],
            },
          },
          confidence: { type: 'number', description: '0 to 1: how sure you are of what you read.' },
        },
        required: ['is_receipt', 'merchant', 'date', 'total', 'subtotal', 'tax', 'tip', 'items', 'confidence'],
      },
    },
    schema: answer,
    // Each line also says what the product is: a long receipt needs the room.
    maxTokens: 16_000,
    effort: 'low',
  });

  const cents = (value: string | null) => (value === null ? undefined : (parseAmountToCents(value) ?? undefined));
  const known = new Set<string>(categories);
  const items = data.items.flatMap((item): ReceiptItem[] => {
    const amountCents = parseAmountToCents(item.amount);
    if (amountCents === null) return [];
    const appliesToPrevious = item.applies_to_previous === true && amountCents < 0;
    // Only what was bought is a product: not a discount, a return or a coupon.
    const what = item.product && amountCents > 0 && !appliesToPrevious ? productOf(item.product) : undefined;
    return [
      {
        description: maskNumbers(item.description),
        ...(item.quantity !== null && { quantity: item.quantity }),
        amountCents,
        category: known.has(item.category) ? item.category : 'Other',
        ...(what && { product: what }),
        ...(appliesToPrevious && { appliesToPrevious }),
      },
    ];
  });
  const total = cents(data.total);
  return {
    receipt: {
      isReceipt: data.is_receipt,
      ...(data.merchant && { merchant: maskNumbers(data.merchant) }),
      // A date in the future is a misread (receipts are of things already bought).
      ...(data.date && isValidISODate(data.date) && data.date <= today && { date: data.date }),
      ...(total !== undefined && { totalCents: Math.abs(total) }),
      ...(cents(data.subtotal) !== undefined && { subtotalCents: cents(data.subtotal) }),
      ...(cents(data.tax) !== undefined && { taxCents: cents(data.tax) }),
      ...(cents(data.tip) !== undefined && { tipCents: cents(data.tip) }),
      items,
      confidence: data.confidence,
    },
    usage,
  };
}
