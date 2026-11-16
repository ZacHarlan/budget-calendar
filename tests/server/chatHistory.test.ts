import { describe, expect, test } from 'vitest';
import { buildHistory, ELIDED_RESULT, KEEP_FULL_TURNS, MAX_HISTORY_CHARS, type StoredMessage } from '../../server/ai/chat/history';

const ask = (text: string): StoredMessage => ({ role: 'user', content: [{ type: 'text', text }] });
const answer = (text: string): StoredMessage => ({ role: 'assistant', content: [{ type: 'text', text }] });
const lookup = (id: string, thinking = false): StoredMessage => ({
  role: 'assistant',
  content: [
    ...(thinking ? [{ type: 'thinking' as const, thinking: 'let me look', signature: 'sig' }] : []),
    { type: 'tool_use', id, name: 'find_transactions', input: { text: 'costco' } },
  ],
});
const result = (id: string, content = '{"matched":3}'): StoredMessage => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] });
const turn = (n: number): StoredMessage[] => [ask(`question ${n}`), lookup(`call-${n}`), result(`call-${n}`), answer(`answer ${n}`)];

const roles = (messages: { role: string }[]) => messages.map((message) => message.role).join(',');

describe('buildHistory', () => {
  test('a finished conversation goes back as it was, roles alternating', () => {
    const { messages, trimmed } = buildHistory([...turn(1), ask('question 2')]);
    expect(roles(messages)).toBe('user,assistant,user,assistant,user');
    expect(trimmed).toBe(false);
  });

  test('a lookup cut off by a restart is dropped, wherever it is', () => {
    // At the end: the last reply stopped between the call and its result.
    expect(roles(buildHistory([ask('q'), lookup('lost')]).messages)).toBe('user');
    // In the middle: then the user asked again.
    const { messages } = buildHistory([ask('q1'), { role: 'assistant', content: [{ type: 'text', text: 'Looking…' }, lookup('lost').content[0]!] }, ask('q2')]);
    expect(JSON.stringify(messages)).not.toContain('tool_use');
    expect(roles(messages)).toBe('user,assistant,user');
  });

  test('a result whose call is gone is dropped too', () => {
    expect(JSON.stringify(buildHistory([ask('q'), result('orphan')]).messages)).not.toContain('orphan');
  });

  test('a question that failed and the next one are merged, so roles still alternate', () => {
    const { messages } = buildHistory([...turn(1), ask('failed question'), ask('asked again')]);
    expect(roles(messages)).toBe('user,assistant,user,assistant,user');
    expect(messages.at(-1)!.content).toHaveLength(2);
  });

  test('thinking is kept only in the question being answered', () => {
    const history = [ask('q1'), lookup('a', true), result('a'), answer('a1'), ask('q2'), lookup('b', true), result('b')];
    const sent = JSON.stringify(buildHistory(history).messages);
    expect(sent.match(/"type":"thinking"/g)).toHaveLength(1);
  });

  test(`lookups older than the last ${KEEP_FULL_TURNS} questions are shortened`, () => {
    const history = Array.from({ length: KEEP_FULL_TURNS + 2 }, (_, i) => turn(i + 1)).flat();
    const results = buildHistory(history).messages.flatMap((message) =>
      (message.content as { type: string; content?: unknown }[]).filter((block) => block.type === 'tool_result').map((block) => block.content),
    );
    expect(results.slice(0, 2)).toEqual([ELIDED_RESULT, ELIDED_RESULT]);
    expect(results.slice(2).every((content) => content === '{"matched":3}')).toBe(true);
  });

  test('a conversation too long for one request loses its oldest questions first, and says so', () => {
    const big = 'x'.repeat(MAX_HISTORY_CHARS / 3);
    const history = [ask(`first ${big}`), answer('a1'), ask(`second ${big}`), answer('a2'), ask(`third ${big}`), answer('a3'), ask('latest')];
    const { messages, trimmed } = buildHistory(history);
    expect(trimmed).toBe(true);
    expect(messages[0]!.role).toBe('user');
    expect(JSON.stringify(messages)).not.toContain('first x');
    expect(JSON.stringify(messages.at(-1))).toContain('latest');
  });
});
