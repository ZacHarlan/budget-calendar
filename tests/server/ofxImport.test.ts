import { beforeEach, describe, expect, test } from 'vitest';
import { parseOfx } from '../../server/import/ofx';
import type { OfxImportResult, OfxPreview } from '../../src/types';
import { computeDailySummaries } from '../../src/services/balance';
import { getTestBackend, resetTestBackend, simplefinUpstream, type TestBackend } from '../support/backend';
import { db } from '../support/testDb';

/** OFX 1.x (SGML): values are never closed. Invented bank, account and payees. */
const sgml = (rows: string, acct = '000123459876') => `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX>
<BANKMSGSRSV1><STMTTRNRS><STMTRS>
<CURDEF>USD
<BANKACCTFROM><BANKID>999999999<ACCTID>${acct}<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20260101<DTEND>20260331
${rows}
</BANKTRANLIST>
<LEDGERBAL><BALAMT>1234.56<DTASOF>20260331120000.000[-5:EST]</LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1>
</OFX>`;

const row = (fitId: string, date: string, amount: string, name: string, memo = '') =>
  `<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${date}120000.000[-5:EST]<TRNAMT>${amount}<FITID>${fitId}<NAME>${name}${memo ? `<MEMO>${memo}` : ''}</STMTTRN>`;

const FILE = sgml(
  [
    row('F1', '20260105', '-42.17', 'FABRIKAM MARKET #55', 'POS PURCHASE'),
    row('F2', '20260110', '2100.00', 'ACME CORP PAYROLL'),
    row('F3', '20260112', '-9.99', 'STREAMY.COM'),
  ].join('\n'),
);

