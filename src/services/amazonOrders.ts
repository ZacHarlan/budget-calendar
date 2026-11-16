import type { AmazonItem, AmazonShipment, ISODate } from '../types';
import { parseAmountToCents } from './amountParse';

/**
 * Amazon's order history (Shop Local): the CSV from Amazon's "Request your
 * data" download — "Order History.csv", or "Retail.OrderHistory.1.csv" in
 * the older layout (a few columns renamed: Quantity → Original Quantity,
 * Total Owed → Total Amount). Read in the page, column by column BY NAME, and
 * only the columns needed: the order, its dates, each item's name, ASIN,
 * price and quantity, and what was charged. The file also holds addresses,
 * the payment card and gift messages; those are never read, so they never
 * leave the page.
 *
 * Items are grouped into shipments (order id + ship date): Amazon charges the
 * card when each shipment goes out, so a shipment is what lines up with a
 * card charge. Cancelled orders and amounts in another currency are skipped.
 *
 * Also a JSON export of Your Orders (a list of orders — orderId, orderDate,
 * totalAmount, currency, orderStatus, promotions, items with title, asin,
 * quantity, price and discount — as browser tools that read the orders page
 * make it). It has no shipments, so each order is one (`wholeOrder`). Its
 * recipient's name and address are never read. A discount on a one-item
 * order is that item's; on a bigger order the file doesn't say which item it
 * was for, so it stays the order's (`discountCents`) rather than guessed.
 */

interface AmazonOrders {
  shipments: AmazonShipment[];
  skipped: { cancelled: number; otherCurrency: number; unreadable: number };
}

export class AmazonFileError extends Error {}

