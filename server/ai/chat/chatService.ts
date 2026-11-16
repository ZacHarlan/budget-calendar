import type Anthropic from '@anthropic-ai/sdk';
import type { AiUsage, CalMood, ChatConfig, ChatConversation, ChatConversationSummary, ChatMessageView, ChatStep, ISODate, Receipt } from '../../../src/types';
import { MAX_CHAT_INSTRUCTIONS, modelDisplayName } from '../../../src/services/aiModels';
import { calOf } from '../../../src/services/cal';
import { addDaysISO, todayISO } from '../../../src/services/dateUtils';
import type { Db } from '../../db/client';
import type { Repos } from '../../repos';
import { AiError, type AiClient } from '../client';
import type { AiProvider } from '../models';
import { buildHistory, type StoredMessage } from './history';
import { parseMood, settleMood } from './mood';
import { BUILT_IN_PROMPT, snapshot, withInstructions } from './prompt';
import { suggestQuestions } from './suggestions';
import { type ChatData, createToolbox, lookupLabel } from './tools';

/** Lookup rounds per reply; after that the model must answer with what it has. Bounds what one question can cost. */
export const MAX_LOOKUP_ROUNDS = 8;
const MAX_TOKENS = 16_000;
const NEW_CHAT = 'New chat';

interface ChatDeps {
  db: Db;
  repos: Repos;
  ai: AiProvider;
  /** Injectable for tests; the local date otherwise. */
  today?: () => ISODate;
}

interface ConversationRow {
  id: number;
  title: string;
  status: ChatConversationSummary['status'];
  updated_at: string;
  progress: string | null;
  step: ChatStep | null;
  lookup_names: string[] | null;
  error: string | null;
}

interface MessageRow {
  id: number;
  role: 'user' | 'assistant';
  content: Anthropic.ContentBlockParam[];
  model: string | null;
  mood: CalMood | null;
  created_at: string;
}

const UTC = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const CONVERSATION_COLUMNS = `id, title, status, ${UTC('updated_at')} AS updated_at, progress, step, lookup_names, error`;

