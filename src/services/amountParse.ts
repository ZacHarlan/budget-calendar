/**
 * Amount parsing for bank-supplied numeric strings. String-based conversion
 * to integer cents — floats are never multiplied, so "1234.56" is exactly
 * 123456 cents.
 *
 * Handles: "$1,234.56", "-42.10", "(42.10)" (parentheses = negative),
 * "1234", "1,234.5" (padded to cents). Returns null for blanks/non-numbers.
 */
export function parseAmountToCents(raw: string): number | null {
  let value = raw.trim();
  if (!value) return null;

  let negative = false;
  if (/^\(.*\)$/.test(value)) {
    negative = true;
    value = value.slice(1, -1);
  }
  value = value.replace(/[$,\s]/g, '');
  if (value.startsWith('-')) {
    negative = !negative;
    value = value.slice(1);
  }
  if (value.startsWith('+')) value = value.slice(1);
  if (!/^\d*(\.\d+)?$/.test(value) || value === '' || value === '.') return null;

  const [wholeRaw = '', fracRaw = ''] = value.split('.');
  const whole = wholeRaw === '' ? 0 : Number.parseInt(wholeRaw, 10);
  const fracPadded = fracRaw.padEnd(2, '0');
  let cents = whole * 100 + Number.parseInt(fracPadded.slice(0, 2) || '0', 10);
  // Round on the third decimal digit, if present.
  if (fracPadded.length > 2 && Number.parseInt(fracPadded[2] ?? '0', 10) >= 5) cents += 1;
  return negative ? -cents : cents;
}
