import { describe, expect, test } from 'vitest';
import type { Account } from '../../types';
import { buildDescriptionContext, parseDescription, toTitleCase } from '../descriptionParser';

/**
 * Fixtures mirror real statement shapes (a credit-union core's format) with
 * invented ids/names. Note the bank writes terminal/store numbers with a
 * literal "#": "WITHDRAWAL POS #123456 …".
 */
const HISTORY = [
  'DEBIT CARD HY-VEE MAPLE GROVES 1234 MAPLE GROVES KS',
  'DEBIT CARD CASEYS 12345 ASHTON KS',
  'DEBIT CARD CULVERS OF LAKESIDE LAKESIDE KS',
  'WITHDRAWAL POS #123456 MCDONALD\'S M1234 2955 N PLAINVIEW RD BRISTOL KS',
  'WITHDRAWAL POS #123456 SQ BREW COFFEE BAR SQUARE PURCHASE FULTON KS',
  'WITHDRAWAL POS #123456 CAN CLEAN PROS WWW.BINWASHPROS.COM DALTON KS',
  'DEBIT CARD JIMMY JOHNS - 1234 - ECOM 800-555-1212 KS',
  'RECURRING WITHDRAWAL BILL PAYMENT #123456 NETFLIX.COM NETFLIX.COM CA',
  'WITHDRAWAL POS #123456 KANSAS VOLLEYBALL 1234 NORTH FIRST STREET 8005551212 CA',
];

const account = (id: number, name: string): Account => ({
  id, name, startingBalanceCents: 0, startingBalanceDate: '2026-01-01', createdAt: '2026-01-01T00:00:00.000Z',
});
const ACCOUNTS = [
  account(1, 'My Credit Union – MAIN CHECKING ACCOUNT (0S10)'),
  account(2, 'My Credit Union – QUICK LINE OF CREDIT (0LLL)'),
  account(3, 'My Credit Union – 2021 CAR LOAN (0L04)'),
  account(4, 'Chase Checking'),
];

const ctx = buildDescriptionContext(HISTORY, ACCOUNTS);
const parse = (raw: string) => parseDescription(raw, ctx);
/** title | method | detail | location — the parts the UI shows. */
const shown = (raw: string) => {
  const p = parse(raw);
  return [p.title, p.method, p.detail, p.location].map((part) => part ?? '-').join(' | ');
};

describe('buildDescriptionContext — learns from the user\'s own data', () => {
  test('cities come from rows where a delimiter proves the split', () => {
    expect([...ctx.cities].sort()).toEqual(['ASHTON', 'BRISTOL', 'DALTON', 'FULTON', 'LAKESIDE', 'MAPLE GROVES']);
  });

  test('never learns URLs, channel words, or street fragments as cities', () => {
    for (const bogus of ['NETFLIX.COM', 'ECOM', 'NORTH FIRST STREET', 'N PLAINVIEW RD BRISTOL']) {
      expect(ctx.cities.has(bogus)).toBe(false);
    }
  });

  test('maps credit-union transfer refs to account names via the "(0S10)" suffix', () => {
    expect(Object.fromEntries(ctx.accountRefs)).toEqual({
      'SHARE 10': 'Main Checking Account',
      'LOAN LL': 'Quick Line of Credit',
      'LOAN 04': '2021 Car Loan',
    });
  });
});