/** The first words of the first question, as the conversation's name — no model call spent on a title. */
export function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= 60) return line;
  const cut = line.slice(0, 60);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 30 ? cut.lastIndexOf(' ') : 60)}…`;
}

const summaryOf = (row: ConversationRow): ChatConversationSummary => ({ id: row.id, title: row.title, updatedAt: row.updated_at, status: row.status });

/**
 * What the chat shows: each question, and one answer per question — the
 * text the model wrote across its lookup rounds (its mood tags taken out),
 * with what it looked up and how its news felt. Tool results are for the
 * model only.
 */
export function toViews(rows: MessageRow[]): ChatMessageView[] {
  const views: ChatMessageView[] = [];
  let answer: ChatMessageView | null = null;
  for (const row of rows) {
    const texts = row.content.flatMap((block) => {
      const text = block.type === 'text' ? parseMood(block.text).text : '';
      return text ? [text] : [];
    });
    if (row.role === 'user') {
      if (row.content.every((block) => block.type === 'tool_result')) continue;
      answer = null;
      views.push({ id: row.id, role: 'user', text: texts.join('\n\n'), createdAt: row.created_at });
      continue;
    }
    const lookups = row.content.flatMap((block) => (block.type === 'tool_use' ? [lookupLabel(block.name, block.input)] : []));
    if (!answer) {
      answer = { id: row.id, role: 'assistant', text: '', createdAt: row.created_at };
      views.push(answer);
    }
    if (texts.length > 0) answer.text = [answer.text, ...texts].filter(Boolean).join('\n\n');
    if (lookups.length > 0) answer.lookups = [...(answer.lookups ?? []), ...lookups];
    if (row.model) answer.modelName = modelDisplayName(row.model);
    if (row.mood) answer.mood = row.mood;
  }
  return views;
}

export type ChatService = ReturnType<typeof createChatService>;

/**
 * The finance chat: conversations kept in Postgres, answered by Claude with
 * lookups that run here (see tools.ts). A reply is worked on in the
 * background — the browser polls the conversation while `status` is
 * 'running' — one at a time per conversation, and every model call is a
 * question the user explicitly asked.
 */
export function createChatService({ db, repos, ai, today = todayISO }: ChatDeps) {
  const running = new Map<number, Promise<void>>();

  async function conversationRow(id: number): Promise<ConversationRow> {
    const { rows } = await db.query<ConversationRow>(`SELECT ${CONVERSATION_COLUMNS} FROM chat_conversations WHERE id = $1`, [id]);
    if (!rows[0]) throw new AiError('not-found', 'That conversation no longer exists.');
    return rows[0];
  }

  async function messageRows(id: number): Promise<MessageRow[]> {
    const { rows } = await db.query<MessageRow>(
      `SELECT id, role, content, model, mood, ${UTC('created_at')} AS created_at FROM chat_messages WHERE conversation_id = $1 ORDER BY id`,
      [id],
    );
    return rows;
  }

  const addMessage = async (id: number, role: 'user' | 'assistant', content: Anthropic.ContentBlockParam[], model?: string, usage?: AiUsage): Promise<number> => {
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO chat_messages (conversation_id, role, content, model, usage) VALUES ($1, $2, $3::text::jsonb, $4, $5::text::jsonb) RETURNING id`,
      [id, role, JSON.stringify(content), model ?? null, usage ? JSON.stringify(usage) : null],
    );
    return rows[0]!.id;
  };

  /** The caption (read out as it changes), and the same for the picture: the step and the lookups running in it. */
  const setProgress = (id: number, progress: string, step: ChatStep, lookups: string[] | null = null) =>
    db.query('UPDATE chat_conversations SET progress = $2, step = $3, lookup_names = $4 WHERE id = $1', [id, progress.slice(0, 300), step, lookups]);

  async function load(): Promise<ChatData> {
    const day = today();
    const [accounts, transactions, rules, exceptions, settings, receipts] = await Promise.all([
      repos.listAccounts(),
      // History, and anything already on the books ahead of today.
      repos.listTransactionsThrough(addDaysISO(day, 400)),
      repos.listRules(),
      repos.listExceptions(),
      repos.getSettings(),
      db.query<{ date: string | null; merchant: string | null; items: Receipt['items'] }>(
        `SELECT receipt_date::text AS date, merchant, items FROM receipts WHERE status = 'read' AND NOT hidden`,
      ),
    ]);
    return {
      today: day,
      accounts,
      transactions,
      rules,
      exceptions,
      settings,
      receipts: receipts.rows.map((row) => ({ status: 'read' as const, items: row.items, ...(row.date && { date: row.date }), ...(row.merchant && { merchant: row.merchant }) })),
    };
  }

  async function reply(id: number, client: { model: string; converse: NonNullable<AiClient['converse']> }): Promise<void> {
    try {
      // One load per reply: every lookup in it sees the same data.
      const data = await load();
      const toolbox = createToolbox(data);
      const system = `${withInstructions(data.settings.chatInstructions, calOf(data.settings))}\n\n${snapshot(data)}`;
      // The latest mood tag the model wrote in this reply.
      let said: CalMood | null = null;
      for (let round = 0; ; round += 1) {
        const { messages, trimmed } = buildHistory((await messageRows(id)).map(({ role, content }): StoredMessage => ({ role, content })));
        const lastRound = round >= MAX_LOOKUP_ROUNDS;
        const response = await client.converse({
          system: trimmed ? `${system}\n\nThe oldest part of this conversation was left out to stay within limits.` : system,
          messages,
          tools: toolbox.tools,
          toolChoice: lastRound ? 'none' : 'auto',
          maxTokens: MAX_TOKENS,
          effort: 'medium',
        });
        if (response.stopReason === 'refusal') throw new AiError('refusal', 'The model declined to answer that.');
        const content = response.content as Anthropic.ContentBlockParam[];
        const messageId = await addMessage(id, 'assistant', content, client.model, response.usage);
        for (const block of content) if (block.type === 'text') said = parseMood(block.text).mood ?? said;

        const calls = content.filter((block): block is Anthropic.ToolUseBlockParam => block.type === 'tool_use');
        if (calls.length === 0 || lastRound) {
          // The hidden mood tag alone is no answer.
          if (!content.some((block) => block.type === 'text' && parseMood(block.text).text)) {
            throw new AiError(
              'empty',
              response.stopReason === 'max_tokens' ? 'The reply ran out of room. Try asking for less at once.' : 'The model gave no answer. Try asking again.',
            );
          }
          await db.query('UPDATE chat_messages SET mood = $2 WHERE id = $1', [messageId, settleMood(said, toolbox.concerns())]);
          break;
        }
        await setProgress(
          id,
          `${calls.map((call) => lookupLabel(call.name, call.input)).join(' · ')}…`,
          'lookup',
          calls.map((call) => call.name),
        );
        const results: Anthropic.ToolResultBlockParam[] = calls.map((call) => {
          const outcome = toolbox.run(call.name, call.input);
          return { type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(outcome.result), ...(outcome.isError && { is_error: true }) };
        });
        await addMessage(id, 'user', results);
        // The badges stay up while what the lookups found is read.
        await setProgress(
          id,
          'Reading what it found…',
          'reading',
          calls.map((call) => call.name),
        );
      }
      await db.query(
        `UPDATE chat_conversations SET status = 'idle', progress = NULL, step = NULL, lookup_names = NULL, error = NULL, updated_at = now(), activity = nextval('chat_activity') WHERE id = $1`,
        [id],
      );
    } catch (error) {
      // AiError messages are written for the user; anything else is not trusted to be safe to show.
      const message = error instanceof AiError ? error.message : 'The chat hit an unexpected error. Try asking again.';
      await db
        .query(
          `UPDATE chat_conversations SET status = 'error', progress = NULL, step = NULL, lookup_names = NULL, error = $2, updated_at = now(), activity = nextval('chat_activity') WHERE id = $1`,
          [id, message],
        )
        .catch(() => undefined);
    }
  }

  return {
    async list(): Promise<ChatConversationSummary[]> {
      const { rows } = await db.query<ConversationRow>(`SELECT ${CONVERSATION_COLUMNS} FROM chat_conversations ORDER BY activity DESC LIMIT 200`);
      return rows.map(summaryOf);
    },

    async get(id: number): Promise<ChatConversation> {
      const row = await conversationRow(id);
      return {
        ...summaryOf(row),
        messages: toViews(await messageRows(id)),
        ...(row.progress && { progress: row.progress }),
        ...(row.step && { step: row.step }),
        ...(row.lookup_names && row.lookup_names.length > 0 && { lookupNames: row.lookup_names }),
        ...(row.error && { error: row.error }),
      };
    },

    async create(): Promise<ChatConversation> {
      const { rows } = await db.query<{ id: number }>('INSERT INTO chat_conversations (title) VALUES ($1) RETURNING id', [NEW_CHAT]);
      return this.get(rows[0]!.id);
    },

    async remove(id: number): Promise<void> {
      if (running.has(id)) throw new AiError('busy', 'Wait for the reply to finish before deleting this conversation.');
      await conversationRow(id);
      await db.query('DELETE FROM chat_conversations WHERE id = $1', [id]);
    },

    /** Three questions for an empty chat, from the user's own data — worked out here, never by the model. */
    async suggestions(): Promise<string[]> {
      return suggestQuestions(await load());
    },

    /** What Settings shows beside the user's chat instructions (which it reads with the other settings). */
    config(): ChatConfig {
      return { builtInPrompt: BUILT_IN_PROMPT, maxInstructionsLength: MAX_CHAT_INSTRUCTIONS };
    },

    /** Adds the question and starts the reply in the background; returns the conversation as it stands. */
    async send(id: number, text: string): Promise<ChatConversation> {
      const row = await conversationRow(id);
      if (running.has(id) || row.status === 'running') throw new AiError('busy', 'A reply is still being written. Wait for it, then ask again.');
      const client = await ai.client();
      if (!client) throw new AiError('not-configured', ai.notConnected);
      if (!client.converse) throw new AiError('unsupported', 'This AI client cannot chat.');
      const chatModel = { model: client.model, converse: client.converse.bind(client) };

      await addMessage(id, 'user', [{ type: 'text', text }]);
      await db.query(
        `UPDATE chat_conversations SET status = 'running', progress = 'Thinking…', step = 'thinking', lookup_names = NULL, error = NULL, updated_at = now(), activity = nextval('chat_activity'),
           title = CASE WHEN title = $2 THEN $3 ELSE title END WHERE id = $1`,
        [id, NEW_CHAT, titleFrom(text)],
      );
      const work = reply(id, chatModel).finally(() => running.delete(id));
      running.set(id, work);
      return this.get(id);
    },

    /** Replies cut off by a restart are marked, so they don't look like they're still coming. */
    async failInterrupted(): Promise<void> {
      await db.query(
        `UPDATE chat_conversations SET status = 'error', progress = NULL, step = NULL, lookup_names = NULL,
           error = 'The app stopped while this reply was being written. Ask again.' WHERE status = 'running'`,
      );
    },

    /** Resolves when no reply is being worked on (tests, shutdown). */
    async whenIdle(): Promise<void> {
      while (running.size > 0) await Promise.allSettled([...running.values()]);
    },
  };
}
