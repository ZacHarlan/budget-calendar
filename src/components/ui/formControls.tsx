import type { ReactNode, SelectHTMLAttributes, InputHTMLAttributes } from 'react';

/** Shared form-control styling so every modal reads as one system. */

const inputClass =
  'w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500';

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">{label}</span>
      {children}
    </label>
  );
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${inputClass} ${props.className ?? ''}`} />;
}

export function SelectInput(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`${inputClass} bg-white ${props.className ?? ''}`} />;
}

export function PrimaryButton(props: InputHTMLAttributes<HTMLButtonElement> & { type?: 'submit' | 'button' }) {
  const { children, type = 'button', ...rest } = props;
  return (
    <button
      {...rest}
      type={type}
      className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {children}
    </button>
  );
}

export function SecondaryButton(props: InputHTMLAttributes<HTMLButtonElement> & { type?: 'submit' | 'button' }) {
  const { children, type = 'button', ...rest } = props;
  return (
    <button
      {...rest}
      type={type}
      className="rounded-lg border border-slate-300 px-4 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
    >
      {children}
    </button>
  );
}
