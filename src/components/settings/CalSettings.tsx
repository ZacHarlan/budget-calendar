import { useState } from 'react';
import type { CalClipSlot, CalMediaSlot, CalMotion, CalSettings, CalStyle } from '../../types';
import { useCalMedia } from '../../hooks/useCal';
import { CalIcon } from '../chat/CalPortrait';
import { Field, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';

const STYLES: { value: CalStyle; label: string }[] = [
  { value: 'warm', label: 'Warm' },
  { value: 'playful', label: 'Playful' },
  { value: 'plain', label: 'Plain' },
];
const MOTIONS: { value: CalMotion; label: string }[] = [
  { value: 'system', label: 'As my computer asks' },
  { value: 'full', label: 'Full' },
  { value: 'still', label: 'Still photo' },
  { value: 'off', label: 'Off' },
];

/**
 * Who answers in the chat: Cal's name, how it talks and how much it moves (saved with the form).
 * `name` is what to call it on screen — the name being typed, or the default while the box is empty.
 */
export function CalFields({ name, value, onChange }: { name: string; value: CalSettings; onChange: (next: CalSettings) => void }) {
  return (
    <fieldset className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3">
      <legend className="text-sm font-medium text-slate-800">{name}, who answers in the chat</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Field label="Name">
          <TextInput value={value.name} maxLength={30} onChange={(e) => onChange({ ...value, name: e.target.value })} />
        </Field>
        <Field label="Style">
          <SelectInput value={value.style} onChange={(e) => onChange({ ...value, style: e.target.value as CalStyle })}>
            {STYLES.map((style) => (
              <option key={style.value} value={style.value}>
                {style.label}
              </option>
            ))}
          </SelectInput>
        </Field>
        <Field label="Motion">
          <SelectInput value={value.motion} onChange={(e) => onChange({ ...value, motion: e.target.value as CalMotion })}>
            {MOTIONS.map((motion) => (
              <option key={motion.value} value={motion.value}>
                {motion.label}
              </option>
            ))}
          </SelectInput>
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={value.around ?? true} onChange={(e) => onChange({ ...value, around: e.target.checked })} />
        Show {name} around the app — a line on the calendar each day, celebrations, and {name} while things wait or go wrong (off: the chat only)
      </label>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={value.signOff ?? false} onChange={(e) => onChange({ ...value, signOff: e.target.checked })} />
        Sign the Monday email with {name}’s line for the day
      </label>
      <p className="text-xs text-slate-500">
        Style: Warm is friendly with a joke only rarely, Playful a light joke now and then, Plain matter-of-fact. It changes how answers sound, never a
        figure. Motion: Full plays the clips and shows a new answer word by word; Still photo shows the photo only; Off keeps everything still. As my
        computer asks is Full, unless the computer is set to reduce motion — then Off.
      </p>
    </fieldset>
  );
}

const sizeOf = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** A file picker that empties itself, so picking the same file again still counts. */
function Pick({ label, accept, disabled, onPick }: { label: string; accept: string; disabled: boolean; onPick: (file: File) => void }) {
  return (
    <label className={`inline-flex cursor-pointer items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 ${disabled ? 'pointer-events-none opacity-50' : ''}`}>
      {label}
      <input
        type="file"
        accept={accept}
        aria-label={label}
        disabled={disabled}
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) onPick(file);
        }}
      />
    </label>
  );
}

/**
 * Cal's picture: the owner's photo (cropped square in the page) and, for
 * each state, a short clip made from it with an image-to-video service of
 * their choice — the text to give that service is here to copy. Saved at
 * once; kept in the app's database on this computer (and its backups),
 * never sent to the AI. An empty clip shows the still photo; no photo shows
 * a calendar page.
 */
