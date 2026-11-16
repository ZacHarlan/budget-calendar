import { useCallback, useState } from 'react';
import type { OfxImportResult, OfxPreview } from '../types';
import { importOfx, previewOfx } from '../services/dataService';
import { readText } from './fileText';

interface OfxFile {
  name: string;
  text?: string;
  preview?: OfxPreview;
  /** Why this file can't be imported (not OFX, unreadable). */
  error?: string;
  /** Which account each statement (by index) goes into; null skips it. */
  choices: Record<number, number | 'new' | null>;
}

/**
 * Importing history from one or more OFX files: read each, show what's in
 * it and where each statement would go (the suggested account first), then
 * import them one after another — so a later file sees what an earlier one
 * added, and overlapping exports never double up.
 */
export function useOfxImport(): {
  files: OfxFile[];
  choose: (fileIndex: number, statementIndex: number, choice: number | 'new' | null) => void;
  results: { name: string; result: OfxImportResult }[] | null;
  error: string | null;
  busy: boolean;
  open: (files: File[]) => Promise<void>;
  confirm: () => Promise<void>;
  reset: () => void;
} {
  const [files, setFiles] = useState<OfxFile[]>([]);
  const [results, setResults] = useState<{ name: string; result: OfxImportResult }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const open = useCallback(async (picked: File[]) => {
    setBusy(true);
    setError(null);
    setResults(null);
    const read: OfxFile[] = [];
    for (const file of picked) {
      try {
        const text = await readText(file);
        const preview = await previewOfx(text);
        read.push({ name: file.name, text, preview, choices: Object.fromEntries(preview.statements.map((statement) => [statement.index, statement.suggestedAccountId ?? 'new'])) });
      } catch (caught) {
        read.push({ name: file.name, error: caught instanceof Error ? caught.message : 'The file could not be read.', choices: {} });
      }
    }
    setFiles(read);
    setBusy(false);
  }, []);

  const confirm = useCallback(async () => {
    setBusy(true);
    setError(null);
    const done: { name: string; result: OfxImportResult }[] = [];
    try {
      for (const file of files) {
        if (file.text === undefined || file.error) continue;
        done.push({ name: file.name, result: await importOfx(file.text, file.choices, file.name) });
      }
      setResults(done);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That did not work.');
      if (done.length > 0) setResults(done);
    } finally {
      setBusy(false);
    }
  }, [files]);

  return {
    files,
    choose: (fileIndex, statementIndex, accountId) =>
      setFiles((current) => current.map((file, i) => (i === fileIndex ? { ...file, choices: { ...file.choices, [statementIndex]: accountId } } : file))),
    results,
    error,
    busy,
    open,
    confirm,
    reset: () => {
      setFiles([]);
      setResults(null);
      setError(null);
    },
  };
}