/** RFC 4180 CSV: quoted fields may hold commas, quotes ("") and line breaks. */
function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i]!;
    if (quoted) {
      if (char === '"' && body[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && body[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  row.push(field);
  if (row.some((cell) => cell !== '')) rows.push(row);
  return rows;
}

const headerKey = (header: string) => header.trim().toLowerCase().replace(/\s+/g, ' ');

/** The columns read, by every name Amazon has used for them. Nothing else in the file is looked at. */
const COLUMNS = {
  orderId: ['order id'],
  orderDate: ['order date'],
  shipDate: ['ship date'],
  name: ['product name'],
  asin: ['asin'],
  unitPrice: ['unit price'],
  quantity: ['quantity', 'original quantity'],
  total: ['total owed', 'total amount'],
  shipping: ['shipping charge'],
  discount: ['total discounts'],
  currency: ['currency'],
  status: ['order status'],
} as const;
const REQUIRED = ['orderId', 'orderDate', 'name', 'unitPrice', 'quantity'] as const;

/** "2026-03-08T18:22:31Z", "2026-03-08" or "03/08/2026" → "2026-03-08" (the date as written; never through a Date). */
function dateOf(raw: string | undefined): ISODate | null {
  const text = raw?.trim() ?? '';
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (us) return `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}`;
  return null;
}

/** An amount, or null when blank or "Not Available". */
const centsOf = (raw: string | undefined) => (raw === undefined ? null : parseAmountToCents(raw.replace(/USD/i, '')));

export function parseAmazonOrders(text: string): AmazonOrders {
  const start = text.replace(/^\uFEFF/, '').trimStart()[0];
  return start === '[' || start === '{' ? parseOrdersJson(text) : parseOrdersCsv(text);
}

function parseOrdersCsv(text: string): AmazonOrders {
  const [header, ...rows] = csvRows(text);
  if (!header) throw new AmazonFileError('That file is empty.');
  const keys = header.map(headerKey);
  const index = Object.fromEntries(
    Object.entries(COLUMNS).map(([column, names]) => [column, keys.findIndex((key) => (names as readonly string[]).includes(key))]),
  ) as Record<keyof typeof COLUMNS, number>;
  if (REQUIRED.some((column) => index[column] < 0)) {
    throw new AmazonFileError("That isn't Amazon's order history: pick Order History.csv (or Retail.OrderHistory.1.csv) from Amazon's download.");
  }
  const cell = (row: string[], column: keyof typeof COLUMNS) => (index[column] < 0 ? undefined : row[index[column]]);

  const skipped = { cancelled: 0, otherCurrency: 0, unreadable: 0 };
  const shipments = new Map<string, AmazonShipment & { totals: (number | null)[] }>();
  for (const row of rows) {
    if (/cancel/i.test(cell(row, 'status') ?? '')) {
      skipped.cancelled += 1;
      continue;
    }
    const currency = cell(row, 'currency')?.trim();
    if (currency && currency.toUpperCase() !== 'USD') {
      skipped.otherCurrency += 1;
      continue;
    }
    const orderId = cell(row, 'orderId')?.trim() ?? '';
    const orderDate = dateOf(cell(row, 'orderDate'));
    const name = cell(row, 'name')?.trim().replace(/\s+/g, ' ') ?? '';
    const unitPriceCents = centsOf(cell(row, 'unitPrice'));
    const quantity = Number(cell(row, 'quantity')?.trim());
    if (!/^[\w-]{3,40}$/.test(orderId) || !orderDate || !name || unitPriceCents === null || unitPriceCents < 0 || !Number.isInteger(quantity) || quantity < 1 || quantity > 1_000) {
      skipped.unreadable += 1;
      continue;
    }
    const shipDate = dateOf(cell(row, 'shipDate')) ?? undefined;
    const asin = cell(row, 'asin')?.trim().toUpperCase();
    const key = `${orderId}|${shipDate ?? ''}`;
    const shipment = shipments.get(key) ?? { orderId, orderDate, ...(shipDate && { shipDate }), items: [], totals: [] };
    shipment.items.push({
      name: name.slice(0, 300),
      ...(asin && /^[A-Z0-9]{10}$/.test(asin) && { asin }),
      quantity,
      unitPriceCents,
      shippingCents: Math.max(0, centsOf(cell(row, 'shipping')) ?? 0),
      discountCents: Math.abs(centsOf(cell(row, 'discount')) ?? 0),
    });
    shipment.totals.push(centsOf(cell(row, 'total')));
    shipments.set(key, shipment);
  }

  return {
    shipments: [...shipments.values()].map(({ totals, ...shipment }) => {
      const known = totals.every((total): total is number => total !== null);
      const totalCents = known ? totals.reduce((sum, total) => sum + total, 0) : undefined;
      return { ...shipment, ...(totalCents !== undefined && totalCents > 0 && { totalCents }) };
    }),
    skipped,
  };
}

const NOT_ORDERS = "That JSON isn't a list of Amazon orders: each needs an orderId, an orderDate and its items.";

/** A JSON amount (a number, or a string like "8.97") → exact cents, through its text — never multiplied as a float. */
function jsonCents(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? parseAmountToCents(String(value)) : null;
  return typeof value === 'string' ? parseAmountToCents(value.replace(/USD/i, '')) : null;
}

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

function parseOrdersJson(text: string): AmazonOrders {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new AmazonFileError(NOT_ORDERS);
  }
  const list = Array.isArray(parsed) ? parsed : record(parsed)?.orders;
  if (!Array.isArray(list)) throw new AmazonFileError(NOT_ORDERS);
  const orders = list.map(record);
  if (list.length > 0 && !orders.some((entry) => entry && 'orderId' in entry && Array.isArray(entry.items))) throw new AmazonFileError(NOT_ORDERS);

  const skipped = { cancelled: 0, otherCurrency: 0, unreadable: 0 };
  const shipments: AmazonShipment[] = [];
  for (const entry of orders) {
    // Only these fields are read: never the recipient's name or address, nor the links.
    const items = Array.isArray(entry?.items) ? entry.items.map(record) : [];
    const count = Math.max(1, items.length);
    if (/cancel/i.test(typeof entry?.orderStatus === 'string' ? entry.orderStatus : '')) {
      skipped.cancelled += count;
      continue;
    }
    const currency = typeof entry?.currency === 'string' ? entry.currency.trim() : '';
    if (currency && currency.toUpperCase() !== 'USD') {
      skipped.otherCurrency += count;
      continue;
    }
    const orderId = typeof entry?.orderId === 'string' ? entry.orderId.trim() : '';
    const orderDate = typeof entry?.orderDate === 'string' ? dateOf(entry.orderDate) : null;
    if (!/^[\w-]{3,40}$/.test(orderId) || !orderDate || items.length === 0) {
      skipped.unreadable += count;
      continue;
    }

    const read: AmazonItem[] = [];
    for (const item of items) {
      const name = typeof item?.title === 'string' ? item.title.trim().replace(/\s+/g, ' ') : '';
      const unitPriceCents = jsonCents(item?.price);
      const quantity = typeof item?.quantity === 'number' ? item.quantity : Number(item?.quantity);
      if (!name || unitPriceCents === null || unitPriceCents < 0 || !Number.isInteger(quantity) || quantity < 1 || quantity > 1_000) {
        skipped.unreadable += 1;
        continue;
      }
      const asin = typeof item?.asin === 'string' ? item.asin.trim().toUpperCase() : '';
      read.push({
        name: name.slice(0, 300),
        ...(/^[A-Z0-9]{10}$/.test(asin) && { asin }),
        quantity,
        unitPriceCents,
        shippingCents: 0,
        discountCents: Math.abs(jsonCents(item?.discount) ?? 0),
      });
    }
    if (read.length === 0) continue;

    const promotions = Array.isArray(entry?.promotions) ? entry.promotions.map(record) : [];
    const orderDiscountCents = promotions.reduce((sum, promotion) => sum + Math.abs(jsonCents(promotion?.amount) ?? 0), 0);
    const totalCents = read.length === items.length ? jsonCents(entry?.totalAmount) : null;
    // A one-item order's discount was that item's; otherwise the file doesn't say which.
    const onlyItem = read.length === 1 && items.length === 1 ? read[0]! : null;
    if (onlyItem) onlyItem.discountCents += orderDiscountCents;
    shipments.push({
      orderId,
      orderDate,
      wholeOrder: true,
      items: read,
      ...(!onlyItem && orderDiscountCents > 0 && { discountCents: orderDiscountCents }),
      ...(totalCents !== null && totalCents > 0 && { totalCents }),
    });
  }
  return { shipments, skipped };
}