describe('parseOfx', () => {
  test('OFX 1.x (SGML): each transaction, exact amounts, the bank’s ids, the calendar date, name and memo together', () => {
    const [statement] = parseOfx(FILE);
    expect(statement).toEqual({
      accountId: '000123459876',
      kind: 'bank',
      accountType: 'CHECKING',
      balance: { amountCents: 123_456, date: '2026-03-31' },
      transactions: [
        { fitId: 'F1', date: '2026-01-05', amountCents: -4_217, description: 'FABRIKAM MARKET #55 POS PURCHASE' },
        { fitId: 'F2', date: '2026-01-10', amountCents: 210_000, description: 'ACME CORP PAYROLL' },
        { fitId: 'F3', date: '2026-01-12', amountCents: -999, description: 'STREAMY.COM' },
      ],
    });
  });

  test('OFX 2.x (XML) and card statements, entities decoded', () => {
    const xml = `<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS>
      <CCACCTFROM><ACCTID>4111000011112222</ACCTID></CCACCTFROM><BANKTRANLIST>
      <STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20260201</DTPOSTED><TRNAMT>-18.50</TRNAMT><FITID>C1</FITID><NAME>BARNES &amp; CO</NAME></STMTTRN>
      </BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;
    expect(parseOfx(xml)).toEqual([
      { accountId: '4111000011112222', kind: 'card', transactions: [{ fitId: 'C1', date: '2026-02-01', amountCents: -1_850, description: 'BARNES & CO' }] },
    ]);
  });

  test('not an OFX file, or one with nothing in it, is refused plainly', () => {
    expect(() => parseOfx('Date,Amount\n2026-01-01,5')).toThrow(/isn't an OFX file/);
    expect(() => parseOfx('<OFX></OFX>')).toThrow(/no statements/);
  });
});

describe('importing OFX history', () => {
  let backend: TestBackend;
  let checking: number;
  let card: number;
  const post = async <T>(path: string, body: unknown) => {
    const response = await backend.app.fetch(
      new Request(`http://localhost/api/import/ofx/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    );
    return { status: response.status, body: (await response.json()) as T };
  };

  beforeEach(async () => {
    await resetTestBackend();
    backend = await getTestBackend();
    checking = await backend.repos.createAccount({ name: 'Northwind Bank – CHECKING (9876)', startingBalanceCents: 500_000, startingBalanceDate: '2026-09-01', simplefinId: 'ACT-1', createdAt: '' });
    card = await backend.repos.createAccount({ name: 'Acme Card', kind: 'debt', startingBalanceCents: -20_000, startingBalanceDate: '2026-09-01', simplefinId: 'ACT-2', createdAt: '' });
    // The bank sync already brought in the paycheck, posted a day later, under its own id.
    await backend.repos.createTransaction({ accountId: checking, date: '2026-01-11', description: 'ACH DEPOSIT ACME CORP PAYROLL', amountCents: 210_000, source: 'simplefin', importHash: 'simplefin:TX-9', createdAt: '' });
  });

  test('preview: nothing written; the account it overlaps is suggested; new vs already there, for every account', async () => {
    const { body } = await post<OfxPreview>('preview', { text: FILE });
    const [statement] = body.statements;
    expect(statement).toMatchObject({ index: 0, accountHint: '…9876', kind: 'bank', transactionCount: 3, from: '2026-01-05', to: '2026-01-12', suggestedAccountId: checking });
    expect(statement!.byAccount[checking]).toEqual({ newCount: 2, duplicateCount: 1 });
    expect(statement!.byAccount[card]).toEqual({ newCount: 3, duplicateCount: 0 });
    expect(JSON.stringify(body)).not.toContain('000123459876'); // the whole account number never leaves the server
    expect(await db.transactions.count()).toBe(1);
  });

  test('import adds only what is new — and the same file, or an overlapping one, adds nothing twice', async () => {
    const first = await post<OfxImportResult>('commit', { text: FILE, choices: { 0: checking } });
    expect(first.body.accounts).toEqual([{ accountId: checking, accountName: 'Northwind Bank – CHECKING (9876)', imported: 2, duplicates: 1 }]);
    const rows = (await db.transactions.toArray()).filter((tx) => tx.source === 'import');
    expect(rows.map((tx) => [tx.date, tx.amountCents, tx.importHash])).toEqual([
      ['2026-01-05', -4_217, 'ofx:F1'],
      ['2026-01-12', -999, 'ofx:F3'],
    ]);

    expect((await post<OfxImportResult>('commit', { text: FILE, choices: { 0: checking } })).body.accounts[0]).toMatchObject({ imported: 0, duplicates: 3 });
    const overlapping = sgml([row('F3', '20260112', '-9.99', 'STREAMY.COM'), row('F4', '20260201', '-15.00', 'CORNER CAFE')].join('\n'));
    expect((await post<OfxImportResult>('commit', { text: overlapping, choices: { 0: checking } })).body.accounts[0]).toMatchObject({ imported: 1, duplicates: 1 });
  });

  test("history before the bank's balance date leaves today's balance alone", async () => {
    const before = await backend.repos.listAccounts();
    await post('commit', { text: FILE, choices: { 0: checking } });
    expect(await backend.repos.listAccounts()).toEqual(before);
  });

  test('a statement left unassigned is skipped; a file that is not OFX says so', async () => {
    expect((await post<OfxImportResult>('commit', { text: FILE, choices: { 0: null } })).body.accounts).toEqual([]);
    expect(await post('preview', { text: 'Date,Amount\n2026-01-01,5' })).toMatchObject({ status: 400, body: { message: expect.stringContaining("isn't an OFX file") } });
  });

  test('each import is a batch that can be undone — one or several — without touching synced rows', async () => {
    await post('commit', { text: FILE, choices: { 0: checking }, fileName: 'jan.ofx' });
    await post('commit', { text: FILE, choices: { 0: card }, fileName: 'jan.ofx' }); // the flub: the same file into the wrong account
    const list = async () => ((await (await backend.app.fetch(new Request('http://localhost/api/import/batches'))).json()) as { batches: { id: number; accountId: number; count: number; fileName?: string; firstDate: string; lastDate: string }[] }).batches;
    const batches = await list();
    expect(batches.map((batch) => [batch.accountId, batch.count, batch.fileName])).toEqual([
      [card, 3, 'jan.ofx'],
      [checking, 2, 'jan.ofx'],
    ]);
    expect(batches[0]).toMatchObject({ firstDate: '2026-01-05', lastDate: '2026-01-12' });

    expect((await post('../batches/remove', { ids: [batches[0]!.id] })).body).toEqual({ removed: 3 });
    expect((await db.transactions.toArray()).filter((tx) => tx.accountId === card)).toEqual([]);
    expect((await post('../batches/remove', { ids: [batches[1]!.id] })).body).toEqual({ removed: 2 });
    // The synced paycheck is still there; nothing imported is.
    expect((await db.transactions.toArray()).map((tx) => tx.source)).toEqual(['simplefin']);
    expect(await list()).toEqual([]);
    // Undone, the file can be imported again.
    expect((await post<OfxImportResult>('commit', { text: FILE, choices: { 0: checking } })).body.accounts[0]).toMatchObject({ imported: 2 });
  });
});


describe('an OFX file can make its own account (decision 2026-10-17)', () => {
  let backend: TestBackend;
  const post = async <T>(path: string, body: unknown) => {
    const response = await backend.app.fetch(
      new Request(`http://localhost/api/import/ofx/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    );
    return { status: response.status, body: (await response.json()) as T };
  };
  /** The same statement, from a bank that names itself. */
  const NAMED = FILE.replace('<OFX>', '<OFX>\n<SIGNONMSGSRSV1><SONRS><FI><ORG>Fabrikam Credit Union<FID>4242</FI></SONRS></SIGNONMSGSRSV1>');
  const rows = parseOfx(FILE)[0]!.transactions;
  const noon = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 1000;

  beforeEach(async () => {
    await resetTestBackend();
    backend = await getTestBackend();
  });

  test('with no account to put it in, the preview offers one named and typed from the file', async () => {
    const { body } = await post<OfxPreview>('preview', { text: NAMED });
    expect(body.statements[0]).toMatchObject({ suggestedAccountId: null, newAccount: { name: 'Fabrikam Credit Union – Checking (9876)', kind: 'deposit' } });
    const card = `<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CCACCTFROM><ACCTID>4111000011112222</ACCTID></CCACCTFROM><BANKTRANLIST>
      <STMTTRN><DTPOSTED>20260201</DTPOSTED><TRNAMT>-18.50</TRNAMT><FITID>C1</FITID><NAME>CORNER CAFE</NAME></STMTTRN></BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;
    expect((await post<OfxPreview>('preview', { text: card })).body.statements[0]!.newAccount).toEqual({ name: 'Credit card (2222)', kind: 'debt' });
  });

  test('"New account": made from the file and anchored on its ledger balance — the running balance on that date is the bank’s', async () => {
    const { status, body } = await post<OfxImportResult>('commit', { text: NAMED, fileName: 'jan-mar.qfx', choices: { 0: 'new' } });
    expect(status).toBe(200);
    expect(body.accounts).toEqual([{ accountId: expect.any(Number), accountName: 'Fabrikam Credit Union – Checking (9876)', imported: rows.length, duplicates: 0, created: true }]);
    const id = body.accounts[0]!.accountId;
    const [account] = await backend.repos.listAccounts();
    expect(account).toMatchObject({ id, kind: 'deposit', kindSource: 'inferred', startingBalanceCents: 123_456, startingBalanceDate: '2026-03-31' });

    const transactions = await backend.repos.listTransactionsThrough('2026-03-31', [id]);
    const days = computeDailySummaries({ accounts: [account!], transactions, occurrences: [], rangeStart: '2025-12-31', rangeEnd: '2026-03-31' });
    expect(days.get('2026-03-31')!.endBalanceCents).toBe(123_456);
    // Before its first row, the balance is the bank's minus everything since.
    expect(days.get('2025-12-31')!.endBalanceCents).toBe(123_456 - rows.reduce((sum, row) => sum + row.amountCents, 0));

    // The same file again: it's recognised, and nothing is added.
    const again = await post<OfxPreview>('preview', { text: NAMED });
    expect(again.body.statements[0]!.suggestedAccountId).toBe(id);
    expect((await post<OfxImportResult>('commit', { text: NAMED, choices: { 0: id } })).body.accounts[0]).toMatchObject({ imported: 0, duplicates: rows.length });
    expect(await backend.repos.listTransactionsThrough('2026-12-31', [id])).toHaveLength(rows.length);
  });

  test('a bank sync linked to it later adds only what is new — nothing counted twice', async () => {
    const { body } = await post<OfxImportResult>('commit', { text: NAMED, choices: { 0: 'new' } });
    const id = body.accounts[0]!.accountId;
    simplefinUpstream.handler = async () =>
      Response.json({
        errlist: [],
        accounts: [
          {
            id: 'ACT-FAB', name: 'Checking', org: { name: 'Fabrikam Credit Union' }, balance: '1300.00', 'balance-date': noon('2026-04-02'),
            transactions: [
              // The file's first two rows as the bank reports them: its own ids, a day off.
              { id: 'B1', posted: noon('2026-01-06'), amount: (rows[0]!.amountCents / 100).toFixed(2), description: 'FABRIKAM MARKET 55' },
              { id: 'B2', posted: noon('2026-01-09'), amount: (rows[1]!.amountCents / 100).toFixed(2), description: 'ACME CORP PAYROLL' },
              { id: 'B9', posted: noon('2026-04-01'), amount: '65.44', description: 'MOBILE DEPOSIT' },
            ],
          },
        ],
      });
    await backend.bankSync.fetchPreview(new URLSearchParams());
    await backend.bankSync.syncFetched({ 'ACT-FAB': { kind: 'link', accountId: id } });
    const after = await backend.repos.listTransactionsThrough('2026-12-31', [id]);
    expect(after).toHaveLength(rows.length + 1);
    expect(after.filter((tx) => tx.amountCents === 6_544)).toHaveLength(1);
    // From now on the bank's balance anchors it.
    expect((await backend.repos.listAccounts())[0]).toMatchObject({ simplefinId: 'ACT-FAB', startingBalanceCents: 130_000, startingBalanceDate: '2026-04-02' });
  });
});
