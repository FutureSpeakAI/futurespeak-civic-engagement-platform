import { useState } from 'react';
import { useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { getGetWorkspaceQueryKey, type ContentRecord } from '@workspace/api-client-react';
import { useAct, useMe, useReadonly, errMsg, errStatus } from '@/lib/fs';
import { useToast } from '@/hooks/use-toast';

/** Only author-owned community content may be removed by its author. */
export const REMOVABLE_KINDS = ['article', 'topic', 'comment'];

export function canRemoveOwn(rec: ContentRecord, meId: string | undefined, location: string): boolean {
  return !!meId && !!rec.authorId && rec.authorId === meId && REMOVABLE_KINDS.includes(rec.kind)
    && !rec.demonstration && rec.status !== 'deleted' && !location.startsWith('/preview');
}

/** Author removal from community views. Moderation history and accounting are kept server-side. */
export function DeleteOwn({ rec, onDone, compact = false }: { rec: ContentRecord; onDone: (removed: boolean) => void; compact?: boolean }) {
  const ro = useReadonly();
  const { run } = useAct();
  const { data: me } = useMe();
  const [location] = useLocation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const { toast } = useToast();
  if (!canRemoveOwn(rec, me?.id, location)) return null;
  const noun = rec.kind === 'comment' ? 'comment' : rec.kind === 'topic' ? 'topic' : 'story';
  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['/api/records'] }),
      qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).includes(rec.id) }),
      qc.invalidateQueries({ queryKey: getGetWorkspaceQueryKey() }),
    ]);
  };
  if (!open) return <button type="button" className={`btn btn-ghost btn-sm text-destructive`} disabled={ro} title={ro ? 'Disabled in the read-only preview' : undefined} onClick={() => setOpen(true)} aria-expanded={false} data-testid={`button-delete-own-${rec.id}`}>{!compact && <Trash2 size={13} aria-hidden="true" />}Delete</button>;
  async function go() {
    if (busy) return;
    if (reason.trim().length < 10) { setErr('Give a reason of at least 10 characters.'); return; }
    setBusy(true); setErr('');
    try {
      const r = await run('content-delete', rec.id, { version: rec.version, reason: reason.trim() }, rec.kind);
      if (!r.ok) { setErr(r.message || 'Not deleted.'); return; }
      toast({ title: 'Removed from community views', description: r.message || undefined });
      setOpen(false); setReason('');
      await refresh();
      onDone(true);
    } catch (x) {
      const stale = errStatus(x) === 409;
      setErr(stale ? `${errMsg(x)} This ${noun} changed or was already deleted; it has been reloaded.` : errMsg(x));
      if (stale) { await refresh(); onDone(false); }
    } finally { setBusy(false); }
  }
  const fid = `del-${rec.id}`;
  return (
    <div className="w-full basis-full panel p-3 mt-2 space-y-2" role="group" aria-labelledby={`${fid}-h`}>
      <p id={`${fid}-h`} className="font-medium text-sm">Delete this {noun}?</p>
      <p className="text-sm">Removes version {rec.version} from community views. Private moderation history and required accounting records are kept, and staff can restore it. This does not delete copies in provider backups.</p>
      <div className="field"><label className="label" htmlFor={fid}>Reason (at least 10 characters)</label><textarea id={fid} className="input min-h-20" value={reason} autoFocus onChange={(e) => setReason(e.target.value)} maxLength={1000} aria-invalid={!!err} aria-describedby={err ? `${fid}-e` : undefined} /></div>
      <div aria-live="polite">{err && <p id={`${fid}-e`} className="err" role="alert">{err}</p>}</div>
      <div className="flex flex-wrap gap-2"><button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={go} data-testid={`button-delete-own-confirm-${rec.id}`}>{busy ? 'Deleting…' : `Delete ${noun}`}</button><button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => { setOpen(false); setErr(''); }}>Cancel</button></div>
    </div>
  );
}
