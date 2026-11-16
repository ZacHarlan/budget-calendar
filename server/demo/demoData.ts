import type { AccountKind, ISODate, ReceiptItem, ReceiptProduct } from '../../src/types';
import { addDaysISO, addMonthsISO, daysInMonthOf, fromISODate, monthStartISO } from '../../src/services/dateUtils';

/**
 * The demo household — made up from top to bottom, so the app can be shown
 * (or tried) without anyone's real money on screen.
 *
 * One earner, $75,000 a year after tax, paid every other Friday. About
 * $65,000 of it goes out a year on rent, bills, everyday spending and loan
 * payments; the rest is saved or pays the cards down. Debts: three credit
 * cards, a car loan and a student loan. Stores are invented, except brands
 * everyone knows (Amazon, Netflix, Walmart, Costco, Starbucks, …).
 *
 * Built by simulating two years day by day from today's date, so the history
 * always ends today and every balance, card interest charge and loan payment
 * adds up. A fixed random seed: the same day always gives the same data.
 */

export interface DemoAccount {
  key: string;
  name: string;
  kind: AccountKind;
  aprBps?: number;
  minimumPaymentCents?: number;
  /** Balance at the end of today (debts negative), which the app anchors on — as the bank would report it. */
  balanceCents: number;
}

export interface DemoTransaction {
  account: string;
  date: ISODate;
  description: string;
  amountCents: number;
  category: string;
}

export interface DemoReceipt {
  /** Index into `transactions` of the purchase it is the receipt for. */
  transaction: number;
  merchant: string;
  address: string;
  date: ISODate;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  items: ReceiptItem[];
}

export interface DemoData {
  accounts: DemoAccount[];
  transactions: DemoTransaction[];
  receipts: DemoReceipt[];
}

/** mulberry32: small, fast, and the same numbers for the same seed everywhere. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    next,
    /** Whole cents between min and max dollars. */
    cents: (min: number, max: number) => Math.round((min + next() * (max - min)) * 100),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
    chance: (p: number) => next() < p,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
  };
}

const TOWN = 'FAIRVIEW KS';
const NET_PAY_CENTS = 288_462; // $75,000 a year over 26 paychecks

const ACCOUNTS: Omit<DemoAccount, 'balanceCents'>[] = [
  { key: 'checking', name: 'Harbor Credit Union – Everyday Checking (4821)', kind: 'deposit' },
  { key: 'savings', name: 'Harbor Credit Union – Savings (4822)', kind: 'deposit' },
  { key: 'auto', name: 'Harbor Credit Union – Auto Loan (L-01)', kind: 'debt', aprBps: 690, minimumPaymentCents: 42_500 },
  { key: 'visa', name: 'Summit Bank – Rewards Visa (7714)', kind: 'debt', aprBps: 2_499, minimumPaymentCents: 13_500 },
  { key: 'mastercard', name: 'Lakeshore Financial – Platinum Mastercard (3390)', kind: 'debt', aprBps: 2_149, minimumPaymentCents: 6_500 },
  { key: 'store', name: 'Cardinal Department Store – Store Card (5521)', kind: 'debt', aprBps: 2_999, minimumPaymentCents: 3_500 },
  { key: 'student', name: 'Great Plains Student Loans – Student Loan (0097)', kind: 'debt', aprBps: 505, minimumPaymentCents: 28_500 },
];

/** Balances two years ago (debts negative). */
const OPENING: Record<string, number> = {
  checking: 520_000,
  savings: 150_000,
  auto: -2_150_000,
  visa: -780_000,
  mastercard: -370_000,
  store: -130_000,
  student: -2_600_000,
};

/** Monthly payments from checking, by account (day of the month, amount). */
const LOAN_PAYMENTS = [
  { account: 'auto', day: 15, cents: 42_500, text: 'WITHDRAWAL ACH HARBOR CU LOAN TYPE: LOAN PMT ID: 5500211 CO: HARBOR CU LOAN' },
  { account: 'student', day: 25, cents: 28_500, text: 'WITHDRAWAL ACH GREAT PLAINS STU TYPE: LOAN PMT ID: 8812044 CO: GREAT PLAINS STU' },
];
const CARD_PAYMENTS = [
  { account: 'visa', day: 27, cents: 75_000, text: 'WITHDRAWAL ACH SUMMIT BANK CARD TYPE: PAYMENT ID: 3101772 CO: SUMMIT BANK CARD' },
  { account: 'mastercard', day: 22, cents: 30_000, text: 'WITHDRAWAL ACH LAKESHORE FIN TYPE: PAYMENT ID: 6620913 CO: LAKESHORE FIN' },
  { account: 'store', day: 9, cents: 12_000, text: 'WITHDRAWAL ACH CARDINAL CARD TYPE: PAYMENT ID: 4410058 CO: CARDINAL CARD' },
];

