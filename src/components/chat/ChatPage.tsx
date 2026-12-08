import { useEffect, useRef, useState } from 'react';
import type { ChatMessageView } from '../../types';
import { type ShownPicture, useCal, useCalPortrait, useReveal } from '../../hooks/useCal';
import { useChat } from '../../hooks/useChat';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { PrimaryButton, SecondaryButton } from '../ui/formControls';
import { CalFace, CalPortrait } from './CalPortrait';
import { ChatMarkdown } from './ChatMarkdown';

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/**
 * Ask about your own money. Answers come from the AI service set up in
 * Settings, which looks figures up in your data (the app computes them)
 * rather than guessing. Your own instructions for it live in Settings › Chat & <name>,
 * with the rest of the configuration — and so does Cal, who answers: the
 * portrait in the header follows each reply (thinking, its lookups, a
 * reaction to its news), and a reply that arrives while you watch appears
 * word by word unless motion is off.
 */
export function ChatPage({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const { conversations, active, loading, error, open, startNew, ask, remove, suggestions } = useChat();
  const { cal, motion, media, urlOf } = useCal();
  const portrait = useCalPortrait(active, { media, motion, urlOf });
  const [draft, setDraft] = useState('');
  const [deleting, setDeleting] = useState<number | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const running = active?.status === 'running';

  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: 'end' });
  }, [active?.messages.length, active?.progress, running]);

  const send = async (text: string) => {
    const question = text.trim();
    if (!question || running) return;
    if (await ask(question)) setDraft('');
  };

  return (
    <div className="flex min-h-[70vh] flex-col gap-4 md:flex-row">
      <aside className="flex shrink-0 flex-col gap-2 md:w-60" aria-label="Conversations">
        <PrimaryButton onClick={startNew}>New chat</PrimaryButton>
        {conversations.length === 0 && !loading && <p className="text-xs text-slate-500">No conversations yet.</p>}
        <ul className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
          {conversations.map((chat) => (
            <li key={chat.id}>
              <button
                type="button"
                onClick={() => open(chat.id)}
                aria-current={active?.id === chat.id}
                className={`w-full rounded-lg px-3 py-2 text-left text-sm ${active?.id === chat.id ? 'bg-indigo-50 font-medium text-indigo-900' : 'text-slate-700 hover:bg-slate-100'}`}
              >
                <span className="block truncate">{chat.title}</span>
                <span className="block text-xs text-slate-500">
                  {shortDate(chat.updatedAt)}
                  {chat.status === 'running' ? ' · answering…' : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col rounded-xl border border-slate-200 bg-white" aria-label="Chat">
        <header className="flex items-center gap-3 border-b border-slate-200 px-4 py-3">
          <CalPortrait
            name={cal.name}
            picture={portrait.picture}
            lookups={portrait.lookups}
            state={portrait.state}
            looping={portrait.looping}
            onClipEnded={portrait.clipEnded}
            {...(portrait.mood && { mood: portrait.mood })}
          />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium uppercase tracking-wide text-indigo-700">{cal.name}</p>
            <h2 className="truncate text-sm font-semibold text-slate-900">{active?.title ?? 'New chat'}</h2>
          </div>
          {onOpenSettings && (
            <SecondaryButton onClick={onOpenSettings} title={`Your instructions for the chat are in Settings › Chat & ${cal.name}`}>
              Instructions
            </SecondaryButton>
          )}
          {active && (
            <SecondaryButton onClick={() => setDeleting(active.id)} disabled={running}>
              Delete
            </SecondaryButton>
          )}
        </header>

        <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 py-4" aria-live="polite">
          {(active?.messages.length ?? 0) === 0 && (
            <div className="flex flex-col gap-3 text-sm text-slate-600">
              <p>
                Hi, I’m {cal.name}. Ask me about your money: spending, bills, balances, the forecast, your debts, or how to do something in
                the app. I look figures up in your data — I don’t guess.
              </p>
              <div className="flex flex-wrap gap-2">
                {suggestions.map((starter) => (
                  <button
                    key={starter}
                    type="button"
                    onClick={() => void send(starter)}
                    className="rounded-full border border-slate-300 px-3 py-1 text-xs text-slate-700 hover:bg-slate-50"
                  >
                    {starter}
                  </button>
                ))}
              </div>
            </div>
          )}
          {active?.messages.map((message) => (
            <Message key={message.id} message={message} face={portrait.photo} reveal={motion !== 'off' && message.id === portrait.freshId} />
          ))}
          {running && (
            <p role="status" className="text-sm italic text-slate-500">
              {active.progress ?? 'Thinking…'}
            </p>
          )}
          {active?.status === 'error' && active.error && (
            <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {active.error}
            </p>
          )}
          <div ref={bottom} />
        </div>

        {error && (
          <p role="alert" className="px-4 pb-2 text-sm text-rose-600">
            {error}
          </p>
        )}
        <form
          className="flex items-end gap-2 border-t border-slate-200 p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void send(draft);
          }}
        >
          <textarea
            aria-label="Your question"
           
            rows={2}
            value={draft}
            maxLength={8_000}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send(draft);
              }
            }}
            placeholder={running ? 'Answering…' : 'Ask anything about your money (Enter to send, Shift+Enter for a new line)'}
            className="min-h-[2.5rem] flex-1 resize-y rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
          />
          <PrimaryButton type="submit" disabled={running || !draft.trim()}>
            Send
          </PrimaryButton>
        </form>
      </section>

      {deleting !== null && (
        <ConfirmDialog
          title="Delete conversation"
          message="Delete this conversation? This cannot be undone."
          confirmLabel="Delete conversation"
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            await remove(deleting);
            setDeleting(null);
          }}
        />
      )}
    </div>
  );
}

function Message({ message, face, reveal }: { message: ChatMessageView; face: ShownPicture; reveal: boolean }) {
  // A fresh reply's words appear a few at a time; it's marked busy meanwhile, so it's read out once, whole.
  const shown = useReveal(message.text, reveal && message.role === 'assistant');
  if (message.role === 'user') {
    return (
      <div className="ml-auto max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2 text-sm text-white">{message.text}</div>
    );
  }
  return (
    <div data-message="assistant" className="flex max-w-[95%] gap-2" aria-busy={shown.revealing || undefined}>
      <CalFace picture={face} />
      <div className="min-w-0 flex-1">
        {message.text ? <ChatMarkdown text={shown.text} /> : <p className="text-sm italic text-slate-500">(No answer.)</p>}
        {!shown.revealing && (message.lookups?.length || message.modelName) && (
          <p className="mt-1 text-xs text-slate-500">
            {message.lookups?.length ? `Looked up: ${message.lookups.join(' · ')}` : ''}
            {message.lookups?.length && message.modelName ? ' — ' : ''}
            {message.modelName}
          </p>
        )}
      </div>
    </div>
  );
}