describe('card purchases', () => {
  test.each([
    ['DEBIT CARD HY-VEE MAPLE GROVES 1234 MAPLE GROVES KS', 'Hy-Vee | Card | - | Maple Groves, KS'],
    ['DEBIT CARD HY-VEE F&F ELMORE 1234 ELMORE KS', 'Hy-Vee | Card | - | Elmore, KS'],
    ['WITHDRAWAL POS #123456 HY-VEE MAPLE GRO HY VEE D MAPLE GROVES KS', 'Hy-Vee | Card | - | Maple Groves, KS'],
    ['DEBIT CARD CASEYS 12345 STANFORD KS', "Casey's | Card | - | Stanford, KS"],
    // No store number: only a learned city can end the merchant name.
    ['DEBIT CARD POLISH GARDEN MAPLE GROVES KS', 'Polish Garden | Card | - | Maple Groves, KS'],
    ['DEBIT CARD CULVERS OF LAKESIDE LAKESIDE KS', "Culver's | Card | - | Lakeside, KS"],
    // Unknown city, no delimiter: stays in the title rather than guessing.
    ['DEBIT CARD MANDARIN CAFE ESSEX KS', 'Mandarin Cafe Essex | Card | - | KS'],
    // Statement fields are fixed-width: the merchant can end in a truncated echo of the city.
    ['DEBIT CARD TST TALL OAK - MAPLE GR MAPLE GROVES KS', 'Tall Oak | Card | - | Maple Groves, KS'],
    ['DEBIT CARD FRESHBLEND & SMOOTHIE - M ASHTON KS', 'Freshblend & Smoothie | Card | - | Ashton, KS'],
    ['DEBIT CARD MORRIS TIRE & MUFFLER 21 MAPLE GROVES KS', 'Morris Tire & Muffler | Card | - | Maple Groves, KS'],
    // A short number can be part of the name.
    ['DEBIT CARD 7 BREW COFFEE SB123 MAPLE GROVES KS', '7 Brew Coffee | Card | - | Maple Groves, KS'],
    ['DEBIT CARD PHILLIPS 66 - FERRIS ASHTO ASHTON KS', 'Phillips 66 - Ferris | Card | - | Ashton, KS'],
  ])('%s', (raw, expected) => expect(shown(raw)).toBe(expected));

  test.each([
    ['street address', "WITHDRAWAL POS #123456 MCDONALD'S M1234 2955 N PLAINVIEW RD MOLINE IL", "McDonald's | Card | - | Moline, IL"],
    ['interstate address', "WITHDRAWAL POS #123456 MCDONALD'S M1234 I 80 & HWY 52 GREENBOROUGH KS", "McDonald's | Card | - | Greenborough, KS"],
    ['truncated street word', 'WITHDRAWAL POS #123456 GOOGLE GOOGLE ONE 1600 AMPHITHEATRE PARKW MOUNTAIN VIEW CA', 'Google One | Card | - | Mountain View, CA'],
    ['address then phone: no city to show', 'WITHDRAWAL POS #123456 KANSAS VOLLEYBALL 1234 NORTH FIRST STREET 8005551212 CA', 'Kansas Volleyball | Card | - | CA'],
    ['"St" cities survive', 'DEBIT CARD SOME STORE 1234 ST LOUIS MO', 'Some Store | Card | - | St Louis, MO'],
  ])('drops the %s, keeps the city', (_label, raw, expected) => expect(shown(raw)).toBe(expected));

  test.each([
    ['DEBIT CARD SQ MARLOW\'S LEMONADE SQUARE PURCHASE RIVERDALE KS', "Marlow's Lemonade | Card | - | Riverdale, KS"],
    ['DEBIT CARD SQ EDIT: SQUARE PURCHASE MAPLE GROVES KS', 'Square purchase | Card | - | Maple Groves, KS'],
    ['DEBIT CARD TSTWHITE OWL SOCIAL C MAPLE GROVES KS', 'White Owl Social C | Card | - | Maple Groves, KS'],
    ['DEBIT CARD LS BLUEJAY CYCLERY 316-5551212 KS', 'Bluejay Cyclery | Card | - | KS'],
    ['RECURRING DEBIT CARD VAGARO_CYCLE LAB LLC 800-5551212 KS', 'Cycle Lab | Card | - | KS'],
    ['DEBIT CARD DD STORECHICK-FIL-A DOORDASH.COM CA', 'DoorDash | Card | Chick-fil-A | -'],
  ])('sees through payment processors: %s', (raw, expected) => expect(shown(raw)).toBe(expected));

  test.each([
    ['RECURRING WITHDRAWAL BILL PAYMENT #123456 NETFLIX.COM NETFLIX.COM CA', 'Netflix | Bill pay | - | CA'],
    ['RECURRING WITHDRAWAL BILL PAYMENT #123456 HULU.COM SANTA MONICA CA', 'Hulu | Bill pay | - | CA'],
    ['DEBIT CARD MAURICES.COM 800-555-1212 MN', 'Maurices | Card | - | MN'],
    ['DEBIT CARD PRIME VIDEO CHANNELS AMZN.COM/BILL WA', 'Prime Video | Card | - | WA'],
    ['WITHDRAWAL POS #123456 AMAZON.COM*AB1CD2EF3 SEATTLE WA', 'Amazon | Card | - | WA'],
    ['WITHDRAWAL POS #123456 SAMS CLUB.COM BENTONVILLE AR', "Sam's Club | Card | - | Bentonville, AR"],
    ['WITHDRAWAL POS #123456 WALMART.COM 702 SW 8TH ST BENTONVILLE AR', 'Walmart | Card | - | Bentonville, AR'],
    ['RECURRING DEBIT CARD ALIGN HAUS & WELLNESS MYSPINEWELL. KS', 'Align Haus & Wellness | Card | - | KS'],
    ['RECURRING WITHDRAWAL BILL PAYMENT #123456 ZWIFT, INC. 855-555-1212 CA', 'Zwift | Bill pay | - | CA'],
    ['WITHDRAWAL POS #123456 ETSY, INC. ETSY.COMHIGHV WWW.ETSY.COM/ BROOKLYN NY', 'Etsy | Card | - | Brooklyn, NY'],
  ])('online merchants, URLs and corporate suffixes: %s', (raw, expected) => expect(shown(raw)).toBe(expected));

  test('card rows without a channel prefix (credit-card accounts) still parse', () => {
    expect(shown('APPLE.COM/BILL 866-712-7753 CA')).toBe('Apple | - | - | CA');
    expect(shown('PINE VALLEY OUTFITTERS ASHTON KS')).toBe('Pine Valley Outfitters | - | - | Ashton, KS');
  });

  test('flags bank-marked recurring charges and refunds', () => {
    expect(parse('RECURRING DEBIT CARD CHEWY.COM 800-555-1212 FL')).toMatchObject({ title: 'Chewy', recurring: true });
    expect(parse('DEBIT CARD CHEWY.COM 800-555-1212 FL').recurring).toBe(false);
    expect(shown('WITHDRAWAL ADJUSTMENT DEBIT CARD CREDIT VOUCHER AMERICAN EAGLE OUTFITTERS ASHTON KS')).toBe(
      'American Eagle Outfitters | Card | Refund | Ashton, KS',
    );
  });
});

