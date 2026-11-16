import { describe, expect, test } from 'vitest';
import { AmazonFileError, parseAmazonOrders } from '../amazonOrders';
import { sizeFromName } from '../products';

// The newer layout ("Order History.csv"): renamed columns, and fields a person must never see copied anywhere.
const NEW_HEADER =
  'Website,Order ID,Order Date,Purchase Order Number,Currency,Unit Price,Unit Price Tax,Shipping Charge,Total Discounts,Total Amount,Shipment Item Subtotal,Shipment Item Subtotal Tax,ASIN,Product Condition,Original Quantity,Payment Method Type,Order Status,Shipment Status,Ship Date,Shipping Option,Shipping Address,Billing Address,Carrier Name & Tracking Number,Product Name,Gift Message,Gift Sender Name,Gift Recipient Contact,Item Serial Number';
const row = (fields: Record<string, string>) => {
  const values: Record<string, string> = {
    Website: 'Amazon.com',
    'Order ID': '111-2222222-3333333',
    'Order Date': '2026-09-02T18:22:31Z',
    Currency: 'USD',
    'Unit Price': '69.99',
    'Unit Price Tax': '4.90',
    'Shipping Charge': '0',
    'Total Discounts': '0',
    'Total Amount': '74.89',
    ASIN: 'B000TEST01',
    'Original Quantity': '1',
    'Payment Method Type': 'Visa - 4242',
    'Order Status': 'Closed',
    'Ship Date': '2026-09-03T08:00:00Z',
    'Shipping Address': '"Pat Example 12 Elm St, Maple Groves, KS 66000"',
    'Billing Address': '"Pat Example\n12 Elm St"',
    'Product Name': '"Purina Pro Plan Adult Dog Food, Chicken & Rice, 30 lb. Bag"',
    'Gift Message': 'Not Available',
    ...fields,
  };
  return NEW_HEADER.split(',')
    .map((column) => values[column] ?? '')
    .join(',');
};

describe('Amazon order history', () => {
  test('the newer layout: items by shipment, exact cents, and nothing personal read', () => {
    const csv = [
      `﻿${NEW_HEADER}`,
      row({}),
      // A second item in the same shipment, its name holding quotes and commas.
      row({ ASIN: 'B000TEST02', 'Unit Price': '"$1,204.50"', 'Total Amount': '"1,288.82"', 'Original Quantity': '1', 'Product Name': '"Contoso 65"" TV, Black"' }),
      // Shipped later: a separate charge, so a separate shipment.
      row({ ASIN: 'B000TEST03', 'Unit Price': '3.99', 'Original Quantity': '3', 'Total Amount': '12.81', 'Ship Date': '2026-09-06T08:00:00Z', 'Product Name': '"Paper Towels, 6 Count"' }),
      row({ 'Order ID': '111-9999999-0000000', 'Order Status': 'Cancelled' }),
      row({ 'Order ID': '111-8888888-0000000', Currency: 'CAD' }),
      row({ 'Order ID': '111-7777777-0000000', 'Unit Price': 'Not Available' }),
    ].join('\r\n');
    const { shipments, skipped } = parseAmazonOrders(csv);
    expect(skipped).toEqual({ cancelled: 1, otherCurrency: 1, unreadable: 1 });
    expect(shipments).toEqual([
      {
        orderId: '111-2222222-3333333',
        orderDate: '2026-09-02',
        shipDate: '2026-09-03',
        items: [
          { name: 'Purina Pro Plan Adult Dog Food, Chicken & Rice, 30 lb. Bag', asin: 'B000TEST01', quantity: 1, unitPriceCents: 6_999, shippingCents: 0, discountCents: 0 },
          { name: 'Contoso 65" TV, Black', asin: 'B000TEST02', quantity: 1, unitPriceCents: 120_450, shippingCents: 0, discountCents: 0 },
        ],
        totalCents: 7_489 + 128_882,
      },
      {
        orderId: '111-2222222-3333333',
        orderDate: '2026-09-02',
        shipDate: '2026-09-06',
        items: [{ name: 'Paper Towels, 6 Count', asin: 'B000TEST03', quantity: 3, unitPriceCents: 399, shippingCents: 0, discountCents: 0 }],
        totalCents: 1_281,
      },
    ]);
    // Addresses, the card and gift messages are never read.
    const kept = JSON.stringify(shipments);
    for (const secret of ['Elm St', 'Pat Example', '4242', 'Visa']) expect(kept).not.toContain(secret);
  });

  test('the older layout (Retail.OrderHistory.1.csv): Quantity and Total Owed, US dates', () => {
    const csv = 'Order ID,Order Date,Product Name,Unit Price,Quantity,Total Owed,Total Discounts,Shipping Charge\n123-4567890-1234567,10/05/2026,Coffee Beans 2 lb,15.00,2,29.10,1.50,0.60\n';
    expect(parseAmazonOrders(csv).shipments).toEqual([
      { orderId: '123-4567890-1234567', orderDate: '2026-10-05', items: [{ name: 'Coffee Beans 2 lb', quantity: 2, unitPriceCents: 1_500, shippingCents: 60, discountCents: 150 }], totalCents: 2_910 },
    ]);
  });

  test('a total the file doesn’t give is left out, never worked out', () => {
    const csv = 'Order ID,Order Date,Product Name,Unit Price,Quantity,Total Owed\nA-1,2026-10-05,Thing,5.00,1,Not Available\n';
    expect(parseAmazonOrders(csv).shipments[0]!.totalCents).toBeUndefined();
  });

  test('anything else is refused plainly', () => {
    expect(() => parseAmazonOrders('Date,Description,Amount\n2026-10-05,Coffee,-4.00\n')).toThrow(AmazonFileError);
    expect(() => parseAmazonOrders('')).toThrow(/empty/);
  });
});