/** What the receipts can list, by kind of store: [item, low $, high $, category]. */
const CATALOG: Record<string, [string, number, number, string][]> = {
  grocery: [
    ['BANANAS', 1.2, 2.4, 'Groceries'], ['WHOLE MILK GAL', 3.29, 4.19, 'Groceries'], ['LARGE EGGS 12CT', 2.99, 4.49, 'Groceries'],
    ['CHICKEN BREAST', 7.5, 13.9, 'Groceries'], ['GROUND BEEF 1LB', 4.99, 6.99, 'Groceries'], ['SOURDOUGH LOAF', 3.49, 4.99, 'Groceries'],
    ['BABY SPINACH', 2.99, 4.29, 'Groceries'], ['CHEDDAR BLOCK', 3.49, 5.29, 'Groceries'], ['GREEK YOGURT', 4.99, 6.49, 'Groceries'],
    ['APPLES 3LB', 3.99, 5.99, 'Groceries'], ['PASTA 16OZ', 1.29, 2.49, 'Groceries'], ['MARINARA', 2.79, 4.49, 'Groceries'],
    ['COFFEE BEANS', 8.99, 13.99, 'Groceries'], ['PAPER TOWELS', 6.99, 11.99, 'Home & Garden'], ['DISH SOAP', 2.99, 4.49, 'Home & Garden'],
    ['SHAMPOO', 4.99, 8.99, 'Personal Care'], ['DOG TREATS', 4.99, 9.99, 'Pets'],
  ],
  target: [
    ['TOWEL SET', 14.99, 29.99, 'Home & Garden'], ['STORAGE BINS', 9.99, 24.99, 'Home & Garden'], ['T-SHIRT', 8.0, 15.0, 'Shopping'],
    ['BIRTHDAY CARD', 3.99, 6.99, 'Shopping'], ['TOOTHPASTE', 3.49, 5.99, 'Personal Care'], ['SNACKS', 3.99, 7.99, 'Groceries'],
    ['LAUNDRY DETERGENT', 11.99, 17.99, 'Home & Garden'], ['PHONE CHARGER', 12.99, 24.99, 'Shopping'],
  ],
  dining: [
    ['BURGER BASKET', 11.5, 15.5, 'Dining & Takeout'], ['CLUB SANDWICH', 10.0, 13.0, 'Dining & Takeout'], ['SIDE SALAD', 4.5, 6.5, 'Dining & Takeout'],
    ['FRIES', 3.5, 4.5, 'Dining & Takeout'], ['ICED TEA', 2.5, 3.5, 'Dining & Takeout'], ['PIE SLICE', 4.5, 6.0, 'Dining & Takeout'],
  ],
};

/**
 * What each receipt line says the product is (Shop Local) — only what the
 * made-up receipt text shows: "COFFEE BEANS" has no size, so it gets none.
 */
