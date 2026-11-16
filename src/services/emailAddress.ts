/**
 * What counts as an address the alerts can be sent to — one rule for the
 * Settings form and the API, so the form never accepts something the server
 * then refuses with a technical error.
 */
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;

export function isEmailAddress(value: string): boolean {
  return value.length <= 254 && ADDRESS.test(value) && !/^\.|\.\.|\.@/.test(value);
}

/** At most this many people get the alerts: a stray paste should not turn them into a mailing list. */
export const MAX_RECIPIENTS = 10;

/**
 * Addresses typed into one box — separated by commas, semicolons, spaces or
 * new lines — in order, each once (case does not make a second address), with
 * anything that is not an address listed separately so the form can name it.
 */
export function parseAddressList(text: string): { addresses: string[]; invalid: string[] } {
  const seen = new Set<string>();
  const addresses: string[] = [];
  const invalid: string[] = [];
  for (const part of text.split(/[\s,;]+/)) {
    if (!part) continue;
    if (!isEmailAddress(part)) invalid.push(part);
    else if (!seen.has(part.toLowerCase())) {
      seen.add(part.toLowerCase());
      addresses.push(part);
    }
  }
  return { addresses, invalid };
}
