import { useEffect, useRef, useState } from 'react';
import { ErrorState, Notice, Skeleton } from '@/components/shell';
import { errMsg, fmtDate, hasRole, useAct, useMe } from '@/lib/fs';

type Ev = { id: string; eventId: string; type: 'temporary' | 'permanent' | 'complaint' | 'delivered'; receivedAt: string; occurredAt: string; jobId: string; recipientMasked: string; status: string };
type Sup = { id: string; recipientMasked: string; reason: string; createdAt: string; temporaryUntil?: string };
type Data = { events: Ev[]; suppressions: Sup[]; total: number; pages: number; configuration?: { contract?: string; configured?: boolean; externalDeliveryEnabled?: boolean }; coverage?: string };

const TYPES: Record<string, string> = { temporary: 'Temporary failure', permanent: 'Permanent failure', complaint: 'Complaint', delivered: 'Relay reports delivered' };
const tone = (t: string) => `chip ${t === 'delivered' ? 'chip-accent' : t === 'temporary' ? 'chip-warn' : 'chip-bad'}`;

/** Read-only mail feedback from the authenticated relay. Masked recipients only. */
export function MailFeedbackStatus() {
  const { data: me } = useMe();
  const { run } = useAct();
  const allowed = hasRole(me?.roles, 'editor');
  const [q, setQ] = useState(''); const [qa, setQa] = useState('');
  const [status, setStatus] = useState(''); const [page, setPage] = useState(1);
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState(''); const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<'events' | 'suppressions'>('events');
  const load = async () => {
    setLoading(true); setErr('');
    try {
      const r = await run('mail-feedback-status', undefined, { page, q: qa, status });
      if (!r.ok) { setErr(r.message || 'Mail feedback could not be loaded.'); return; }
      const d = (r.data ?? {}) as Partial<Data>;
      setData({ events: d.events ?? [], suppressions: d.suppressions ?? [], total: d.total ?? 0, pages: d.pages ?? 1, configuration: d.configuration, coverage: d.coverage });
    } catch (x) { setErr(errMsg(x)); } finally { setLoading(false); }
  };
  const ref = useRef(load); ref.current = load;
  useEffect(() => { if (allowed) void ref.current(); }, [allowed, page, qa, status]);
  if (!allowed) return null;
  const cfg = data?.configuration;
  return (
    <section aria-labelledby="mf-h" className="space-y-4 min-w-0">
      <div>
        <h2 id="mf-h" className="font-display text-2xl">Email feedback</h2>
        <p className="hint">The mail server accepting a message is not inbox delivery. Failures, complaints and relay delivery reports arrive here only from the authenticated feedback relay. Nothing on this page sends or releases mail.</p>
      </div>
      {cfg && <Notice tone={cfg.configured ? (cfg.externalDeliveryEnabled ? 'info' : 'warn') : 'bad'}>
        {cfg.contract || 'Relay contract unknown'}: {cfg.configured ? 'configured' : 'not configured, so no feedback can arrive'}{cfg.configured ? (cfg.externalDeliveryEnabled ? ' · outside delivery enabled' : ' · outside delivery is off') : ''}.
      </Notice>}
      {data?.coverage && <p className="text-sm">{data.coverage}</p>}
      <div role="tablist" aria-label="Feedback view" className="flex gap-1 border-b border-border">
        {(['events', 'suppressions'] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`px-3 py-2 text-sm capitalize -mb-px border-b-2 ${tab === t ? 'border-primary font-medium' : 'border-transparent text-muted-foreground'}`}>{t}{data ? ` (${t === 'events' ? data.total : data.suppressions.length})` : ''}</button>)}
      </div>
      {tab === 'events' && <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); setPage(1); setQa(q.trim()); }}>
        <label className="sr-only" htmlFor="mf-q">Search feedback</label>
        <input id="mf-q" type="search" className="input !min-h-9 w-full sm:!w-56" placeholder="Event or job id" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="sr-only" htmlFor="mf-st">Type</label>
        <select id="mf-st" className="input !min-h-9 w-full sm:!w-48" value={status} onChange={(e) => { setPage(1); setStatus(e.target.value); }}><option value="">Any type</option>{Object.entries(TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <button className="btn btn-outline btn-sm">Search</button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={loading} onClick={() => void load()}>Refresh</button>
      </form>}
      {err ? <ErrorState error={new Error(err)} onRetry={() => void load()} /> : !data ? <Skeleton lines={3} /> : tab === 'events' ? (
        data.events.length === 0 ? <p className="hint panel p-4">{qa || status ? 'No feedback matches this search.' : 'No feedback received from the relay yet.'}</p> :
          <div className={`panel overflow-x-auto ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
            <table className="w-full min-w-[640px] text-sm">
              <thead><tr className="text-left border-b border-border"><th className="p-3">Type</th><th className="p-3">Recipient</th><th className="p-3">Job</th><th className="p-3">Occurred</th><th className="p-3">Received</th><th className="p-3">Status</th></tr></thead>
              <tbody>{data.events.map((e) => <tr key={e.id} className="border-b border-border last:border-0">
                <td className="p-3"><span className={tone(e.type)}>{TYPES[e.type] ?? e.type}</span></td>
                <td className="p-3 font-mono text-xs">{e.recipientMasked}</td>
                <td className="p-3 font-mono text-xs break-all">{e.jobId}</td>
                <td className="p-3 whitespace-nowrap">{fmtDate(e.occurredAt, 'MMM d, h:mm a')}</td>
                <td className="p-3 whitespace-nowrap">{fmtDate(e.receivedAt, 'MMM d, h:mm a')}</td>
                <td className="p-3">{e.status}</td>
              </tr>)}</tbody>
            </table>
          </div>
      ) : data.suppressions.length === 0 ? <p className="hint panel p-4">No addresses are suppressed.</p> : (
        <ul className="panel divide-y divide-border text-sm">{data.suppressions.map((x) => <li key={x.id} className="p-3 flex flex-wrap gap-3 justify-between">
          <span className="font-mono text-xs">{x.recipientMasked}</span><span>{x.reason}</span>
          <span className="meta">{fmtDate(x.createdAt)}{x.temporaryUntil ? ` · until ${fmtDate(x.temporaryUntil, 'MMM d, h:mm a')}` : ' · permanent'}</span>
        </li>)}</ul>
      )}
      {tab === 'events' && data && data.pages > 1 && <nav aria-label="Feedback pages" className="flex items-center gap-3 text-sm">
        <button className="btn btn-outline btn-sm" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>Previous</button>
        <span>Page {page} of {data.pages}</span>
        <button className="btn btn-outline btn-sm" disabled={page >= data.pages || loading} onClick={() => setPage(page + 1)}>Next</button>
      </nav>}
    </section>
  );
}
