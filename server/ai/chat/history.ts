import type Anthropic from '@anthropic-ai/sdk';

/** A stored chat message: the content blocks exactly as sent or received. */
export interface StoredMessage {
  role: 'user' | 'assistant';
  content: Anthropic.ContentBlockParam[];
}

/** Lookups from the last few questions are kept whole; older ones are shortened (they can be looked up again). */
export const KEEP_FULL_TURNS = 4;
/** Roughly 150k tokens: the most history sent with one question. The oldest questions go first. */
export const MAX_HISTORY_CHARS = 600_000;

export const ELIDED_RESULT = 'Earlier lookup result, shortened to save space. Call the tool again if you need it.';

const isToolResultOnly = (message: StoredMessage) => message.role === 'user' && message.content.every((block) => block.type === 'tool_result');

/**
 * The conversation as the model is sent it: valid for the Messages API and
 * within budget. A "turn" is one question from the user and everything up to
 * the next question (the model's lookups, their results, its answer).
 *
 *  - An answer interrupted mid-lookup (a crash, a restart) leaves a tool call
 *    with no result: that dangling call is dropped.
 *  - Thinking from finished turns is dropped (the model does not need it);
 *    the current turn keeps it, as tool use with thinking requires.
 *  - Tool results older than the last few turns are shortened.
 *  - When still too long, the oldest turns are left out and `trimmed` says so.
 *  - Consecutive messages from the same side (a question that failed, then
 *    another) are merged, so roles alternate.
 */
export function buildHistory(stored: StoredMessage[]): { messages: Anthropic.MessageParam[]; trimmed: boolean } {
  const messages = pairToolCalls(stored);

  const turns: StoredMessage[][] = [];
  for (const message of messages) {
    if (message.role === 'user' && !isToolResultOnly(message)) turns.push([message]);
    else if (turns.length > 0) turns.at(-1)!.push(message);
    // Anything before the first question is not a conversation; skip it.
  }

  const shaped = turns.map((turn, index) => {
    const age = turns.length - 1 - index;
    return turn.map((message): StoredMessage => {
      if (age === 0) return message;
      const content = message.content
        .filter((block) => block.type !== 'thinking' && block.type !== 'redacted_thinking')
        .map((block) => (age >= KEEP_FULL_TURNS && block.type === 'tool_result' ? { ...block, content: ELIDED_RESULT } : block));
      return { ...message, content };
    });
  });

  let trimmed = false;
  const size = (list: StoredMessage[][]) => list.reduce((sum, turn) => sum + JSON.stringify(turn).length, 0);
  while (shaped.length > 1 && size(shaped) > MAX_HISTORY_CHARS) {
    shaped.shift();
    trimmed = true;
  }

  const merged: Anthropic.MessageParam[] = [];
  for (const message of shaped.flat()) {
    if (message.content.length === 0) continue;
    const previous = merged.at(-1);
    if (previous && previous.role === message.role) {
      previous.content = [...(previous.content as Anthropic.ContentBlockParam[]), ...message.content];
    } else {
      merged.push({ role: message.role, content: [...message.content] });
    }
  }
  return { messages: merged, trimmed };
}

/**
 * Every tool call keeps its result and every result its call. A call left
 * without a result (the app stopped mid-lookup) loses the call — and that
 * message's thinking, which belonged to it; a result whose call is gone is
 * dropped too.
 */
function pairToolCalls(stored: StoredMessage[]): StoredMessage[] {
  const out: StoredMessage[] = [];
  for (let i = 0; i < stored.length; i += 1) {
    const message = stored[i]!;
    if (message.role === 'assistant') {
      const calls = message.content.filter((block): block is Anthropic.ToolUseBlockParam => block.type === 'tool_use');
      if (calls.length === 0) {
        out.push(message);
        continue;
      }
      const next = stored[i + 1];
      const answered = new Set(
        next && isToolResultOnly(next) ? next.content.map((block) => (block as Anthropic.ToolResultBlockParam).tool_use_id) : [],
      );
      if (calls.every((call) => answered.has(call.id))) {
        out.push(message);
        continue;
      }
      const kept = message.content.filter((block) => block.type === 'text');
      if (kept.length > 0) out.push({ ...message, content: kept });
      continue;
    }
    if (isToolResultOnly(message)) {
      const previous = out.at(-1);
      const asked = new Set(
        previous?.role === 'assistant' ? previous.content.flatMap((block) => (block.type === 'tool_use' ? [block.id] : [])) : [],
      );
      if (message.content.every((block) => asked.has((block as Anthropic.ToolResultBlockParam).tool_use_id))) out.push(message);
      continue;
    }
    out.push(message);
  }
  return out;
}