export function CalPicture({ name }: { name: string }) {
  const pictures = useCalMedia();
  const [copied, setCopied] = useState<CalClipSlot | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const item = (slot: CalMediaSlot) => pictures.media.find((each) => each.slot === slot);
  const photo = item('photo');
  const clipCount = pictures.clipSlots.filter(({ slot }) => item(slot)).length;
  /** Folded away until wanted; open once any clip is there (and stays as the person leaves it). */
  const [clipsOpen, setClipsOpen] = useState(false);
  const [clipsSeen, setClipsSeen] = useState(false);
  if (clipCount > 0 && !clipsSeen) {
    setClipsSeen(true);
    setClipsOpen(true);
  }
  const problemFor = (slot: CalMediaSlot | 'all') => pictures.problem?.slot === slot && <p role="alert" className="text-xs text-rose-700">{pictures.problem.message}</p>;

  const copy = async (slot: CalClipSlot, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(slot);
    } catch {
      setCopied(null);
    }
  };

  return (
    <fieldset className="flex flex-col gap-3 rounded-lg bg-slate-50 p-3">
      <legend className="text-sm font-medium text-slate-800">{name}’s picture</legend>
      <p className="text-xs text-slate-500">
        Your photo, and short clips of it, stay on this computer in the app’s database (and its backups). They’re never sent to the AI or anywhere
        else.
      </p>

      <div className="flex flex-wrap items-center gap-3">
        <span className="flex h-16 w-16 overflow-hidden rounded-full bg-indigo-50">
          {photo ? <img src={pictures.urlOf('photo', photo.version)} alt={`${name}’s photo`} className="h-full w-full object-cover" /> : <CalIcon className="h-full w-full p-2" />}
        </span>
        <div className="flex flex-col gap-1">
          <p className="text-sm text-slate-800">{photo ? 'Your photo' : 'No photo yet — a calendar page shows instead.'}</p>
          <div className="flex flex-wrap gap-2">
            <Pick label={photo ? 'Replace photo' : 'Upload photo'} accept="image/jpeg,image/png,image/webp" disabled={pictures.busy !== null} onPick={(file) => void pictures.upload('photo', file)} />
            {photo && (
              <SecondaryButton disabled={pictures.busy !== null} onClick={() => void pictures.remove('photo')}>
                Remove photo
              </SecondaryButton>
            )}
          </div>
          <p className="text-xs text-slate-500">
            JPEG, PNG or WebP, up to 10 MB, cropped to a square around the middle. Pick one with a relaxed face and a closed mouth: the clips are made
            from it, and a smiling photo smiles in every one.
          </p>
          {problemFor('photo')}
        </div>
      </div>

      <details
        open={clipsOpen}
        onToggle={(event) => setClipsOpen(event.currentTarget.open)}
        className="flex flex-col gap-2"
      >
        <summary className="cursor-pointer text-sm font-medium text-slate-800">
          Moving clips (optional){clipCount > 0 ? ` · ${clipCount} of ${pictures.clipSlots.length} uploaded` : ''}
        </summary>
        <p className="mt-2 text-xs text-slate-600">
          Clips: give an image-to-video service your photo and the text for each one, then upload what it makes — MP4 (H.264) or WebM, 10 seconds
          or less, up to 15 MB. Each should start and end on the photo, so it loops without a jump. Any slot left empty shows the still photo.
        </p>
        <ul aria-label={`${name}’s clips`} className="mt-2 flex flex-col gap-2">
          {pictures.clipSlots.map(({ slot, label, when, prompt }) => {
            const clip = item(slot);
            return (
              <li key={slot} className="flex flex-col gap-1 rounded-lg border border-slate-200 bg-white p-2 text-sm">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium text-slate-900">{label}</span>
                  <span className="text-xs text-slate-500">{when}</span>
                  <span className="ml-auto text-xs text-slate-600">{clip ? `Uploaded · ${sizeOf(clip.bytes)}` : 'Empty'}</span>
                </div>
                <div className="flex flex-wrap items-start gap-2">
                  <code className="min-w-0 flex-1 rounded bg-slate-50 px-2 py-1 text-xs text-slate-700">{prompt}</code>
                  <SecondaryButton aria-label={`Copy the text for the ${label} clip`} onClick={() => void copy(slot, prompt)}>
                    {copied === slot ? 'Copied' : 'Copy'}
                  </SecondaryButton>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Pick label={clip ? `Replace the ${label} clip` : `Upload the ${label} clip`} accept="video/mp4,video/webm" disabled={pictures.busy !== null} onPick={(file) => void pictures.upload(slot, file)} />
                  {clip && (
                    <SecondaryButton disabled={pictures.busy !== null} onClick={() => void pictures.remove(slot)} aria-label={`Remove the ${label} clip`}>
                      Remove
                    </SecondaryButton>
                  )}
                </div>
                {pictures.busy === slot && <p className="text-xs text-slate-500">Uploading…</p>}
                {problemFor(slot)}
              </li>
            );
          })}
        </ul>
      </details>

      {pictures.media.length > 0 &&
        (confirmAll ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>Remove your photo and every clip?</span>
            <SecondaryButton
              onClick={() => {
                setConfirmAll(false);
                void pictures.removeAll();
              }}
            >
              Yes, remove all
            </SecondaryButton>
            <SecondaryButton onClick={() => setConfirmAll(false)}>Keep them</SecondaryButton>
          </div>
        ) : (
          <div>
            <SecondaryButton disabled={pictures.busy !== null} onClick={() => setConfirmAll(true)}>
              Remove all
            </SecondaryButton>
          </div>
        ))}
      {problemFor('all')}
    </fieldset>
  );
}