describe('a size from a product’s name', () => {
  test('one clear size, and a pack count', () => {
    expect(sizeFromName('Purina Pro Plan Adult Dog Food, Chicken & Rice, 30 lb. Bag')).toEqual({ sizeValue: 30, sizeUnit: 'lb' });
    expect(sizeFromName('Sparkling Water, 16.9 Fl Oz (Pack of 24)')).toEqual({ sizeValue: 16.9, sizeUnit: 'fl oz', packCount: 24 });
    expect(sizeFromName('Paper Towels, 6 Count')).toEqual({ sizeValue: 6, sizeUnit: 'ct' });
    expect(sizeFromName('AA Batteries 20-Pack')).toEqual({ packCount: 20 });
    expect(sizeFromName('Olive Oil 1 Liter')).toEqual({ sizeValue: 1, sizeUnit: 'l' });
  });

  test('several sizes, or none: no guess', () => {
    expect(sizeFromName('Peanut Butter 16 oz each, 32 oz total')).toEqual({});
    expect(sizeFromName('Contoso 65" TV, Black')).toEqual({});
  });
});

// A JSON export of Your Orders (one entry per order), with the fields a person must never see copied anywhere. Invented throughout.
const DOG_FOOD_JSON = { title: 'Purina Pro Plan Adult Dog Food, Chicken & Rice, 30 lb. Bag', asin: 'B000TEST01', quantity: 1, price: 69.99, discount: 0, itemUrl: 'https://www.amazon.com/dp/B000TEST01' };
const order = (fields: Record<string, unknown> = {}) => ({
  orderId: '112-1111111-1111111',
  orderDate: '2026-09-02',
  totalAmount: 74.89,
  currency: 'USD',
  items: [DOG_FOOD_JSON],
  orderStatus: 'Delivered September 3',
  detailsUrl: 'https://www.amazon.com/your-orders/order-details?orderID=112-1111111-1111111',
  promotions: [],
  totalSavings: 0,
  recipientName: 'Pat Example',
  recipientStreet: '12 ELM ST',
  recipientCityPostal: 'MAPLE GROVES, KS 66000-1234',
  recipientCountry: 'United States',
  ...fields,
});

