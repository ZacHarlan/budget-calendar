import { useAbout } from '../../hooks/useAbout';
import { SecondaryButton } from '../ui/formControls';

/**
 * Settings › About: which version this is, where the data lives, and a
 * report to share when something goes wrong — shown before it's pasted
 * anywhere, and free of keys, names, amounts and bank text.
 */
export function AboutSection() {
  const { about, loadError, retry, report, copied, error, copyDiagnostics } = useAbout();
  if (loadError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-rose-700">
        <span>About couldn’t be loaded: {loadError}</span>
        <SecondaryButton onClick={retry}>Try again</SecondaryButton>
      </div>
    );
  }
  if (!about) return <p className="text-sm text-slate-500">Checking…</p>;
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
      <p>
        Budget Calendar <span className="font-medium">{about.version}</span>
        {about.demo && ' — showing the demo’s made-up household'}
      </p>
      {about.folder && (
        <p>
          Your data folder: <code className="break-all rounded bg-white px-1 text-xs">{about.folder}</code>
          <span className="block text-xs text-slate-500">
            It holds your settings and keys, {about.database === 'built-in' ? 'the database, ' : ''}backups and the app’s log. Keep it private.
          </span>
        </p>
      )}
      {about.database === 'postgres' && <p className="text-xs text-slate-500">The database is a separate Postgres server.</p>}
      {!about.demo && (
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <SecondaryButton onClick={() => void copyDiagnostics()}>Copy diagnostics</SecondaryButton>
            {copied && <span className="text-xs text-emerald-700">Copied — paste it to whoever is helping you.</span>}
          </div>
          <p className="text-xs text-slate-500">A short report for when something goes wrong: the version, your system, what’s connected and recent problems — never keys, account names, amounts or bank text.</p>
          {report && (
            <pre aria-label="Diagnostics" className="max-h-56 overflow-auto whitespace-pre-wrap rounded bg-white p-2 text-xs text-slate-700">
              {report}
            </pre>
          )}
          {error && (
            <p role="alert" className="text-xs text-rose-700">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
