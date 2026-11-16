import { describe, expect, test } from 'vitest';
import type { ShoppingListItem as ListItem, ShoppingStoreOption as StoreOption } from '../../types';
import { chargeAtStore, planShoppingList } from '../shoppingList';

const item = (productId: number, lastPaidCents?: number): ListItem => ({ id: productId * 10, productId, name: `Product ${productId}`, ...(lastPaidCents !== undefined && { lastPaidCents }) });
const at = (storeId: number, productId: number, priceCents?: number, miles = storeId): StoreOption => ({
  productId,
  storeId,
  storeName: `Store ${storeId}`,
  miles,
  lat: 38.5,
  lon: -97.25,
  otherSize: false,
  ...(priceCents !== undefined && { priceCents }),
});

describe('the local shopping list as stops', () => {
  test('four items one store carries: one stop, one subtotal, beside what they cost before', () => {
    const plan = planShoppingList(
      [item(1, 6_999), item(2, 1_299), item(3, 450), item(4)],
      [at(1, 1, 6_799), at(1, 2, 1_199), at(1, 3, 499), at(1, 4), at(2, 1, 6_499)],
    );
    expect(plan.unplaced).toEqual([]);
    expect(plan.stops).toHaveLength(1);
    expect(plan.stops[0]).toMatchObject({ storeId: 1, subtotalCents: 6_799 + 1_199 + 499, beforeCents: 6_999 + 1_299 + 450, unpriced: 1 });
    expect(plan.stops[0]!.items.map((each) => each.productId)).toEqual([1, 2, 3, 4]);
  });

  test('the fewest stores that cover the list — never an extra one just to spread the money', () => {
    const plan = planShoppingList([item(1), item(2), item(3), item(4)], [at(1, 1), at(1, 2), at(1, 3), at(2, 3), at(2, 4), at(3, 4), at(3, 2)]);
    expect(plan.stops.map((stop) => [stop.storeId, stop.items.map((each) => each.productId)])).toEqual([
      [1, [1, 2, 3]],
      [2, [4]],
    ]);
  });

  test('among the chosen stores, each item where it costs least; nothing local: listed apart', () => {
    const plan = planShoppingList([item(1), item(2), item(5)], [at(1, 1, 500), at(1, 2, 900), at(2, 1, 400), at(2, 2, 950)]);
    // Both stores carry both; the cheaper total wins the first pick and takes both — one stop.
    expect(plan.stops.map((stop) => stop.storeId)).toEqual([2]);
    expect(plan.unplaced.map((each) => each.productId)).toEqual([5]);
  });
});

describe('a charge at a store', () => {
  test('the store’s first words, side by side, in the bank text — not a word that happens to be there', () => {
    expect(chargeAtStore('DEBIT CARD FABRIKAM FEED AND PET MAPLE GROVES KS', 'Fabrikam Feed & Pet')).toBe(true);
    expect(chargeAtStore('POS PURCHASE PETCO 1234', 'Petco')).toBe(true);
    expect(chargeAtStore('DEBIT CARD FEED STORE FABRIKAM', 'Fabrikam Feed & Pet')).toBe(false);
    expect(chargeAtStore('THE HARDWARE STORE', 'The Hardware Store')).toBe(true);
    expect(chargeAtStore('ANYTHING', '&')).toBe(false);
  });
});
