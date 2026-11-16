/**
 * Money display formatting. Internally money is ALWAYS integer cents;
 * these helpers are the only place cents become display strings.
 */

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

/** -123456 → "-$1,234.56" */
export function formatCents(cents: number): string {
  return usd.format(cents / 100);
}

/** Formats the magnitude only: -123456 → "$1,234.56". */
export function formatCentsAbs(cents: number): string {
  return usd.format(Math.abs(cents) / 100);
}

/**
 * Parses a user-entered dollar amount ("1,234.56", "$25", "10.5") into
 * non-negative integer cents. Returns null when not a valid amount.
 * String-based — never multiplies floats.
 */
export function parseDollarsToCents(input: string): number | null {
  const cleaned = input.replace(/[$,\s]/g, '');
  if (!/^\d*(\.\d{0,2})?$/.test(cleaned) || cleaned === '' || cleaned === '.') return null;
  const [wholeRaw = '', fracRaw = ''] = cleaned.split('.');
  const whole = wholeRaw === '' ? 0 : Number.parseInt(wholeRaw, 10);
  const frac = Number.parseInt(fracRaw.padEnd(2, '0'), 10) || 0;
  return whole * 100 + frac;
}

/**
 * Like parseDollarsToCents but accepts a leading minus ("-123.45") —
 * used where negative values are meaningful (e.g. account starting
 * balances for overdrawn accounts). Returns signed integer cents.
 */
export function parseSignedDollarsToCents(input: string): number | null {
  const trimmed = input.trim();
  const negative = trimmed.startsWith('-');
  const cents = parseDollarsToCents(negative ? trimmed.slice(1) : trimmed);
  if (cents === null) return null;
  return negative ? -cents : cents;
}

/**
 * A rate as typed ("29.99", "5.49%", "24.999") → basis points (2999, 549,
 * 2500). Up to three decimals, rounded to two; 0–100% only. Null when it is
 * not a rate. String-based — never multiplies floats.
 */
export function parsePercentToBasisPoints(input: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{0,3}))?$/.exec(input.replace(/[%\s]/g, ''));
  if (!match) return null;
  const fraction = (match[2] ?? '').padEnd(3, '0');
  const bps = Number(match[1]) * 100 + Math.round(Number(fraction) / 10);
  return bps <= 10_000 ? bps : null;
}

/** 123456 → "1234.56" (form-field representation, no symbols). */
export function centsToDollarString(cents: number): string {
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${cents < 0 ? '-' : ''}${whole}.${frac}`;
}

function formatCentsCompact(cents: number): string {
  const dollars = Math.abs(cents) / 100;
  const short = (value: number, suffix: string) => `$${Number(value.toFixed(value < 10 ? 1 : 0)).toLocaleString('en-US')}${suffix}`;
  if (dollars >= 1_000_000) return short(dollars / 1_000_000, 'M');
  if (dollars >= 1_000) return short(dollars / 1_000, 'k');
  return `$${Math.round(dollars).toLocaleString('en-US')}`;
}

/** Every way the UI shows an amount — one place, so they all look alike. */
export interface MoneyFormat {
  /** -123456 → "-$1,234.56" */
  cents: (cents: number) => string;
  /** Magnitude only: -123456 → "$1,234.56" */
  abs: (cents: number) => string;
  /** Always signed: "+$12.00" / "−$12.00". */
  signed: (cents: number) => string;
  /** A share or rate, rounded to a whole percent: 12.5 → "13%". */
  percent: (value: number) => string;
  /** Axis-label size, magnitude only: 7087600 → "$71k", 950000 → "$9.5k", 95000 → "$950", 120000000 → "$1.2M". */
  compact: (cents: number) => string;
}

export const moneyFormat: MoneyFormat = {
  cents: formatCents,
  abs: formatCentsAbs,
  signed: (cents) => `${cents < 0 ? '−' : '+'}${formatCentsAbs(cents)}`,
  percent: (value) => `${Math.round(value)}%`,
  compact: formatCentsCompact,
};
