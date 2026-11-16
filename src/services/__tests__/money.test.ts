import { describe, expect, test } from 'vitest';
import {
  centsToDollarString,
  formatCents,
  formatCentsAbs,
  moneyFormat,
  parseDollarsToCents,
  parsePercentToBasisPoints,
  parseSignedDollarsToCents,
} from '../money';

describe('formatCents', () => {
  test('formats positive, negative, and zero', () => {
    expect(formatCents(123456)).toBe('$1,234.56');
    expect(formatCents(-123456)).toBe('-$1,234.56');
    expect(formatCents(0)).toBe('$0.00');
  });

  test('formatCentsAbs drops the sign', () => {
    expect(formatCentsAbs(-675)).toBe('$6.75');
  });
});

describe('parseDollarsToCents', () => {
  test('parses plain, formatted, and partial amounts exactly', () => {
    expect(parseDollarsToCents('1234.56')).toBe(123456);
    expect(parseDollarsToCents('$1,234.56')).toBe(123456);
    expect(parseDollarsToCents('25')).toBe(2500);
    expect(parseDollarsToCents('10.5')).toBe(1050);
    expect(parseDollarsToCents('.99')).toBe(99);
  });

  test('rejects invalid input', () => {
    expect(parseDollarsToCents('')).toBeNull();
    expect(parseDollarsToCents('abc')).toBeNull();
    expect(parseDollarsToCents('1.234')).toBeNull(); // more than 2 decimals
    expect(parseDollarsToCents('.')).toBeNull();
  });

  test('never suffers float drift (classic 0.1 + 0.2 shapes)', () => {
    expect(parseDollarsToCents('0.29')).toBe(29);
    expect(parseDollarsToCents('19.99')).toBe(1999);
  });
});

describe('parseSignedDollarsToCents', () => {
  test('accepts a leading minus for overdrawn starting balances', () => {
    expect(parseSignedDollarsToCents('-45.10')).toBe(-4510);
    expect(parseSignedDollarsToCents('-$1,000')).toBe(-100000);
    expect(parseSignedDollarsToCents('1250.00')).toBe(125000);
    expect(parseSignedDollarsToCents(' -0.01 ')).toBe(-1);
  });

  test('rejects garbage like the unsigned parser', () => {
    expect(parseSignedDollarsToCents('--5')).toBeNull();
    expect(parseSignedDollarsToCents('-')).toBeNull();
    expect(parseSignedDollarsToCents('abc')).toBeNull();
  });
});

describe('centsToDollarString', () => {
  test('round-trips with parseDollarsToCents', () => {
    expect(centsToDollarString(123456)).toBe('1234.56');
    expect(centsToDollarString(-500)).toBe('-5.00');
    expect(parseDollarsToCents(centsToDollarString(99))).toBe(99);
  });
});

describe('moneyFormat — how the app shows amounts', () => {
  test('the ordinary formats', () => {
    const money = moneyFormat;
    expect(money.cents(-123456)).toBe('-$1,234.56');
    expect(money.abs(-123456)).toBe('$1,234.56');
    expect(money.signed(500)).toBe('+$5.00');
    expect(money.signed(-500)).toBe('−$5.00');
    expect(money.percent(12.5)).toBe('13%');
  });

  test('compact, for chart axes: whole thousands from $10k, one decimal below, magnitude only', () => {
    expect([0, 95_000, 950_000, 7_087_600, -2_000_000, 120_000_000].map(moneyFormat.compact)).toEqual(['$0', '$950', '$9.5k', '$71k', '$20k', '$1.2M']);
  });
});

describe('parsePercentToBasisPoints', () => {
  test.each([
    ['29.99', 2_999],
    ['5.49%', 549],
    [' 7 % ', 700],
    ['24.999', 2_500],
    ['0', 0],
    ['100', 10_000],
  ])('%s → %i', (input, bps) => expect(parsePercentToBasisPoints(input)).toBe(bps));

  test.each(['', 'abc', '100.01', '-5', '1e2', '5.4.3'])('refuses %j', (input) => expect(parsePercentToBasisPoints(input)).toBeNull());
});