describe('Amazon orders as JSON', () => {
  test('one receipt per order, exact cents, a discount on a one-item order on its item and an order-wide one kept apart — and nothing personal read', () => {
    const json = JSON.stringify([
      order(),
      order({
        orderId: '112-2222222-2222222',
        orderDate: '2026-09-10',
        totalAmount: 57.23,
        items: [
          { title: 'Glitter Gel Pens, 100 Colors', asin: 'b000test02', quantity: 4, price: 19.95, discount: 0 },
          { title: 'Paper Towels,  6   Count', asin: 'B000TEST03', quantity: 4, price: '8.97', discount: 0 },
        ],
        promotions: [{ description: 'Additional discount', amount: 58.45 }],
        totalSavings: 58.45,
      }),
      order({ orderId: '112-3333333-3333333', orderDate: '2026-09-12', totalAmount: 45.8, items: [{ title: 'Electrolyte Tablets, 8 Pack', asin: 'B000TEST04', quantity: 1, price: 53.5 }], promotions: [{ description: 'Additional discount', amount: 7.7 }] }),
      order({ orderId: '112-4444444-4444444', orderStatus: 'Cancelled' }),
      order({ orderId: '112-5555555-5555555', currency: 'EUR', totalAmount: 0 }),
      // One item can't be read: the rest is kept, but the order's total no longer covers what's kept.
      order({ orderId: '112-6666666-6666666', items: [{ title: 'Trail Running Socks, 3 Pairs', quantity: 1, price: 44 }, { title: '', quantity: 1, price: 5 }] }),
    ]);
    const result = parseAmazonOrders(json);
    expect(result.skipped).toEqual({ cancelled: 1, otherCurrency: 1, unreadable: 1 });
    expect(result.shipments).toEqual([
      {
        orderId: '112-1111111-1111111',
        orderDate: '2026-09-02',
        wholeOrder: true,
        items: [{ name: DOG_FOOD_JSON.title, asin: 'B000TEST01', quantity: 1, unitPriceCents: 6_999, shippingCents: 0, discountCents: 0 }],
        totalCents: 7_489,
      },
      {
        orderId: '112-2222222-2222222',
        orderDate: '2026-09-10',
        wholeOrder: true,
        items: [
          { name: 'Glitter Gel Pens, 100 Colors', asin: 'B000TEST02', quantity: 4, unitPriceCents: 1_995, shippingCents: 0, discountCents: 0 },
          { name: 'Paper Towels, 6 Count', asin: 'B000TEST03', quantity: 4, unitPriceCents: 897, shippingCents: 0, discountCents: 0 },
        ],
        // Which item it was for, the file doesn't say.
        discountCents: 5_845,
        totalCents: 5_723,
      },
      {
        orderId: '112-3333333-3333333',
        orderDate: '2026-09-12',
        wholeOrder: true,
        items: [{ name: 'Electrolyte Tablets, 8 Pack', asin: 'B000TEST04', quantity: 1, unitPriceCents: 5_350, shippingCents: 0, discountCents: 770 }],
        totalCents: 4_580,
      },
      {
        orderId: '112-6666666-6666666',
        orderDate: '2026-09-02',
        wholeOrder: true,
        items: [{ name: 'Trail Running Socks, 3 Pairs', quantity: 1, unitPriceCents: 4_400, shippingCents: 0, discountCents: 0 }],
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/Pat Example|ELM ST|MAPLE GROVES|66000|United States|your-orders|amazon\.com\/dp/i);
  });

  test('a list under "orders" works too; JSON that isn’t Amazon orders is refused plainly', () => {
    expect(parseAmazonOrders(JSON.stringify({ orders: [order()] })).shipments).toHaveLength(1);
    expect(parseAmazonOrders('  [] ').shipments).toEqual([]);
    for (const text of ['{"foo":1}', '[{"name":"x"}]', '[{"orderId": "112-1', '"orders"']) {
      expect(() => parseAmazonOrders(text)).toThrow(AmazonFileError);
    }
    expect(() => parseAmazonOrders('{"foo":1}')).toThrow(/isn't a list of Amazon orders/);
  });
});
