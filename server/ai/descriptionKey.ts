/**
 * What leaves this machine for the model, and the cache key for its answer.
 *
 * Bank text is reduced to its SHAPE before it is sent to Bedrock:
 *  - the account holder's name on ACH rows ("… NAME: JANE DOE") is removed;
 *  - every digit is masked ("#"), which drops ids, card/terminal/store and
 *    phone numbers while keeping the structure the model needs.
 * Rows that differ only by such numbers share one key, so ~750 transactions
 * become a few hundred items and each is classified exactly once, ever.
 */
export function descriptionKey(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/\bNAME:\s.*$/, '')
    .replace(/\d/g, '#')
    // A number the bank masked ("XXXXXX1234", "#XXXXX", "XXX-XXX-0100") is still a number of several digits; words with X in them stay words.
    .replace(/(?<![A-Z])X{2,}(?![A-Z])/g, '##')
    .replace(/#{2,}/g, '##')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

/**
 * The same key, computed in SQL for a `description` column — lets queries
 * join transactions to `ai_description_categories` without loading every
 * row. MUST stay identical to `descriptionKey()`; a parity test enforces it.
 */
export const descriptionKeySql = (column: string): string =>
  `left(btrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(upper(${column}), '\\mNAME:\\s.*$', ''), '[0-9]', '#', 'g'), '(?<![A-Z])X{2,}(?![A-Z])', '##', 'g'), '#{2,}', '##', 'g'), '\\s+', ' ', 'g')), 160)`;
