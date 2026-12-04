import type { ReactNode } from 'react';
import { useReadonly } from '@/lib/fs';

/** Inside the read-only preview frame, disables every native control it wraps while keeping them visible.
    Outside the frame it is a transparent pass-through (display: contents, never disabled). */
export function ReadonlyFields({ children }: { children: ReactNode }) {
  const ro = useReadonly();
  return <fieldset disabled={ro} data-readonly={ro || undefined} title={ro ? 'Disabled in the read-only preview' : undefined} className="contents m-0 p-0 border-0 min-w-0">{children}</fieldset>;
}