const PRODUCTS: Record<string, Omit<ReceiptProduct, 'confidence'>> = {
  BANANAS: { name: 'Bananas' },
  'WHOLE MILK GAL': { name: 'Whole Milk', sizeValue: 1, sizeUnit: 'gal' },
  'LARGE EGGS 12CT': { name: 'Large Eggs', sizeValue: 12, sizeUnit: 'ct' },
  'CHICKEN BREAST': { name: 'Chicken Breast' },
  'GROUND BEEF 1LB': { name: 'Ground Beef', sizeValue: 1, sizeUnit: 'lb' },
  'SOURDOUGH LOAF': { name: 'Sourdough Bread' },
  'BABY SPINACH': { name: 'Baby Spinach' },
  'CHEDDAR BLOCK': { name: 'Cheddar Cheese' },
  'GREEK YOGURT': { name: 'Greek Yogurt' },
  'APPLES 3LB': { name: 'Apples', sizeValue: 3, sizeUnit: 'lb' },
  'PASTA 16OZ': { name: 'Pasta', sizeValue: 16, sizeUnit: 'oz' },
  MARINARA: { name: 'Marinara Sauce' },
  'COFFEE BEANS': { name: 'Whole Bean Coffee' },
  'PAPER TOWELS': { name: 'Paper Towels' },
  'DISH SOAP': { name: 'Dish Soap' },
  SHAMPOO: { name: 'Shampoo' },
  'DOG TREATS': { name: 'Dog Treats' },
  'TOWEL SET': { name: 'Bath Towel Set' },
  'STORAGE BINS': { name: 'Storage Bins' },
  'T-SHIRT': { name: 'T-Shirt' },
  'BIRTHDAY CARD': { name: 'Birthday Card' },
  TOOTHPASTE: { name: 'Toothpaste' },
  SNACKS: { name: 'Snacks' },
  'LAUNDRY DETERGENT': { name: 'Laundry Detergent' },
  'PHONE CHARGER': { name: 'Phone Charger' },
};
const productOf = (description: string): Pick<ReceiptItem, 'product'> => (PRODUCTS[description] ? { product: { ...PRODUCTS[description], confidence: 0.95 } } : {});

