import { useId } from 'react';
import type { AttentionProblem, AttentionSection } from '../../types';
import { useAttention } from '../../hooks/useAttention';

/** The button beside each problem, named for where it goes. */
const OPEN_LABELS: Record<AttentionSection, string> = {
  email: 'Open email settings',
  ai: 'Open AI settings',
  bank: 'Open bank settings',
  data: 'Open Your data',
};

/**
 * A slim notice under the header when something the app depends on has
 * stopped working — the daily email, the AI key, the bank connection,
 * backups — each with a button that opens Settings where it is fixed, and
 * Hide (for this visit only). Nothing shows while all is well.
 */
export function AttentionNotice({ onOpenSettings }: { onOpenSettings: (section: AttentionSection) => void }) {
  const { problems, hide } = useAttention();
  if (problems.length === 0) return null;
  return (
    <section role="status" aria-label="Needs attention" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-950">
      <ul className="divide-y divide-amber-200">
        {problems.map((problem) => (
          <ProblemRow key={problem.id} problem={problem} onOpen={() => onOpenSettings(problem.section)} onHide={() => hide(problem.id)} />
        ))}
      </ul>
    </section>
  );
}

function ProblemRow({ problem, onOpen, onHide }: { problem: AttentionProblem; onOpen: () => void; onHide: () => void }) {
  const messageId = useId();
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-1.5">
      <span id={messageId} className="min-w-0 flex-1 basis-64 break-words">
        {problem.message}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <button type="button" onClick={onOpen} aria-describedby={messageId} className="rounded-lg border border-amber-700 px-3 py-1 font-medium text-amber-900 hover:bg-white/60">
          {OPEN_LABELS[problem.section]}
        </button>
        <button type="button" onClick={onHide} aria-describedby={messageId} className="rounded-lg px-2 py-1 text-amber-800 underline hover:bg-white/60">
          Hide
        </button>
      </span>
    </li>
  );
}
