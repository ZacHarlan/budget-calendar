import { formatCentsAbs } from '../../src/services/money';
import type { DemoReceipt } from './demoData';

/**
 * A picture of a demo receipt: a strip of paper in a monospace font, drawn
 * as SVG (no image tools needed, and it stays crisp at any size). Everything
 * on it comes from the made-up dataset and is escaped as text — the image
 * route also serves it with a policy that runs nothing.
 */

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const WIDTH = 34; // characters per line
const pad = (left: string, right: string) => `${left.slice(0, WIDTH - right.length - 1).padEnd(WIDTH - right.length, ' ')}${right}`;
const center = (text: string) => text.padStart(Math.floor((WIDTH + text.length) / 2), ' ');

export function receiptSvg(receipt: DemoReceipt): string {
  const [year, month, day] = receipt.date.split('-');
  const lines = [
    center(receipt.merchant.toUpperCase()),
    center(receipt.address),
    '',
    pad(`${month}/${day}/${year}`, `${11 + (receipt.totalCents % 9)}:${String(receipt.totalCents % 60).padStart(2, '0')}`),
    '-'.repeat(WIDTH),
    ...receipt.items.map((item) => pad(item.description, formatCentsAbs(item.amountCents).replace('$', ''))),
    '-'.repeat(WIDTH),
    pad('SUBTOTAL', formatCentsAbs(receipt.subtotalCents).replace('$', '')),
    pad('TAX', formatCentsAbs(receipt.taxCents).replace('$', '')),
    pad('TOTAL', formatCentsAbs(receipt.totalCents)),
    '',
    pad('DEBIT', formatCentsAbs(receipt.totalCents).replace('$', '')),
    '',
    center('THANK YOU FOR SHOPPING!'),
    center('DEMO DATA - NOT A REAL RECEIPT'),
  ];
  const lineHeight = 18;
  const height = lines.length * lineHeight + 40;
  const text = lines
    .map((line, i) => `<text x="16" y="${30 + i * lineHeight}" xml:space="preserve">${escapeXml(line)}</text>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="${height}" viewBox="0 0 320 ${height}">`
    + `<rect width="320" height="${height}" fill="#fbfaf6"/>`
    + `<g font-family="ui-monospace, Menlo, Consolas, monospace" font-size="13" fill="#1f2937">${text}</g></svg>`;
}
