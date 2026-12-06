import { useDesktop } from '../../hooks/useDesktop';

/** The desktop app only: open it at login (saved at once). Nothing shows anywhere else. */
export function DesktopFields() {
  const { info, error, setOpenAtLogin } = useDesktop();
  if (!info?.desktop) return null;
  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={info.openAtLogin ?? true} onChange={(event) => void setOpenAtLogin(event.target.checked)} />
        Open Budget Calendar when I log in (it runs quietly in the background, so syncs and emails keep going)
      </label>
      {error && (
        <p role="alert" className="text-xs text-rose-700">
          {error}
        </p>
      )}
    </div>
  );
}