describe('ACH', () => {
  test.each([
    ['DEPOSIT ACH ACME CORP, TYPE: PAYROLL ID: 1234567890 CO: ACME CORP', 'Acme Corp | ACH | Payroll | -'],
    ['WITHDRAWAL ACH VENMO TYPE: PAYMENT ID: 1234567890 CO: VENMO NAME: JANE DOE', 'Venmo | ACH | Payment | -'],
    ['WITHDRAWAL ACH AMEX EPAYMENT TYPE: ACH PMT ID: 1234567890 CO: AMEX EPAYMENT NAME: JANE DOE', 'American Express | ACH | Payment | -'],
    ['WITHDRAWAL ACH WEST BEND TYPE: DEBITPMT ID: 1234567890 CO: WEST BEND', 'West Bend | ACH | Payment | -'],
    ['WITHDRAWAL ACH FITHUB ABC TYPE: CLUB FEES ID: 1234567890 CO: FITHUB ABC', 'Fithub Abc | ACH | Club Fees | -'],
    ['WITHDRAWAL ACH RELIASTARLIFE123 TYPE: POLICY PMT ID: 1234567890 CO: RELIASTARLIFE123', 'Reliastarlife | ACH | Policy payment | -'],
    ['DEPOSIT ACH SOME CU TYPE: ACCTVERIFY ID: 123456789 CO: SOME CU', 'Some CU | ACH | Account verification | -'],
    // The TYPE can be a bare id, or just repeat "ACH": say nothing rather than noise.
    ['WITHDRAWAL ACH ROWAN COUNTY TYPE: 1234567890 ID: 1234567890 CO: ROWAN COUNTY NAME: JANE DOE', 'Rowan County | ACH | - | -'],
    [
      'WITHDRAWAL ACH TARGET DEBIT CRD LOCATION - TARGET 1234 MAPLE GROVES KS / TERMINAL ID: LX1234 TYPE: ACH TRAN ID: 1234567890 CO: TARGET DEBIT CRD',
      'Target | ACH | - | -',
    ],
  ])('%s', (raw, expected) => expect(shown(raw)).toBe(expected));

  test('the account holder\'s own name (NAME:) never reaches the display', () => {
    const p = parse('WITHDRAWAL ACH NORTHWIND HOME LOANS TYPE: LOAN ID: 1234567890 CO: NORTHWIND HOME LOANS NAME: JANE DOE');
    expect(JSON.stringify({ ...p, raw: '' })).not.toMatch(/jane|doe/i);
  });
});

