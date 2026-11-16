import type { CalMood } from '../../../src/types';

/**
 * A reply's mood (Cal's picture): the model starts its answer with a hidden
 * tag, `<mood>pleased</mood>`, which never reaches the user. A missing or
 * unknown tag is neutral — and the app, not the model, has the last word:
 * "pleased" becomes "calm" when that reply's own lookups found an overdraft
 * ahead, an overdue bill or a budget over.
 */
const MOODS: readonly CalMood[] = ['pleased', 'neutral', 'calm', 'concerned'];
const TAG = /<mood>\s*([a-z]*)\s*<\/mood>[ \t]*\n?/gi;

/** What lookups can find that good news must not smile over. */
export type Concern = 'overdraft' | 'overdue' | 'budget-over';

/** The text without its mood tags, and the first tag's mood (null when there's none or it isn't one). */
export function parseMood(text: string): { text: string; mood: CalMood | null } {
  const first = new RegExp(TAG.source, 'i').exec(text)?.[1]?.toLowerCase();
  return { text: text.replace(TAG, '').trim(), mood: MOODS.includes(first as CalMood) ? (first as CalMood) : null };
}

export function settleMood(mood: CalMood | null, concerns: ReadonlySet<Concern>): CalMood {
  const said = mood ?? 'neutral';
  return said === 'pleased' && concerns.size > 0 ? 'calm' : said;
}
