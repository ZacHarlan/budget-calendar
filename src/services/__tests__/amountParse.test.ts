import { describe, expect, test } from 'vitest';
import { parseAmountToCents } from '../amountParse';

describe('parseAmountToCents', () => {
  test('parses plain and formatted amounts to exact cents', () => {
    expect(parseAmountToCents('1234.56')).toBe(123456);
    expect(parseAmountToCents('$1,234.56')).toBe(123456);
    expect(parseAmountToCents('2450.00')).toBe(245000);
    expect(parseAmountToCents('0.42')).toBe(42);
    expect(parseAmountToCents('100')).toBe(10000);
  });

  test('handles negatives: minus sign and parentheses', () => {
    expect(parseAmountToCents('-6.75')).toBe(-675);
    expect(parseAmountToCents('(6.75)')).toBe(-675);
    expect(parseAmountToCents('($1,000.00)')).toBe(-100000);
  });

  test('pads single decimal digits and rounds a third', () => {
    expect(parseAmountToCents('10.5')).toBe(1050);
    expect(parseAmountToCents('10.555')).toBe(1056);
    expect(parseAmountToCents('10.554')).toBe(1055);
  });

  test('returns null for blanks and garbage', () => {
    expect(parseAmountToCents('')).toBeNull();
    expect(parseAmountToCents('  ')).toBeNull();
    expect(parseAmountToCents('N/A')).toBeNull();
    expect(parseAmountToCents('12.3.4')).toBeNull();
  });
});
