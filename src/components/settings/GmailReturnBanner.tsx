import { useGmailReturn } from '../../hooks/useEmailAlerts';

/** Shown once after Google's consent screen sends the browser back to the app. */
export function GmailReturnBanner({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { notice, dismiss } = useGmailReturn();
  if (!notice) return null;
  const tone = notice.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-rose-200 bg-rose-50 text-rose-900';
  return (
    <div role={notice.ok ? 'status' : 'alert'} className={`mb-4 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-sm ${tone}`}>
      <span className="flex-1">{notice.message}</span>
      <button
        type="button"
        onClick={() => {
          dismiss();
          onOpenSettings();
        }}
        className="rounded-lg border border-current px-3 py-1 text-sm font-medium hover:bg-white/60"
      >
        Open settings
      </button>
      <button type="button" onClick={dismiss} aria-label="Dismiss" className="px-1 text-lg leading-none">
        ×
      </button>
    </div>
  );
}
