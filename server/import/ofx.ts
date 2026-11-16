import type { ISODate } from '../../src/types';
import { parseAmountToCents } from '../../src/services/amountParse';
import { isValidISODate } from '../../src/services/dateUtils';

/**
 * OFX statements (and QFX/QBO, the same format under other names) → plain
 * transactions. Both dialects: OFX 1.x is SGML, where a value's tag is
 * never closed (`<TRNAMT>-12.34`), and 2.x is XML (`<TRNAMT>-12.34</TRNAMT>`).
 * Only what's needed is read; amounts are parsed exactly, and dates are the
 * bank's calendar date (the first eight digits), never converted through a
 * time zone.
 */

export interface OfxTransaction {
  /** The bank's own id for it: re-importing the same file is recognised by this. */
  fitId?: string;
  date: ISODate;
  amountCents: number;
  description: string;
}

export interface OfxStatement {
  /** The account number as the file gives it (kept on the server; only its last digits are shown). */
  accountId: string;
  kind: 'bank' | 'card';
  transactions: OfxTransaction[];
  /** The closing balance and the day it was taken, when the file says. */
  balance?: { amountCents: number; date: ISODate };
  /** The bank's name, when the file says (its sign-on `<FI><ORG>`). */
  bank?: string;
  /** A bank account's type as the file gives it (CHECKING, SAVINGS, MONEYMRKT, CREDITLINE). */
  accountType?: string;
}

/** A value inside an aggregate: `<TAG>value` up to the next tag, closed or not. */
function value(block: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i').exec(block);
  const text = match?.[1]?.trim();
  return text ? decodeEntities(text) : undefined;
}

const decodeEntities = (text: string) =>
  text
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ');

/** Every `<TAG>…</TAG>` aggregate (aggregates are closed in both dialects). */
const blocks = (text: string, tag: string) => [...text.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'gi'))].map((match) => match[1]!);

/** "20260914120000.000[-5:EST]" → "2026-09-14". */
function ofxDate(raw: string | undefined): ISODate | null {
  const digits = /^(\d{4})(\d{2})(\d{2})/.exec(raw ?? '');
  if (!digits) return null;
  const iso = `${digits[1]}-${digits[2]}-${digits[3]}`;
  return isValidISODate(iso) ? iso : null;
}

/** NAME and MEMO together, without saying the same thing twice. */
function describe(name: string | undefined, memo: string | undefined, payee: string | undefined): string {
  const parts = [name ?? payee, memo].filter((part): part is string => Boolean(part));
  const [first, second] = parts;
  if (!first) return '(no description)';
  if (!second || first.toUpperCase().includes(second.toUpperCase())) return first;
  if (second.toUpperCase().includes(first.toUpperCase())) return second;
  return `${first} ${second}`;
}

export class OfxError extends Error {}

export function parseOfx(text: string): OfxStatement[] {
  if (!/<OFX>/i.test(text)) throw new OfxError("This isn't an OFX file. Download the OFX (or QFX/QBO) export from your bank.");
  const statements: OfxStatement[] = [];
  const fi = blocks(text, 'FI')[0];
  const bank = fi ? value(fi, 'ORG') : undefined;
  for (const [tag, kind] of [
    ['STMTRS', 'bank'],
    ['CCSTMTRS', 'card'],
  ] as const) {
    for (const statement of blocks(text, tag)) {
      const from = blocks(statement, kind === 'bank' ? 'BANKACCTFROM' : 'CCACCTFROM')[0] ?? statement;
      const transactions = blocks(statement, 'STMTTRN').flatMap((row): OfxTransaction[] => {
        const date = ofxDate(value(row, 'DTPOSTED') ?? value(row, 'DTUSER'));
        const amountCents = parseAmountToCents((value(row, 'TRNAMT') ?? '').replace(/,/g, '.'));
        if (!date || amountCents === null || amountCents === 0) return [];
        const payee = blocks(row, 'PAYEE')[0];
        const fitId = value(row, 'FITID');
        return [{ ...(fitId && { fitId }), date, amountCents, description: describe(value(row, 'NAME'), value(row, 'MEMO'), payee && value(payee, 'NAME')) }];
      });
      const ledger = blocks(statement, 'LEDGERBAL')[0];
      const balanceCents = ledger ? parseAmountToCents((value(ledger, 'BALAMT') ?? '').replace(/,/g, '.')) : null;
      const balanceDate = ledger ? ofxDate(value(ledger, 'DTASOF')) : null;
      const accountType = kind === 'bank' ? value(from, 'ACCTTYPE')?.toUpperCase() : undefined;
      statements.push({
        accountId: value(from, 'ACCTID') ?? 'unknown',
        kind,
        transactions,
        ...(bank && { bank }),
        ...(accountType && { accountType }),
        ...(balanceCents !== null && balanceDate && { balance: { amountCents: balanceCents, date: balanceDate } }),
      });
    }
  }
  if (statements.length === 0) throw new OfxError('The file has no statements in it.');
  return statements;
}
