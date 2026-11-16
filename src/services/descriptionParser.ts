import type { Account, DescriptionContext, ParsedDescription } from '../types';

/**
 * Bank-description parser: turns statement noise like
 *   "WITHDRAWAL POS 1234567 HY-VEE MAPLE GRO HY VEE D MAPLE GROVES KS"
 * into display parts ({ title: "Hy-Vee", method: "Card", location: … }).
 *
 * Display-only and non-destructive: stored descriptions are never changed,
 * and `raw` always rides along so the UI can show the original on demand.
 * Pure and framework-free — no I/O, deterministic for a given context.
 *
 * A description is read as:  <channel prefix> <body> [<CITY> <ST>]
 *   - channel prefix → `method` (Card / ACH / Bill pay / ATM / Transfer / …)
 *   - ACH bodies are key/value ("… TYPE: x ID: y CO: company NAME: you")
 *   - card bodies are merchant + store#/phone/URL noise + city + state
 *
 * Cities have no delimiter, so they are LEARNED from the user's own data
 * (`buildDescriptionContext`): rows where the split is unambiguous teach
 * the cities that then clean the ambiguous rows. No hardcoded city list.
 */

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

const US_STATES = new Set(
  'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(' '),
);

/** Tokens kept upper-case when title-casing. */
const ACRONYMS = new Set('LLC INC USA EZ TV CU ATM ACH DOT NFL UC USPS UPS BP CVS ATT IRS DMV YMCA KFC IHOP AMC HBO'.split(' '));

/** Words kept lower-case inside a title (never first). */
const SMALL_WORDS = new Set(['of', 'the', 'and', 'on', 'at', 'in', 'for', 'to', 'a']);

const STREET_WORDS = new Set('ST AVE AVENUE RD DR BLVD HWY LN CT PKWY WAY STE SE SW NE NW N S E W'.split(' '));

/** Payment-processor prefixes that hide the real merchant ("SQ *", "TST*", …). */
const PROCESSOR_PREFIX = /^(?:SQ|TST|LS|SP|PY|PP|SPO|FSP|CTLP|GLF|IC)\s*\*\s*|^(?:SQ|TST|LS|PY)\s+(?=\S)|^TST(?=[A-Z]{4})|^VAGARO[_*\s]+/;

/** Words that sit where a city would be but are not places. */
const NOT_A_PLACE = new Set(['ECOM', 'ONLINE', 'INSIDE', 'OUTSIDE', 'WEB', 'MOBILE']);

/** Cryptic ACH "TYPE:" codes → plain words. Unlisted types are title-cased as-is. */
const ACH_TYPES: [RegExp, string][] = [
  [/^PAYROLL|^DIR(ECT)? ?DEP/, 'Payroll'],
  [/^(WEB ?)?(PAYMENTS?|PYMT|PMT)$|^(ONLINE|ACH|DEBIT|WEB) ?(PMT|PYMT|PAYMENT)$|^WEBPAYMENT$|^DEBITPMT$|^EPAY/, 'Payment'],
  [/^BILL ?PAY/, 'Bill pay'],
  [/^ACCTVERIFY/, 'Account verification'],
  [/^POLICY PMT/, 'Policy payment'],
  [/^PURCHASE/, 'Purchase'],
  [/TAXRFD|TAX REF/, 'Tax refund'],
];

/**
 * Brand spellings the generic cleanup can't recover, matched against the
 * cleaned, upper-case merchant text. Collapsing store-level variants into
 * one brand is the point ("HY-VEE F&F ELMORE" → "Hy-Vee").
 */
