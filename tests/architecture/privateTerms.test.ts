import { describe, expect, test } from 'vitest';
// @ts-expect-error — a plain .mjs script, untyped on purpose (it runs with no build step).
import { findPrivateTerms, parseTerms } from '../../scripts/privateTerms.mjs';

describe('personal-data guard', () => {
  test('terms, comments and excluded paths are read from the list', () => {
    expect(parseTerms('# who we are\nNorthwind Credit Union\n\n  Smallville \n!private-log.txt\n')).toEqual({
      terms: ['Northwind Credit Union', 'Smallville'],
      excludes: ['private-log.txt'],
    });
  });

  test('whole words and phrases, any case, with the line they are on', () => {
    const text = 'const a = 1;\n// DEBIT CARD CORNER SHOP SMALLVILLE KS\nnorthwind credit union pays\nSmallvilleton is another town';
    expect(findPrivateTerms(text, ['Smallville', 'Northwind Credit Union'])).toEqual([
      { lineNumber: 2, term: 'Smallville' },
      { lineNumber: 3, term: 'Northwind Credit Union' },
    ]);
  });

  test('punctuation in a term is literal, and no list means nothing to find', () => {
    expect(findPrivateTerms("PAID JO'S DINER (1234)", ["Jo's Diner", '(1234)'])).toHaveLength(2);
    expect(findPrivateTerms('anything at all', [])).toEqual([]);
  });
});
