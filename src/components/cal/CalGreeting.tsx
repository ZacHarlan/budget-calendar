import { useCalAround, useCalToday } from '../../hooks/useCal';
import { CalAvatar } from '../chat/CalPortrait';

/**
 * (Its pictures are stills: nothing plays on the calendar.)
 *
 * The calendar's daily line from Cal — the single most useful fact today
 * ("Payday in 3 days", "Phone Co due tomorrow — $45.00", "Quiet week ahead")
 * — and, once, anything worth celebrating. Worked out from the data; no model.
 * Hidden when "Show Cal around the app" is off.
 */
export function CalGreeting() {
  const cal = useCalAround();
  const { greeting, celebration, dismiss } = useCalToday(cal.on);
  if (!cal.on || (!greeting && !celebration)) return null;
  return (
    <section aria-label={`${cal.name}’s note`} className="mb-3 flex flex-col gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
      {greeting && (
        <p className="flex items-center gap-3">
          <CalAvatar picture={cal.stillFor('idle')} size={32} />
          <span>
            <span className="font-medium text-indigo-700">{cal.name}:</span> {greeting}
          </span>
        </p>
      )}
      {celebration && (
        <p role="status" className="flex items-center gap-3 rounded-lg bg-amber-50 px-2 py-1.5 text-amber-900">
          <CalAvatar picture={cal.stillFor('pleased')} size={32} mood="pleased" />
          <span className="flex-1">🎉 {celebration.text}</span>
          <button type="button" onClick={dismiss} aria-label="Dismiss" className="px-1 text-amber-700 hover:text-amber-900">
            ×
          </button>
        </p>
      )}
    </section>
  );
}