const BRANDS: [RegExp, string][] = [
  [/^HY-?\s?VEE/, 'Hy-Vee'],
  [/^CASEY'?S/, "Casey's"],
  [/^(AMAZON|AMZN)(?!.*PRIME VIDEO)/, 'Amazon'],
  [/PRIME VIDEO/, 'Prime Video'],
  [/^WAL-?MART|^WM SUPERCENTER/, 'Walmart'],
  [/^SAMS? ?CLUB/, "Sam's Club"],
  [/^TARGET/, 'Target'],
  [/^APPLE\.COM|^APPLE STORE/, 'Apple'],
  [/^MCDONALD/, "McDonald's"],
  [/^CHICK-FIL-A/, 'Chick-fil-A'],
  [/^STARBUCKS/, 'Starbucks'],
  [/^CULVERS/, "Culver's"],
  [/^JIMMY JOHNS/, "Jimmy John's"],
  [/^PAPA JOHNS/, "Papa John's"],
  [/^LOWES/, "Lowe's"],
  [/^THE HOME DEPOT|^HOME DEPOT/, 'The Home Depot'],
  [/^KWIK (STAR|TRIP)/, 'Kwik Star'],
  [/^TESLA/, 'Tesla'],
  [/^NETFLIX/, 'Netflix'],
  [/^HULU|HLUHULU/, 'Hulu'],
  [/^SPOTIFY/, 'Spotify'],
  [/^GOOGLE YOUTUBE ?TV|^YOUTUBE ?TV/, 'YouTube TV'],
  [/^GOOGLE (GOOGLE )?ONE/, 'Google One'],
  [/^OPENAI/, 'OpenAI ChatGPT'],
  [/^AMEX/, 'American Express'],
  [/^VERIZON/, 'Verizon'],
  [/^VENMO/, 'Venmo'],
  [/^PAYPAL/, 'PayPal'],
  [/^CHIPOTLE/, 'Chipotle'],
  [/^WALGREENS/, 'Walgreens'],
  [/^SHELL OIL/, 'Shell'],
  [/^USPS/, 'USPS'],
  [/^COSTCO/, 'Costco'],
  [/^WENDY'?S/, "Wendy's"],
  [/^DOLLAR[- ]?TREE/, 'Dollar Tree'],
  [/^DOLLAR[- ]?GENERAL/, 'Dollar General'],
  [/^ETSY/, 'Etsy'],
  [/^FAREWAY/, 'Fareway'],
];

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

const isPhone = (token: string): boolean => /^\(?\d{3}\)?[-.]?\d{3}[-.]?\d{4}$|^\d{3}-\d{7,8}$/.test(token);

/** "WWW.X.COM", "APPLE.COM/BILL", "G.CO/HELPPAY#", truncated "ORDERONLINE.C" / "MYSPINEWELL." */
const isUrl = (token: string): boolean =>
  /^(HTTPS?:\/\/|WWW\.)/.test(token) ||
  /^[A-Z0-9-]+\.[A-Z]{1,4}(\/\S*)?$/.test(token) ||
  (token.length > 8 && /^[A-Z0-9-]+\.$/.test(token));

/** A store/terminal number: "#1234", "12345", "M1234", "SB123", "#R123". */
const isStoreNumber = (token: string): boolean =>
  /^#/.test(token) || (/\d{3,}/.test(token) && /^[#A-Z]{0,3}[\dA-Z-]*\d[\dA-Z-]*$/.test(token) && !/^[A-Z]{4,}/.test(token));

/** Title-cases ALL-CAPS bank text; text that already has lower-case is left alone. */
export function toTitleCase(text: string): string {
  if (/[a-z]/.test(text)) return text;
  return text
    .split(' ')
    .map((word, index) => {
      if (ACRONYMS.has(word.replace(/[^A-Z]/g, ''))) return word;
      const lower = word.toLowerCase();
      if (index > 0 && SMALL_WORDS.has(lower)) return lower;
      // Capitalize the first letter and any letter after "-", "/", "&", or ".".
      return lower.replace(/(^|[-/&.(])([a-z])/g, (_m, lead: string, ch: string) => lead + ch.toUpperCase());
    })
    .join(' ');
}

const stripDomain = (token: string): string =>
  token.replace(/^(HTTPS?:\/\/)?(WWW\.)?/, '').replace(/\.(COM|NET|ORG|CO|IO|US)?(\/.*)?$/, '').replace(/\.$/, '');

function applyBrand(merchantUpper: string): string | null {
  for (const [pattern, name] of BRANDS) if (pattern.test(merchantUpper)) return name;
  return null;
}

// ---------------------------------------------------------------------------
// Card-style bodies:  MERCHANT [store#] [street address | phone | url] [CITY] ST
// ---------------------------------------------------------------------------

const LONG_STREET_WORDS = ['STREET', 'AVENUE', 'DRIVE', 'ROAD', 'PARKWAY', 'HIGHWAY', 'BOULEVARD', 'TERRACE'];

/** "RD", "AVE", ordinals ("9TH"), and field-truncated forms ("PARKW", "DRI"). */
function isStreetWord(token: string): boolean {
  const word = token.replace(/[.,]/g, '');
  if (STREET_WORDS.has(word) || /^\d+(ST|ND|RD|TH)$/.test(word)) return true;
  return word.length >= 3 && LONG_STREET_WORDS.some((street) => street !== word && street.startsWith(word)) || LONG_STREET_WORDS.includes(word);
}

/** A token that cannot be part of a merchant or city name: it separates them. */
const isDelimiter = (token: string): boolean => isStoreNumber(token) || isUrl(token) || token === 'PURCHASE';

/**
 * City candidates: whatever follows the LAST token that can't be part of a
 * city (numbers, URLs, street words, "SQUARE PURCHASE"). Empty when the
 * text ends in such a token ("… 1234 NORTH FIRST STREET 5551234567").
 */
function cityTokensAfterDelimiters(tokens: string[]): string[] {
  let last = -1;
  tokens.forEach((token, index) => {
    // "1234 ST LOUIS" is a city; "9TH ST ELMORE" / "MAIN ST ELMORE" is a street.
    const saintCity = token === 'ST' && index === tokens.length - 2 && /^#?\d*$/.test(tokens[index - 1] ?? '');
    if (/\d/.test(token) || isUrl(token) || token === 'PURCHASE' || (isStreetWord(token) && !saintCity) || !/[A-Z]/.test(token)) last = index;
  });
  return last === -1 ? [] : tokens.slice(last + 1).filter((token) => !NOT_A_PLACE.has(token));
}

interface CardParts {
  merchantTokens: string[];
  /** Everything before the city, for brand matching ("SAMS CLUB.COM" spans a delimiter). */
  beforeCity: string;
  city: string | null;
  state: string | null;
}

function splitCardBody(body: string, cities: ReadonlySet<string>): CardParts {
  let tokens = collapse(body).split(' ').filter(Boolean);

  let state: string | null = null;
  const last = tokens.at(-1);
  if (tokens.length > 1 && last && US_STATES.has(last)) {
    state = last;
    tokens = tokens.slice(0, -1);
  }
  tokens = tokens.filter((token) => !isPhone(token));

  // Longest learned city that ends the remaining text…
  let city: string | null = null;
  for (let take = Math.min(3, tokens.length - 1); take >= 1; take -= 1) {
    const candidate = tokens.slice(-take).join(' ');
    if (cities.has(candidate)) {
      city = candidate;
      tokens = tokens.slice(0, -take);
      break;
    }
  }

  const beforeCity = tokens.join(' ');

  // …the merchant runs up to the first delimiter (never the first token)…
  const firstDelimiter = tokens.findIndex(
    (token, index) => index > 0 && (isDelimiter(token) || (token === 'SQUARE' && tokens[index + 1] === 'PURCHASE')),
  );
  const merchantTokens = firstDelimiter === -1 ? tokens : tokens.slice(0, firstDelimiter);

  // …and an unlearned city is whatever trails the last delimiter.
  if (!city && firstDelimiter !== -1) {
    const trailing = cityTokensAfterDelimiters(tokens.slice(firstDelimiter));
    if (trailing.length > 0) city = trailing.slice(-3).join(' ');
  }
  return { merchantTokens, beforeCity, city, state };
}

/** Removes a trailing (possibly truncated) copy of the city from the merchant. */
function stripCityEcho(merchant: string, city: string | null): string {
  if (!city) return merchant;
  for (let length = city.length; length >= 4; length -= 1) {
    const fragment = ` ${city.slice(0, length).trimEnd()}`;
    if (merchant.endsWith(fragment)) return merchant.slice(0, -fragment.length);
  }
  return merchant;
}

function cleanMerchant(tokens: string[], city: string | null): string {
  let merchant = tokens.join(' ').replace(/\bSQ EDIT:|\bSQUARE PURCHASE\b/g, ' ');
  merchant = collapse(merchant).replace(PROCESSOR_PREFIX, '');
  merchant = stripCityEcho(collapse(merchant), city);

  const words = merchant.split(' ').filter(Boolean);
  // A leading domain IS the merchant ("HULU.COM", "MAURICES.COM"); elsewhere URLs are noise.
  const kept = words[0] && isUrl(words[0]) ? [stripDomain(words[0])] : words.filter((word) => !isUrl(word));
  merchant = kept.join(' ');

  // Corporate suffixes, and anything the bank appended after one.
  merchant = merchant.replace(/,?\s+(INC|LLC|CORP|CORPORATION|LTD)\b\.?.*$/, '').replace(/,?\s+CO\.?$/, '');
  // A field-width truncation stub ("FRESHBLEND & SMOOTHIE - M")…
  merchant = merchant.replace(/\s+[-–]\s+\w{1,2}$/, '');
  // …and trailing store digits / dangling punctuation ("MORRIS TIRE & MUFFLER 21", "TALL OAK -").
  merchant = merchant.replace(/(\s+(#?\d+|[-–*#&@,]+))+$/g, '').replace(/^[-–*#\s]+/, '');
  return collapse(merchant.replace(/\*/g, ' ').replace(/[,;:]+$/, ''));
}

const nameOf = (merchantUpper: string): string => applyBrand(merchantUpper) ?? toTitleCase(merchantUpper);

function parseCardBody(
  body: string,
  ctx: DescriptionContext,
): { title: string; detail?: string; location?: string } | null {
  const { merchantTokens, beforeCity, city, state } = splitCardBody(body, ctx.cities);
  const location = [city && toTitleCase(city), state].filter(Boolean).join(', ') || undefined;
  const rawMerchant = merchantTokens.join(' ');

  // DoorDash hides the restaurant inside its own label: "DD STORECHICK-FIL-A DOORDASH.COM".
  const doorDash = /^(?:DD|DOORDASH)\s*\*?\s*(?:STORE)?\s*(.*)$/.exec(rawMerchant);
  if (doorDash && (merchantTokens[0] !== 'DD' || /DOORDASH/.test(body))) {
    const restaurant = cleanMerchant((doorDash[1] ?? '').split(' ').filter(Boolean), city);
    return { title: 'DoorDash', detail: restaurant ? nameOf(restaurant) : undefined };
  }

  // Brands are matched on the raw merchant first: cleanup would strip "WALMART.COM" as a URL.
  const brand = applyBrand(beforeCity.replace(PROCESSOR_PREFIX, ''));
  if (brand) return { title: brand, location };

  const merchant = cleanMerchant(merchantTokens, city);
  if (merchant) return { title: nameOf(merchant), location };
  return /\bSQ\b|SQUARE/.test(body) ? { title: 'Square purchase', location } : null;
}

// ---------------------------------------------------------------------------
// ACH bodies:  <label> TYPE: <type> ID: <id> CO: <company> [NAME: <holder>]
// ---------------------------------------------------------------------------

function parseAchBody(body: string): { title: string; detail?: string } | null {
  const fields = new Map<string, string>();
  const fieldRe = /\b(TYPE|ID|CO|NAME|TRAN ID|TERMINAL ID|LOCATION)\s*[:-]\s*/g;
  const marks = [...body.matchAll(fieldRe)];
  if (marks.length === 0) return null;
  marks.forEach((mark, i) => {
    const start = mark.index + mark[0].length;
    const end = marks[i + 1]?.index ?? body.length;
    fields.set(mark[1]!, collapse(body.slice(start, end).replace(/\/\s*$/, '')));
  });

  const label = collapse(body.slice(0, marks[0]!.index));
  // Trailing digits are account suffixes ("RELIASTARLIFE123"), not part of the name.
  const company = (fields.get('CO') || label).replace(/(?<=[A-Z])\d+$/, '');
  if (!company) return null;

  const type = fields.get('TYPE') ?? '';
  const known = ACH_TYPES.find(([pattern]) => pattern.test(type))?.[1];
  // Drop types that say nothing: ids, the company again, or just "ACH".
  const meaningless = !type || /\d{4,}/.test(type) || type === company || /^ACH( TRAN)?$/.test(type);
  const detail = known ?? (meaningless ? undefined : toTitleCase(type));
  return { title: applyBrand(company) ?? toTitleCase(company), detail };
}

// ---------------------------------------------------------------------------
// Transfers between the user's own accounts
// ---------------------------------------------------------------------------

function parseTransfer(body: string, ctx: DescriptionContext): { title: string; detail?: string } | null {
  const match = /\bTRANSFER (FROM|TO) ((?:SHARE|LOAN) [A-Z0-9]{1,4})\b(.*)$/.exec(body);
  if (!match) return null;
  const [, direction, ref, rest] = match as unknown as [string, string, string, string];
  const target = ctx.accountRefs.get(ref) ?? toTitleCase(ref);
  const lead = body.slice(0, match.index);
  const detail = /PARTIALPMT/.test(rest)
    ? 'Partial loan payment'
    : /LOAN ADVANCE/.test(lead)
      ? 'Loan advance'
      : /PAYMENTS/.test(lead)
        ? 'Loan payment'
        : undefined;
  return { title: `Transfer ${direction.toLowerCase()} ${target}`, detail };
}

// ---------------------------------------------------------------------------
// Channel prefixes
// ---------------------------------------------------------------------------

type BodyKind = 'card' | 'ach' | 'transfer' | 'atm' | 'fixed';

interface Channel {
  pattern: RegExp;
  method: string;
  kind: BodyKind;
  /** For `fixed`: the whole title. */
  title?: string;
  detail?: string;
}

/** First match wins; patterns consume the prefix (and any terminal number). */
const CHANNELS: Channel[] = [
  { pattern: /^(WITHDRAWAL|DEPOSIT) ADJUSTMENT DEBIT CARD CREDIT VOUCHER /, method: 'Card', kind: 'card', detail: 'Refund' },
  { pattern: /^(RECURRING )?DEBIT CARD /, method: 'Card', kind: 'card' },
  { pattern: /^(RECURRING )?WITHDRAWAL POS #?\d+ /, method: 'Card', kind: 'card' },
  { pattern: /^(RECURRING )?WITHDRAWAL BILL PAYMENT #?\d+ /, method: 'Bill pay', kind: 'card' },
  { pattern: /^(WITHDRAWAL|DEPOSIT) ACH /, method: 'ACH', kind: 'ach' },
  { pattern: /^WITHDRAWAL AT ATM #?\d+ /, method: 'ATM', kind: 'atm' },
  { pattern: /^DEPOSIT HOME BANKING EDEPOSIT\b.*/, method: 'Deposit', kind: 'fixed', title: 'Mobile deposit' },
  { pattern: /^DEPOSIT DIVIDEND\b.*/, method: 'Interest', kind: 'fixed', title: 'Dividend' },
  { pattern: /^WITHDRAWAL COURTESY PAY FEE\b.*/, method: 'Fee', kind: 'fixed', title: 'Courtesy pay fee' },
  { pattern: /^LATE FEE\b.*/, method: 'Fee', kind: 'fixed', title: 'Late fee' },
  { pattern: /^INTEREST CHARGE\b.*/, method: 'Interest', kind: 'fixed', title: 'Interest charge' },
  { pattern: /^PAYMENT - THANK YOU\b.*/, method: 'Payment', kind: 'fixed', title: 'Payment received' },
  { pattern: /^(?=.*\bTRANSFER (FROM|TO) (SHARE|LOAN) )/, method: 'Transfer', kind: 'transfer' },
  { pattern: /^(WITHDRAWAL|DEPOSIT|PAYMENTS) HOME BANKING /, method: 'Online banking', kind: 'card' },
];

const RECURRING_PREFIX = /^RECURRING /;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

const EMPTY_DESCRIPTION_CONTEXT: DescriptionContext = { cities: new Set(), accountRefs: new Map() };

function passthrough(raw: string): ParsedDescription {
  return { title: raw, raw, recurring: false, parsed: false };
}

export function parseDescription(raw: string, ctx: DescriptionContext = EMPTY_DESCRIPTION_CONTEXT): ParsedDescription {
  const text = collapse(raw);
  // Only ALL-CAPS statement text is "bank noise"; anything a person typed is left alone.
  if (!text || /[a-z]/.test(text)) return passthrough(raw);

  const recurring = RECURRING_PREFIX.test(text);
  const check = /^DRAFT #?(\d+)$/.exec(text);
  if (check) return { title: `Check #${check[1]}`, method: 'Check', raw, recurring: false, parsed: true };

  const channel = CHANNELS.find((candidate) => candidate.pattern.test(text));
  const body = channel ? collapse(text.replace(channel.pattern, '')) : text;
  const base = { raw, recurring, parsed: true, method: channel?.method };

  if (channel?.kind === 'fixed') return { ...base, title: channel.title! };

  if (channel?.kind === 'transfer') {
    const transfer = parseTransfer(text, ctx);
    if (transfer) return { ...base, ...transfer };
  }

  if (channel?.kind === 'ach') {
    const ach = parseAchBody(body);
    if (ach) return { ...base, ...ach };
  }

  if (channel?.kind === 'atm') {
    const { city, state } = splitCardBody(`ATM ${body}`, ctx.cities);
    return { ...base, title: 'ATM withdrawal', location: [city && toTitleCase(city), state].filter(Boolean).join(', ') || undefined };
  }

  // Card-style, or an unrecognized channel: only trust the card reading when
  // the text ends in a state code or a known channel told us what it is.
  const endsWithState = US_STATES.has(body.split(' ').at(-1) ?? '') && body.includes(' ');
  if (channel || endsWithState) {
    const card = parseCardBody(body, ctx);
    if (card) return { ...base, ...card, detail: channel?.detail ?? card.detail };
  }

  // Unknown shape: just make it readable.
  return { ...base, title: toTitleCase(body) };
}

/**
 * Learns what the parser cannot know statically, from the user's own data:
 *  - cities: what sits between a delimiter (store number, street address,
 *    URL, "SQUARE PURCHASE") and the state code — or is duplicated
 *    back-to-back, the "CULVERS OF LAKESIDE LAKESIDE KS" shape;
 *  - accountRefs: credit-union transfer references ("SHARE 10", "LOAN LL")
 *    → the account they name, read from account-name suffixes like "(0S10)".
 */
export function buildDescriptionContext(descriptions: Iterable<string>, accounts: Account[] = []): DescriptionContext {
  const cities = new Set<string>();
  const plausibleCity = (tokens: string[]) =>
    tokens.length >= 1 &&
    tokens.length <= 3 &&
    tokens.join(' ').length <= 13 && // statement city field width
    tokens.every((token) => /^[A-Z][A-Z.'-]*$/.test(token) && !STREET_WORDS.has(token) && !NOT_A_PLACE.has(token) && !isUrl(token));

  for (const raw of descriptions) {
    const text = collapse(raw);
    if (!text || /[a-z]/.test(text)) continue;
    const channel = CHANNELS.find((candidate) => candidate.pattern.test(text));
    if (channel && channel.kind !== 'card') continue;
    const tokens = (channel ? text.replace(channel.pattern, '') : text).split(' ').filter((token) => !isPhone(token));
    if (tokens.length < 3 || !US_STATES.has(tokens.at(-1)!)) continue;
    tokens.pop();

    // Back-to-back duplicate: "… LAKESIDE LAKESIDE", "… MAPLE GROVES 1234 MAPLE GROVES".
    for (let size = 1; size <= 3 && size * 2 <= tokens.length; size += 1) {
      const tail = tokens.slice(-size);
      const before = tokens.slice(0, -size).filter((token) => !isStoreNumber(token)).slice(-size);
      if (plausibleCity(tail) && tail.join(' ') === before.join(' ')) cities.add(tail.join(' '));
    }

    const firstDelimiter = tokens.findIndex((token, index) => index > 0 && isDelimiter(token));
    if (firstDelimiter === -1) continue;
    const tail = cityTokensAfterDelimiters(tokens.slice(firstDelimiter));
    if (!plausibleCity(tail)) continue;
    cities.add(tail.join(' '));
  }

  const accountRefs = new Map<string, string>();
  for (const account of accounts) {
    const suffix = /\(0([SL])([A-Z0-9]{2})\)\s*$/.exec(account.name);
    if (!suffix) continue;
    const label = account.name.slice(0, suffix.index).replace(/^.*?\s[–-]\s/, '').trim();
    if (label) accountRefs.set(`${suffix[1] === 'S' ? 'SHARE' : 'LOAN'} ${suffix[2]}`, toTitleCase(label));
  }

  return { cities, accountRefs };
}
