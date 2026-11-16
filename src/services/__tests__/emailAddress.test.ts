import { describe, expect, test } from 'vitest';
import { isEmailAddress, parseAddressList } from '../emailAddress';

describe('isEmailAddress', () => {
  test('ordinary addresses pass; broken ones do not', () => {
    expect(isEmailAddress('pat@example.com')).toBe(true);
    expect(isEmailAddress('first.last+alerts@mail.example.co')).toBe(true);
    for (const bad of ['', 'pat', 'pat@', '@example.com', 'me@example..com', '.me@example.com', 'me.@example.com', 'a b@example.com']) {
      expect(isEmailAddress(bad)).toBe(false);
    }
  });
});

describe('parseAddressList', () => {
  test('commas, semicolons, spaces and new lines all separate addresses', () => {
    expect(parseAddressList('a@example.com, b@example.com;c@example.com\nd@example.com  e@example.com')).toEqual({
      addresses: ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com', 'e@example.com'],
      invalid: [],
    });
  });

  test('each person once, whatever the case; the first spelling is kept', () => {
    expect(parseAddressList('Pat@Example.com, pat@example.com, partner@example.com').addresses).toEqual(['Pat@Example.com', 'partner@example.com']);
  });

  test('what is not an address is named, so the form can say which', () => {
    expect(parseAddressList('pat@example.com, pat at example, partner@')).toEqual({
      addresses: ['pat@example.com'],
      invalid: ['pat', 'at', 'example', 'partner@'],
    });
  });

  test('an empty box is no one (the connected Gmail then gets the alerts)', () => {
    expect(parseAddressList('  , ;\n')).toEqual({ addresses: [], invalid: [] });
  });
});