export function buildDemoData(today: ISODate): DemoData {
  const r = random(0x5eed_2026);
  const start = addMonthsISO(monthStartISO(today), -24);
  const balances: Record<string, number> = { ...OPENING };
  const transactions: DemoTransaction[] = [];
  const add = (account: string, date: ISODate, description: string, amountCents: number, category: string) => {
    if (date < start || date > today || amountCents === 0) return -1;
    balances[account]! += amountCents;
    transactions.push({ account, date, description, amountCents, category });
    return transactions.length - 1;
  };
  /** A move between two of the household's own accounts: out of one, into the other. */
  const move = (from: string, to: string, date: ISODate, cents: number, outText: string, inText: string, category: string) => {
    add(from, date, outText, -cents, category);
    add(to, date, inText, cents, category);
  };
  const days: ISODate[] = [];
  for (let day = start; day <= today; day = addDaysISO(day, 1)) days.push(day);
  const dayOf = (date: ISODate) => Number(date.slice(8, 10));
  const weekday = (date: ISODate) => fromISODate(date).getDay();
  const monthDay = (date: ISODate, day: number) => dayOf(date) === Math.min(day, daysInMonthOf(date));
  const shopping: { index: number; kind: 'grocery' | 'target' | 'dining'; merchant: string }[] = [];

  // Paychecks every other Friday, counted back from the latest one, so one always lands this fortnight.
  const lastFriday = addDaysISO(today, -((weekday(today) + 2) % 7));
  const payday = new Set<ISODate>();
  for (let date = lastFriday; date >= start; date = addDaysISO(date, -14)) payday.add(date);

  // A subscription that just went up: its first dearer charge falls 2–5 weeks ago.
  const spotifyRise = addDaysISO(today, -(14 + ((dayOf(today) * 7) % 21)));
  const spotifyDay = dayOf(spotifyRise);

  for (const date of days) {
    const month = Number(date.slice(5, 7));
    const winter = month === 12 || month <= 2;
    const summer = month >= 6 && month <= 8;
    const fall = month >= 9 && month <= 11;

    if (payday.has(date)) add('checking', date, 'DEPOSIT ACH NORTHWIND LOGISTI TYPE: PAYROLL ID: 9876500421 CO: NORTHWIND LOGISTI', NET_PAY_CENTS, 'Income');

    // Bills from checking.
    if (monthDay(date, 1)) add('checking', date, 'WITHDRAWAL ACH OAKMONT PROPERTY TYPE: RENT ID: 4400123 CO: OAKMONT PROPERTY', -162_500, 'Housing');
    if (monthDay(date, 2)) move('checking', 'savings', date, 50_000, 'WITHDRAWAL HOME BANKING TRANSFER TO SHARE 22', 'DEPOSIT HOME BANKING TRANSFER FROM SHARE 21', 'Transfers');
    if (monthDay(date, 3)) add('checking', date, `DEBIT CARD IRONCLAD FITNESS 800-555-0142 KS`, -3_999, 'Fitness');
    if (monthDay(date, 5)) add('checking', date, 'WITHDRAWAL ACH KEYSTONE MUTUAL TYPE: INS PREM ID: 7713002 CO: KEYSTONE MUTUAL', -13_240, 'Insurance');
    if (monthDay(date, 7)) add('checking', date, 'LEMONADE INSURANCE 844-555-0199 NY', -1_450, 'Insurance');
    if (monthDay(date, 8)) add('checking', date, 'WITHDRAWAL ACH CITY OF FAIRVIEW TYPE: UTILITY ID: 2201845 CO: CITY OF FAIRVIEW', -r.cents(54, 71), 'Utilities');
    if (monthDay(date, 12)) add('checking', date, 'WITHDRAWAL ACH BRIGHTWAVE INTERN TYPE: AUTOPAY ID: 6031177 CO: BRIGHTWAVE INTERN', -6_999, 'Phone & Internet');
    if (monthDay(date, 18)) add('checking', date, 'WITHDRAWAL ACH PRAIRIE POWER TYPE: UTILITY ID: 3390214 CO: PRAIRIE POWER', -(summer ? r.cents(128, 158) : winter ? r.cents(96, 118) : r.cents(66, 84)), 'Utilities');
    if (monthDay(date, 20)) add('checking', date, 'T-MOBILE PCS SVC 800-937-8997 WA', -7_500, 'Phone & Internet');
    if (monthDay(date, 22)) add('checking', date, 'WITHDRAWAL ACH SUNFLOWER GAS TYPE: UTILITY ID: 1188730 CO: SUNFLOWER GAS', -(winter ? r.cents(88, 112) : fall ? r.cents(42, 60) : r.cents(26, 36)), 'Utilities');
    if (monthDay(date, 26)) add('checking', date, `DEBIT CARD THE CLIP JOINT ${TOWN}`, -r.cents(26, 34), 'Personal Care');
    if (monthDay(date, 10)) add('checking', date, `DEBIT CARD PAWS & CLAWS PET SUPPLY ${TOWN}`, -r.cents(38, 64), 'Pets');
    if (monthDay(date, 16) && r.chance(0.8)) add('checking', date, 'ATM WITHDRAWAL 1450 MAIN ST FAIRVIEW KS', -6_000, 'Cash & ATM');

    // Loans: interest accrues on the loan, then the payment from checking.
    for (const loan of LOAN_PAYMENTS) {
      if (!monthDay(date, loan.day)) continue;
      const owed = -balances[loan.account]!;
      const rate = ACCOUNTS.find((account) => account.key === loan.account)!.aprBps!;
      add(loan.account, date, 'INTEREST ACCRUED', -Math.round((owed * rate) / 10_000 / 12), 'Fees & Interest');
      move('checking', loan.account, date, Math.min(loan.cents, -balances[loan.account]!), loan.text, 'PAYMENT RECEIVED - THANK YOU', 'Transfers');
    }
    // Cards: interest on the statement day (the 3rd), the payment later in the month.
    if (monthDay(date, 3)) {
      for (const card of ['visa', 'mastercard', 'store']) {
        const owed = -balances[card]!;
        const rate = ACCOUNTS.find((account) => account.key === card)!.aprBps!;
        if (owed > 0) add(card, date, 'INTEREST CHARGE ON PURCHASES', -Math.round((owed * rate) / 10_000 / 12), 'Fees & Interest');
      }
    }
    for (const payment of CARD_PAYMENTS) {
      if (!monthDay(date, payment.day)) continue;
      const cents = Math.min(payment.cents, -balances[payment.account]!);
      if (cents > 0) move('checking', payment.account, date, cents, payment.text, 'PAYMENT - THANK YOU', 'Credit Card Payments');
    }

    // Subscriptions, on the Visa.
    if (monthDay(date, 14)) add('visa', date, 'NETFLIX.COM 866-579-7172 CA', date >= addMonthsISO(start, 9) ? -1_799 : -1_549, 'Subscriptions & Streaming');
    if (monthDay(date, 6)) add('visa', date, 'DISNEY PLUS 888-905-7888 CA', -1_399, 'Subscriptions & Streaming');
    if (monthDay(date, 19)) add('visa', date, 'PEACOCK TV PREMIUM NY', -799, 'Subscriptions & Streaming');
    if (monthDay(date, 28)) add('visa', date, 'GOOGLE *GOOGLE ONE G.CO/HELPPAY# CA', -299, 'Subscriptions & Streaming');
    if (monthDay(date, spotifyDay)) add('visa', date, 'SPOTIFY USA 877-778-1161 NY', date >= spotifyRise ? -1_299 : -1_199, 'Subscriptions & Streaming');
    if (date.slice(5) === today.slice(5) && date < today) add('visa', date, 'AMAZON PRIME*MEMBERSHIP AMZN.COM/BILL WA', -13_900, 'Subscriptions & Streaming');

    // Groceries: a weekly shop, a Costco run once a month, Walmart now and then.
    if (weekday(date) === 6) {
      const index = add('checking', date, `DEBIT CARD FRESH FIELDS MARKET #112 ${TOWN}`, -r.cents(96, 158), 'Groceries');
      if (index >= 0) shopping.push({ index, kind: 'grocery', merchant: 'Fresh Fields Market' });
    }
    if (monthDay(date, 11)) {
      const index = add('checking', date, `DEBIT CARD COSTCO WHSE #0412 ${TOWN}`, -r.cents(140, 230), 'Groceries');
      if (index >= 0) shopping.push({ index, kind: 'grocery', merchant: 'Costco' });
    }
    if (weekday(date) === 3 && r.chance(0.45)) add('checking', date, `DEBIT CARD WALMART SUPERCENTER #3341 ${TOWN}`, -r.cents(28, 74), 'Groceries');

    // Fuel every week or so, on the Mastercard.
    if (r.chance(1 / 8)) add('mastercard', date, r.pick([`QUICKFILL #214 ${TOWN}`, `SHELL OIL 57444532109 ${TOWN}`, `QUICKFILL #208 OAK HOLLOW KS`]), -r.cents(34, 54), 'Fuel');

    // Eating out and coffee — more on weekends.
    const weekend = weekday(date) === 0 || weekday(date) === 6 || weekday(date) === 5;
    if (r.chance(weekend ? 0.52 : 0.3)) {
      const place = r.pick([
        { text: `DEBIT CARD CHIPOTLE 2291 ${TOWN}`, low: 11, high: 26 },
        { text: `DEBIT CARD MCDONALD'S F31187 ${TOWN}`, low: 7, high: 16 },
        { text: `DEBIT CARD SUBWAY 40122 ${TOWN}`, low: 9, high: 15 },
        { text: `DEBIT CARD ROSIE'S DINER ${TOWN}`, low: 14, high: 38, receipt: "Rosie's Diner" },
        { text: `DEBIT CARD GOLDEN WOK ${TOWN}`, low: 16, high: 42 },
        { text: `DEBIT CARD PIZZA PALACE #9 ${TOWN}`, low: 18, high: 36 },
      ]);
      const onVisa = r.chance(0.35);
      const index = add(onVisa ? 'visa' : 'checking', date, onVisa ? place.text.replace('DEBIT CARD ', '') : place.text, -r.cents(place.low, place.high), 'Dining & Takeout');
      if (index >= 0 && place.receipt) shopping.push({ index, kind: 'dining', merchant: place.receipt });
    }
    if (weekday(date) >= 1 && weekday(date) <= 5 && r.chance(0.28)) add('checking', date, `DEBIT CARD STARBUCKS STORE 10882 ${TOWN}`, -r.cents(4.5, 7.8), 'Coffee');

    // Shopping: Amazon on the Visa, Target from checking, the store card at Cardinal.
    if (r.chance(month === 11 || month === 12 ? 0.3 : 0.12)) add('visa', date, `AMAZON.COM*${r.pick(['2K8', '7Q1', '9M4', '3T6'])}${r.int(10, 99)}AB AMZN.COM/BILL WA`, -r.cents(12, month === 12 ? 140 : 72), 'Shopping');
    if (r.chance(0.07)) {
      const index = add('checking', date, `DEBIT CARD TARGET T-1187 ${TOWN}`, -r.cents(24, 96), 'Shopping');
      if (index >= 0) shopping.push({ index, kind: 'target', merchant: 'Target' });
    }
    if (r.chance(1 / 32)) add('store', date, `CARDINAL DEPT STORE #22 ${TOWN}`, -r.cents(38, 130), 'Shopping');
    if (r.chance(1 / 45)) add('checking', date, `DEBIT CARD HOMESTEAD HARDWARE ${TOWN}`, -r.cents(18, 85), 'Home & Garden');
    if (r.chance(1 / 30)) add('checking', date, `DEBIT CARD CVS/PHARMACY #08812 ${TOWN}`, -r.cents(9, 36), 'Healthcare');
    if (r.chance(1 / 40)) add('visa', date, `STARLIGHT CINEMAS 8 ${TOWN}`, -r.cents(14, 32), 'Entertainment');
    if (r.chance(1 / 40)) add('checking', date, 'VENMO PAYMENT 1029384756 NY', -r.cents(15, 45), 'Person-to-Person');

    // The car, the dentist, and the once-a-year things.
    if (dayOf(date) === 9 && month % 3 === 0) add('checking', date, `DEBIT CARD PRECISION AUTO CARE ${TOWN}`, -r.cents(64, 89), 'Auto & Transportation');
    if (dayOf(date) === 17 && (month === 4 || month === 10)) add('checking', date, `DEBIT CARD BRIGHT SMILE DENTAL ${TOWN}`, -9_500, 'Healthcare');
    if (date.slice(5) === '07-12') {
      add('visa', date, 'SOUTHWEST AIRLINES 800-435-9792 TX', -41_240, 'Travel');
      add('visa', addDaysISO(date, 9), 'LAKESIDE INN & SUITES BRANSON MO', -38_660, 'Travel');
    }
    if (date.slice(5) === '03-21') add('checking', date, `DEBIT CARD PRECISION AUTO CARE TIRES ${TOWN}`, -64_000, 'Auto & Transportation');
    if (date.slice(5) === '12-14') add('visa', date, 'AMAZON.COM*HOLIDAY ORDERS AMZN.COM/BILL WA', -r.cents(180, 260), 'Shopping');
    if (date.slice(5) === '12-18') add('checking', date, `DEBIT CARD TARGET T-1187 ${TOWN}`, -r.cents(160, 240), 'Shopping');
    if (date.slice(5) === '05-10' || date.slice(5) === '09-02') add('checking', date, `DEBIT CARD BLOOM & BRANCH FLORIST ${TOWN}`, -r.cents(45, 70), 'Shopping');
  }

  return { accounts: ACCOUNTS.map((account) => ({ ...account, balanceCents: balances[account.key]! })), transactions, receipts: receiptsFor(shopping, transactions, today, r) };
}

