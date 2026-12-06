import { useReceiptsFolder } from '../../hooks/useReceiptsFolder';
import { Field, TextInput } from '../ui/formControls';

/** Settings › Receipts (on a Mac): the folder pictures are read from automatically. Saved with the form. */
export function ReceiptsFolderField({ value, onChange }: { value: string; onChange: (path: string) => void }) {
  const { available, current } = useReceiptsFolder();
  if (!available) return null;
  return (
    <div className="flex flex-col gap-2">
      <Field label="Receipts folder">
        <TextInput value={value} onChange={(e) => onChange(e.target.value)} placeholder={current ?? 'iCloud Drive › Receipts'} spellCheck={false} />
      </Field>
      <p className="text-xs text-slate-500">
        Pictures saved here are read automatically. Leave it empty for iCloud Drive › Receipts. (Adding receipts on the Receipts page works anywhere.)
      </p>
    </div>
  );
}
