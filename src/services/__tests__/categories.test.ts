import { describe, expect, test } from 'vitest';
import { CATEGORIES, categoryOptions } from '../categories';

describe('categoryOptions', () => {
  test('offers the canonical list, in its own order, with nothing in use yet', () => {
    expect(categoryOptions([])).toEqual([...CATEGORIES]);
    expect(categoryOptions(['Groceries', 'Income'])).toEqual([...CATEGORIES]);
  });

  test('keeps categories already in use that are not canonical, after the list and sorted', () => {
    expect(categoryOptions(['Party supplies', 'Groceries', 'Boat fund'])).toEqual([...CATEGORIES, 'Boat fund', 'Party supplies']);
  });

  test('ignores blanks and duplicates, and trims', () => {
    expect(categoryOptions(['  ', '', 'Boat fund', ' Boat fund ', 'Boat fund'])).toEqual([...CATEGORIES, 'Boat fund']);
  });

  test('the canonical list has no duplicates (they would double up in every picker)', () => {
    expect(new Set(CATEGORIES).size).toBe(CATEGORIES.length);
  });
});
