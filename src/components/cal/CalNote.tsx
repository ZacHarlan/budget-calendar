import type { ReactNode } from 'react';
import type { CalClipSlot, CalMood } from '../../types';
import { useCalAround } from '../../hooks/useCal';
import { CalAvatar } from '../chat/CalPortrait';

/**
 * A waiting or error message, said by Cal when Cal is shown around the app
 * (thinking while it waits; concerned, calmly, when something went wrong) —
 * otherwise just the message. Its role (status, alert) is the message's own.
 */
export function CalNote({ pose, role, className = '', children }: { pose: Extract<CalClipSlot, 'thinking' | 'concerned'>; role: 'status' | 'alert'; className?: string; children: ReactNode }) {
  const cal = useCalAround();
  if (!cal.on) {
    return (
      <p role={role} className={className}>
        {children}
      </p>
    );
  }
  const mood: CalMood | undefined = pose === 'concerned' ? 'concerned' : undefined;
  return (
    <div role={role} data-cal-pose={pose} className={`flex items-center gap-3 ${className}`}>
      <CalAvatar picture={cal.pictureFor(pose)} size={40} {...(mood && { mood })} />
      <p className="min-w-0 flex-1">{children}</p>
    </div>
  );
}
