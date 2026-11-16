/**
 * The canonical category list, shared by the whole app: the choices the
 * model must pick from, and the choices offered wherever a person sets a
 * category by hand. One list means a category chosen on the calendar and
 * one chosen by the model are the same thing on the reports page.
 *
 * Order is meaningful — it is how the list is offered — so add new
 * categories next to their neighbours rather than at the end.
 */
export const CATEGORIES = [
  'Income',
  'Groceries',
  'Dining & Takeout',
  'Coffee',
  'Fuel',
  'Auto & Transportation',
  'Shopping',
  'Home & Garden',
  'Housing',
  'Utilities',
  'Phone & Internet',
  'Insurance',
  'Healthcare',
  'Subscriptions & Streaming',
  'Entertainment',
  'Travel',
  'Education & Childcare',
  'Giving',
  'Personal Care',
  'Pets',
  'Fitness',
  'Person-to-Person',
  'Fees & Interest',
  'Taxes',
  'Cash & ATM',
  'Credit Card Payments',
  'Transfers',
  'Other',
] as const;

/**
 * The canonical list plus any category already in use that is not on it
 * (older or hand-typed ones), so nothing a person chose disappears from the
 * picker. Canonical order first, extras alphabetically after.
 */
export function categoryOptions(inUse: readonly string[]): string[] {
  const canonical = new Set<string>(CATEGORIES);
  const extras = [...new Set(inUse.map((category) => category.trim()).filter((category) => category && !canonical.has(category)))].sort((a, b) =>
    a.localeCompare(b),
  );
  return [...CATEGORIES, ...extras];
}

/**
 * Money moving between the user's own accounts: never income or spending.
 * When the card and loan accounts are synced too, counting the payment AND
 * the purchases it paid for would double-count.
 */
export const INTERNAL_CATEGORIES: ReadonlySet<string> = new Set(['Transfers', 'Credit Card Payments']);

export const isInternalCategory = (category: string | undefined): boolean => category !== undefined && INTERNAL_CATEGORIES.has(category);
