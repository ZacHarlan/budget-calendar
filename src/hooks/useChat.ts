import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatConfig, ChatConversation, ChatConversationSummary } from '../types';
import { askChat, createChat, deleteChat, getChat, getChatConfig, getChatSuggestions, listChats } from '../services/dataService';

/** How often an answer being written is checked on — the local server, never the model. */
const CHAT_POLL_MS = 1_000;

const messageOf = (caught: unknown, fallback: string) => (caught instanceof Error ? caught.message : fallback);

/** What an empty chat offers when the app can't work out questions from the data. */
const FALLBACK_QUESTIONS = ['How much did I spend on groceries last month?', 'What bills are due in the next two weeks?', 'What is safe to spend until my next paycheck?'];

/**
 * The finance chat: the conversation list, the open conversation, and asking.
 * Opens on the most recent conversation. A question starts a reply on the
 * server; while it is being written the conversation is re-read every
 * second, and nothing is polled otherwise.
 */
export function useChat(): {
  conversations: ChatConversationSummary[];
  /** The open conversation; null for a new one (created by its first question). */
  active: ChatConversation | null;
  loading: boolean;
  error: string | null;
  open: (id: number) => void;
  startNew: () => void;
  /** Resolves true once the question is accepted. */
  ask: (text: string) => Promise<boolean>;
  remove: (id: number) => Promise<void>;
  /** Three questions for an empty chat, from the user's own data (worked out by the app, never the model). */
  suggestions: string[];
} {
  const [conversations, setConversations] = useState<ChatConversationSummary[]>([]);
  const [active, setActive] = useState<ChatConversation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  /** Which conversation the user is looking at: a late answer for another one is ignored. */
  const wanted = useRef<number | null>(null);

  const refreshList = useCallback(async () => {
    try {
      setConversations(await listChats());
    } catch (caught) {
      setError(messageOf(caught, 'Could not load your conversations.'));
    }
  }, []);

  const open = useCallback((id: number) => {
    wanted.current = id;
    setError(null);
    getChat(id).then(
      (chat) => wanted.current === id && setActive(chat),
      (caught: unknown) => wanted.current === id && setError(messageOf(caught, 'Could not open that conversation.')),
    );
  }, []);

  useEffect(() => {
    let alive = true;
    getChatSuggestions().then(
      (questions) => alive && setSuggestions(questions),
      () => alive && setSuggestions(FALLBACK_QUESTIONS),
    );
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    listChats()
      .then((list) => {
        if (!alive) return;
        setConversations(list);
        if (list[0] && wanted.current === null) open(list[0].id);
      })
      .catch((caught: unknown) => alive && setError(messageOf(caught, 'Could not load your conversations.')))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [open]);

  // While an answer is being written, follow it; when it lands, the list's order and titles change too.
  const running = active?.status === 'running' ? active.id : null;
  useEffect(() => {
    if (running === null) return undefined;
    const timer = setTimeout(() => {
      getChat(running).then(
        (chat) => {
          if (wanted.current !== running) return;
          setActive(chat);
          if (chat.status !== 'running') void refreshList();
        },
        (caught: unknown) => setError(messageOf(caught, 'Lost track of the answer. Reopen the conversation.')),
      );
    }, CHAT_POLL_MS);
    return () => clearTimeout(timer);
  }, [running, active, refreshList]);

  const startNew = useCallback(() => {
    wanted.current = null;
    setActive(null);
    setError(null);
  }, []);

  const ask = useCallback(
    async (text: string) => {
      setError(null);
      try {
        const id = active?.id ?? (await createChat()).id;
        wanted.current = id;
        setActive(await askChat(id, text));
        void refreshList();
        return true;
      } catch (caught) {
        setError(messageOf(caught, 'Could not send that.'));
        return false;
      }
    },
    [active, refreshList],
  );

  const remove = useCallback(
    async (id: number) => {
      setError(null);
      try {
        await deleteChat(id);
        if (wanted.current === id) {
          wanted.current = null;
          setActive(null);
        }
        await refreshList();
      } catch (caught) {
        setError(messageOf(caught, 'Could not delete that conversation.'));
      }
    },
    [refreshList],
  );

  return { conversations, active, loading, error, open, startNew, ask, remove, suggestions };
}

/**
 * What the Settings form shows beside the chat's instructions: the app's own
 * built-in instructions (always first) and how long the user's may be.
 */
export function useChatConfig(): { builtInPrompt: string | null; maxLength: number } {
  const [config, setConfig] = useState<ChatConfig | null>(null);
  useEffect(() => {
    let alive = true;
    getChatConfig().then(
      (next) => alive && setConfig(next),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);
  return { builtInPrompt: config?.builtInPrompt ?? null, maxLength: config?.maxInstructionsLength ?? 16_000 };
}