describe('transfers, fees, and other bank-generated rows', () => {
  test.each([
    ['DEPOSIT TRANSFER FROM LOAN LL', 'Transfer from Quick Line of Credit | Transfer | - | -'],
    ['WITHDRAWAL HOME BANKING TRANSFER TO LOAN LL', 'Transfer to Quick Line of Credit | Transfer | - | -'],
    ['LOAN ADVANCE HOME BANKING TRANSFER TO SHARE 10', 'Transfer to Main Checking Account | Transfer | Loan advance | -'],
    ['PAYMENTS TRANSFER FROM SHARE 10 PARTIALPMT 123.45 TO 0.00', 'Transfer from Main Checking Account | Transfer | Partial loan payment | -'],
    ['PAYMENTS HOME BANKING TRANSFER FROM SHARE 10', 'Transfer from Main Checking Account | Transfer | Loan payment | -'],
    // No account carries that suffix: still readable.
    ['WITHDRAWAL TRANSFER TO SHARE 77', 'Transfer to Share 77 | Transfer | - | -'],
    ['DEPOSIT HOME BANKING EDEPOSIT 12345678', 'Mobile deposit | Deposit | - | -'],
    ['DEPOSIT DIVIDEND TIERED RATE', 'Dividend | Interest | - | -'],
    ['WITHDRAWAL COURTESY PAY FEE', 'Courtesy pay fee | Fee | - | -'],
    ['LATE FEE', 'Late fee | Fee | - | -'],
    ['INTEREST CHARGE ON PURCHASES', 'Interest charge | Interest | - | -'],
    ['PAYMENT - THANK YOU', 'Payment received | Payment | - | -'],
    ['DRAFT 997188', 'Check #997188 | Check | - | -'],
    ['WITHDRAWAL AT ATM #123456 1234 FALCON DR DOVER KS', 'ATM withdrawal | ATM | - | Dover, KS'],
    ['WITHDRAWAL AT ATM #123456 WALGREENS 1-A23 1234 7TH AVE ELMORE KS', 'ATM withdrawal | ATM | - | Elmore, KS'],
    ['WITHDRAWAL HOME BANKING MY CU CREDIT CARD PAYMENT', 'My CU Credit Card Payment | Online banking | - | -'],
  ])('%s', (raw, expected) => expect(shown(raw)).toBe(expected));
});

describe('safety: never makes a description worse', () => {
  test('anything a person typed (has lower-case) is returned untouched and unparsed', () => {
    for (const typed of ['Rent', 'iPhone payment', 'Lunch w/ Sam - Hy-Vee', 'paycheck']) {
      expect(parse(typed)).toEqual({ title: typed, raw: typed, recurring: false, parsed: false });
    }
  });

  test('the original text always rides along', () => {
    for (const raw of HISTORY) expect(parse(raw).raw).toBe(raw);
  });

  test('never produces an empty title, whatever the input', () => {
    const nasty = ['', '   ', '####', 'DEBIT CARD', 'DEBIT CARD 1234 KS', 'WITHDRAWAL ACH TYPE: ID: CO:', 'WITHDRAWAL POS #123456 KS', '*** ---', 'A'];
    for (const raw of nasty) {
      const p = parse(raw);
      expect(p.title.trim().length > 0 || raw.trim().length === 0, `title for ${JSON.stringify(raw)}`).toBe(true);
    }
  });

  test('works with no learned context at all (first import, other banks)', () => {
    expect(parseDescription('DEBIT CARD CASEYS 12345 MAPLE GROVES KS')).toMatchObject({ title: "Casey's", location: 'Maple Groves, KS' });
    expect(parseDescription('POS PURCHASE SOMETHING UNRECOGNIZED')).toMatchObject({ title: 'Pos Purchase Something Unrecognized' });
  });

  test('is deterministic and does not mutate its context', () => {
    const before = [...ctx.cities].join();
    expect(parse(HISTORY[0]!)).toEqual(parse(HISTORY[0]!));
    expect([...ctx.cities].join()).toBe(before);
  });
});

describe('toTitleCase', () => {
  test('handles apostrophes, hyphens, ampersands, acronyms and small words', () => {
    expect(toTitleCase("SCOOTER'S COFFEE")).toBe("Scooter's Coffee");
    expect(toTitleCase('HOUSE OF SPORT')).toBe('House of Sport');
    expect(toTitleCase('PUMP & PANTRY LLC')).toBe('Pump & Pantry LLC');
    expect(toTitleCase('ROWAN-PARK')).toBe('Rowan-Park');
    expect(toTitleCase('Already Mixed case')).toBe('Already Mixed case');
  });
});
