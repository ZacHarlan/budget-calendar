import { describe, expect, test } from 'vitest';
import type { ReceiptItem, ReceiptProduct } from '../../types';
import { gtin14, netLineAmounts, productKeys } from '../products';

const product = (fields: Partial<ReceiptProduct> & { name: string }): ReceiptProduct => ({ confidence: 0.9, ...fields });

describe('barcodes', () => {
  test('a UPC-A, EAN-13, EAN-8 or GTIN-14 with the right check digit, as 14 digits', () => {
    expect(gtin14('036000291452')).toBe('00036000291452');
    expect(gtin14('0 36000 29145 2')).toBe('00036000291452');
    expect(gtin14('4006381333931')).toBe('04006381333931');
    expect(gtin14('96385074')).toBe('00000096385074');
    expect(gtin14('10036000291459')).toBe('10036000291459');
  });

  test('anything else is not kept: a wrong check digit, a card-length number, letters', () => {
    expect(gtin14('036000291453')).toBeNull();
    expect(gtin14('4111111111111111')).toBeNull();
    expect(gtin14('12345')).toBeNull();
    expect(gtin14('03600029145X')).toBeNull();
  });
});

describe('finding a product again', () => {
  const bag = product({ name: 'Pro Plan Chicken & Rice Adult Dog Food', brand: 'Purina', sizeValue: 30, sizeUnit: 'lb' });

  test('strongest first: the barcode, the store’s item number, then brand + name + size', () => {
    expect(productKeys({ ...bag, gtin: '00036000291452', itemNumber: '12345' }, 'Fabrikam Market #42')).toEqual([
      'gtin:00036000291452',
      'item:fabrikam:12345',
      'name:purina|adult-chicken-dog-food-plan-pro-rice|weight13600|',
    ]);
    // An item number means nothing without the store it belongs to.
    expect(productKeys({ ...bag, itemNumber: '12345' })).toHaveLength(1);
  });

  test('the same product read a little differently is still one product', () => {
    const [key] = productKeys(bag);
    expect(productKeys(product({ name: 'Purina Pro Plan Adult Dog Food — Chicken and Rice, 30 LB', brand: 'PURINA', sizeValue: 30, sizeUnit: 'lb' }))).toEqual([key]);
    expect(productKeys(product({ name: 'Pro Plan Adult Dog Food', variant: 'Chicken & Rice', brand: 'Purina', sizeValue: 13.6, sizeUnit: 'kg' }))).toEqual([key]);
    // 16 oz is 1 lb.
    expect(productKeys(product({ name: 'Pinto Beans', sizeValue: 16, sizeUnit: 'oz' }))).toEqual(productKeys(product({ name: 'Pinto Beans', sizeValue: 1, sizeUnit: 'lb' })));
  });

  test('a different size, flavour, pack or brand is a different product', () => {
    const [key] = productKeys(bag);
    expect(productKeys({ ...bag, sizeValue: 18 })).not.toEqual([key]);
    expect(productKeys({ ...bag, sizeValue: undefined, sizeUnit: undefined })).not.toEqual([key]);
    expect(productKeys(product({ name: 'Pro Plan Salmon & Rice Adult Dog Food', brand: 'Purina', sizeValue: 30, sizeUnit: 'lb' }))).not.toEqual([key]);
    expect(productKeys({ ...bag, packCount: 2 })).not.toEqual([key]);
    expect(productKeys({ ...bag, brand: 'Contoso' })).not.toEqual([key]);
  });
});

describe('what a line cost after its discounts', () => {
  const line = (amountCents: number, appliesToPrevious?: boolean): ReceiptItem => ({ description: 'x', amountCents, category: 'Groceries', ...(appliesToPrevious && { appliesToPrevious }) });

  test('a coupon goes to the item above it — two coupons too; a discount with nothing above keeps its amount', () => {
    expect(netLineAmounts([line(6_999), line(-500, true), line(-200, true), line(399)])).toEqual([6_299, 0, 0, 399]);
    expect(netLineAmounts([line(-100, true), line(250)])).toEqual([-100, 250]);
    // A store-wide discount (not for the line above) stays where it is.
    expect(netLineAmounts([line(1_000), line(-300)])).toEqual([1_000, -300]);
  });
});