/** Receipts for the last four months of grocery, Target and diner visits — every line adds up to what the bank shows. */
function receiptsFor(
  shopping: { index: number; kind: 'grocery' | 'target' | 'dining'; merchant: string }[],
  transactions: DemoTransaction[],
  today: ISODate,
  r: ReturnType<typeof random>,
): DemoReceipt[] {
  const since = addDaysISO(today, -120);
  const recent = shopping.filter(({ index }) => transactions[index]!.date >= since);
  // A dozen and a half, spread over the four months (enough for things bought again and again).
  const chosen = recent.filter((_, i) => i % Math.max(1, Math.floor(recent.length / 18)) === 0).slice(0, 18);
  return chosen.map(({ index, kind, merchant }) => {
    const tx = transactions[index]!;
    const totalCents = -tx.amountCents;
    const taxRate = kind === 'dining' ? 0.085 : 0.065;
    const subtotalCents = Math.round(totalCents / (1 + taxRate));
    const items: ReceiptItem[] = [];
    let left = subtotalCents;
    const catalog = CATALOG[kind]!;
    while (left > 0) {
      const [description, low, high, category] = r.pick(catalog);
      const price = r.cents(low, high);
      // The last line takes what is left, so the receipt adds up to the cent.
      if (left - price < 150 || items.length >= 14) {
        // What's left makes the receipt add up — not a real price, so not a product (Shop Local would compare it).
        items.push({ description, amountCents: left, category });
        break;
      }
      items.push({ description, amountCents: price, category, ...productOf(description) });
      left -= price;
    }
    return {
      transaction: index,
      merchant,
      address: kind === 'dining' ? `218 MAIN ST, ${TOWN}` : kind === 'target' ? `3300 PRAIRIE RD, ${TOWN}` : `1450 MAIN ST, ${TOWN}`,
      date: tx.date,
      subtotalCents,
      taxCents: totalCents - subtotalCents,
      totalCents,
      items,
    };
  });
}
