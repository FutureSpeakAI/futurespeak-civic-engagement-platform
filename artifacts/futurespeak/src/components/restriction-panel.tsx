import { useEffect, useState } from 'react';
import type { FlexibleData } from '@workspace/api-client-react';
import { ConfirmDialog } from '@/components/parts';
import { errMsg, useAct, useReadonly } from '@/lib/fs';
import {ReadonlyFields} from '@/components/readonly';

type Snapshot = { restrictionState: string; restriction: { status: string; reason?: string; until?: string } };
type Intent = { status: string; until?: string; reason: string };

export function RestrictionPanel({ id, name, locked, onResult }: {
  id: string; name: string; locked: boolean;
  onResult: (result: { ok: boolean; text: string }) => void;
}) {
  const { run, pending } = useAct();
  const readonly=useReadonly();
  const [epoch, setEpoch] = useState(0);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [contextError, setContextError] = useState('');
  const [intent, setIntent] = useState<Intent>({ status: 'timeout', until: '', reason: '' });
  const [ban, setBan] = useState<{ id: string; name: string; state: string; intent: Intent } | null>(null);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  useEffect(() => {
    let current = true;
    setSnapshot(null); setContextError('');
    if (locked) return;
    run('restriction-context', id).then(response => {
      if (!current) return;
      const data = response.data as Snapshot | undefined;
      if (!response.ok || typeof data?.restrictionState !== 'string' || !data.restriction) {
        setContextError(response.message || 'The current restriction could not be loaded.');
        return;
      }
      setSnapshot(data);
    }).catch(error => { if (current) setContextError(errMsg(error)); });
    return () => { current = false; };
  }, [id, locked, epoch]);

  const save = async (subject: string, state: string, next: Intent) => {
    const response = await run('restrict', subject, { ...next, restrictionState: state } as FlexibleData);
    if (!response.ok) throw new Error(response.message || 'The restriction was not saved.');
    onResult({ ok: true, text: response.message || 'Restriction saved.' });
    setEpoch(value => value + 1);
  };
  const apply = async () => {
    if(readonly)return;
    if (!snapshot) return;
    const next = { ...intent, reason: intent.reason.trim() };
    if (next.reason.length < 5) {
      onResult({ ok: false, text: 'Explain the decision in at least five characters.' });
      document.getElementById('r-r')?.focus(); return;
    }
    if (next.status === 'timeout') {
      const until = new Date(next.until || '');
      if (!Number.isFinite(until.getTime()) || until <= new Date()) {
        onResult({ ok: false, text: `Choose a future timeout end in ${zone}. Your reason has been kept.` });
        document.getElementById('r-u')?.focus(); return;
      }
      next.until = until.toISOString();
    } else next.until = undefined;
    if (next.status === 'banned') {
      setBan({ id, name, state: snapshot.restrictionState, intent: next }); return;
    }
    try { await save(id, snapshot.restrictionState, next); }
    catch (error) { onResult({ ok: false, text: errMsg(error) }); }
  };
  return <section className="panel p-5 space-y-3">
    <h2 className="font-display text-xl">Restriction</h2>
    {contextError ? <p role="alert" className="hint">{contextError}</p> : !snapshot ? <p role="status" className="hint">{locked ? 'Verify two-factor for this session first.' : 'Loading the current restriction…'}</p> : <div className="text-sm space-y-1">
      <p>Current status: <strong>{snapshot.restriction.status}</strong></p>
      {snapshot.restriction.until && <p>Until {new Date(snapshot.restriction.until).toLocaleString(undefined, { timeZoneName: 'short' })}</p>}
      {snapshot.restriction.reason && <p className="break-words">Previous reason: {snapshot.restriction.reason}</p>}
    </div>}
    <button className="btn btn-outline btn-sm" disabled={pending || locked} onClick={() => setEpoch(value => value + 1)}>Reload current restriction</button>
    <p className="hint">Reloading keeps your unsaved choice and reason. Review the current restriction before applying them.</p>
    {readonly&&<p className="hint">Read-only preview: the current restriction can be inspected, but no account restriction can be changed.</p>}
    <ReadonlyFields>
    <div className="field"><label className="label" htmlFor="r-s">Status</label><select id="r-s" className="input" value={intent.status} onChange={event => setIntent({ ...intent, status: event.target.value })}><option value="active">active (lift)</option><option value="timeout">timeout</option><option value="banned">banned</option></select></div>
    {intent.status === 'timeout' && <div className="field"><label className="label" htmlFor="r-u">Until ({zone})</label><input id="r-u" type="datetime-local" className="input" value={intent.until} onChange={event => setIntent({ ...intent, until: event.target.value })} /></div>}
    <div className="field"><label className="label" htmlFor="r-r">Reason (shown to the member)</label><textarea id="r-r" className="input !min-h-[4rem]" value={intent.reason} onChange={event => setIntent({ ...intent, reason: event.target.value })} /></div>
    <button className={`btn ${intent.status === 'banned' ? 'btn-danger' : 'btn-ink'}`} disabled={pending || locked || readonly || !snapshot || intent.reason.trim().length < 5} onClick={apply}>Apply restriction</button>
    {intent.status === 'timeout' && !intent.until && <p className="hint">Set an end time for a timeout.</p>}
    </ReadonlyFields>
    <ConfirmDialog open={!!ban} onOpenChange={open => { if (!open) setBan(null); }} title="Ban this member?" body={`${ban?.name || name} will be unable to post. The reviewed restriction, notice and audit are saved together.`} confirmLabel="Ban member"
      onConfirm={async () => { if (!ban) throw new Error('Select and review the member again.'); await save(ban.id, ban.state, ban.intent); }} />
  </section>;
}
