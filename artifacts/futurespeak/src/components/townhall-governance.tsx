import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { Empty, ErrorState, Notice, Skeleton } from '@/components/shell';
import { ReadonlyFields } from '@/components/readonly';
import { errMsg, fmtDate, useAct, useReadonly } from '@/lib/fs';

type St = 'active' | 'revoked';
export type GovOffice = { id: string; office?: string; body?: string; data?: { office?: string; jurisdiction?: string } };
export type GovBody = { id: string; name: string; version: number };
export type GovTerm = { id: string; officeId: string; holderId?: string; label: string; startsAt: string; endsAt: string; status: St; version: number };
export type GovElection = { id: string; label: string; electionDate: string; status: St; version: number };
export type GovCandidacy = { id: string; officeId: string; electionId: string; userId: string; label: string; startsAt: string; endsAt: string; status: string; version: number };
export type GovAuthority = { id: string; userId: string; officeId: string; affiliation: 'office' | 'staff' | 'campaign'; termId?: string; candidacyId?: string; validFrom: string; validUntil: string; revokedAt?: string; reason?: string; statusReason?: string; verificationMethod: string; verificationSource: string; effective: boolean; version: number };
export type Governance = { offices: GovOffice[]; bodies: GovBody[]; terms: GovTerm[]; elections: GovElection[]; candidacies: GovCandidacy[]; authorities: GovAuthority[]; history: { id: string; action: string; target: string; createdAt: string; detail?: unknown }[] };

export const GOV_KEY = ['action-desk', 'townhall-governance'];
export function useGovernance(enabled: boolean) {
  const { run } = useAct();
  return useQuery<Governance>({
    queryKey: GOV_KEY, enabled, staleTime: 30_000,
    queryFn: async () => {
      const r = await run('townhall-governance', undefined, {});
      if (!r.ok) throw new Error(r.message || 'Governance records could not be loaded.');
      const d = (r.data ?? {}) as Partial<Governance>;
      return { offices: d.offices ?? [], bodies: d.bodies ?? [], terms: d.terms ?? [], elections: d.elections ?? [], candidacies: d.candidacies ?? [], authorities: d.authorities ?? [], history: d.history ?? [] };
    },
  });
}
export const govOfficeName = (offices: GovOffice[], id?: string) => {
  const o = offices.find((x) => x.id === id);
  return o ? (o.office || o.data?.office || 'Office') + (o.body || o.data?.jurisdiction ? ` · ${o.body || o.data?.jurisdiction}` : '') : 'Office not listed';
};
const day = (v?: string) => (v ? v.slice(0, 10) : 'not set');
/** ISO instant -> 'YYYY-MM-DDTHH:mm:ss' in UTC for a datetime-local control. */
const isoToUtcInput = (v?: string) => { if (!v) return ''; const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 19); };
/** 'YYYY-MM-DDTHH:mm[:ss]' read as UTC, independent of the browser timezone. */
const utcInputToIso = (v: string) => { if (!v) return ''; const d = new Date(`${v.length === 16 ? `${v}:00` : v}Z`); return Number.isNaN(d.getTime()) ? '' : d.toISOString(); };
const instant = (v?: string) => { if (!v) return 'open'; const d = new Date(v); return Number.isNaN(d.getTime()) ? 'unknown' : `${d.toISOString().slice(0, 19).replace('T', ' ')} UTC`; };
const detailText = (d: unknown) => { if (d == null || d === '') return ''; if (typeof d === 'string') return d; try { return JSON.stringify(d); } catch { return '[detail unavailable]'; } };

function useSave() {
  const { run } = useAct();
  const qc = useQueryClient();
  const readonly = useReadonly();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function save(id: string | undefined, value: Record<string, unknown>) {
    if (readonly) return false;
    setBusy(true); setMsg(null);
    try {
      const r = await run('townhall-governance-save', id, value);
      setMsg({ ok: r.ok, text: r.message || (r.ok ? 'Saved.' : 'Not accepted.') });
      if (r.ok) await qc.invalidateQueries({ queryKey: GOV_KEY });
      return r.ok;
    } catch (e) { setMsg({ ok: false, text: errMsg(e) }); return false; } finally { setBusy(false); }
  }
  return { save, busy, msg, disabled: busy || readonly };
}
function Msg({ m }: { m: { ok: boolean; text: string } | null }) { return <div aria-live="polite">{m && <Notice tone={m.ok ? 'ok' : 'bad'}>{m.text}</Notice>}</div>; }

function BodyForm({ b }: { b?: GovBody }) {
  const { save, msg, disabled } = useSave();
  const [name, setName] = useState(b?.name ?? '');
  const id = `gb-${b?.id ?? 'new'}`;
  return <ReadonlyFields><form className="flex flex-wrap gap-2 items-end" onSubmit={async (e: FormEvent) => { e.preventDefault(); if (await save(b?.id, { entity: 'body', name: name.trim(), ...(b ? { version: b.version } : {}) }) && !b) setName(''); }}>
    <div className="field !mb-0 flex-1 min-w-48"><label className="label" htmlFor={id}>{b ? 'Body name' : 'New governing body'}</label><input id={id} className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required /></div>
    <button className="btn btn-outline btn-sm" disabled={disabled}>{b ? 'Save' : 'Add body'}</button>
    <div className="w-full"><Msg m={msg} /></div>
  </form></ReadonlyFields>;
}

function TermForm({ g, t }: { g: Governance; t?: GovTerm }) {
  const { save, msg, disabled } = useSave();
  const [v, setV] = useState({ officeId: t?.officeId ?? '', holderId: t?.holderId ?? '', label: t?.label ?? '', startsAt: isoToUtcInput(t?.startsAt), endsAt: isoToUtcInput(t?.endsAt), status: t?.status ?? 'active' as St });
  const p = `gt-${t?.id ?? 'new'}`;
  return <ReadonlyFields><form className="grid gap-3 sm:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); if (await save(t?.id, { entity: 'term', ...v, holderId: v.holderId.trim(), startsAt: utcInputToIso(v.startsAt), endsAt: utcInputToIso(v.endsAt), ...(t ? { version: t.version } : {}) }) && !t) setV({ officeId: '', holderId: '', label: '', startsAt: '', endsAt: '', status: 'active' }); }}>
    <div className="field"><label className="label" htmlFor={`${p}-o`}>Office</label><select id={`${p}-o`} className="input" value={v.officeId} onChange={(e) => setV({ ...v, officeId: e.target.value })} required><option value="">Choose office</option>{g.offices.map((o) => <option key={o.id} value={o.id}>{govOfficeName(g.offices, o.id)}</option>)}</select></div>
    <div className="field"><label className="label" htmlFor={`${p}-l`}>Term label</label><input id={`${p}-l`} className="input" value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} maxLength={200} required /></div>
    <div className="field sm:col-span-2"><label className="label" htmlFor={`${p}-h`}>Officeholder account ID</label><input id={`${p}-h`} className="input" value={v.holderId} onChange={(e) => setV({ ...v, holderId: e.target.value })} aria-describedby={`${p}-h-hint`} maxLength={200} required /><p id={`${p}-h-hint`} className="hint">The member account of the person holding this term. Official replies must come from this holder.</p></div>
    <div className="field"><label className="label" htmlFor={`${p}-s`}>Starts (UTC)</label><input id={`${p}-s`} type="datetime-local" step={1} className="input" value={v.startsAt} onChange={(e) => setV({ ...v, startsAt: e.target.value })} required /></div>
    <div className="field"><label className="label" htmlFor={`${p}-e`}>Ends (exclusive, UTC)</label><input id={`${p}-e`} type="datetime-local" step={1} className="input" min={v.startsAt || undefined} value={v.endsAt} onChange={(e) => setV({ ...v, endsAt: e.target.value })} required /></div>
    <div className="field"><label className="label" htmlFor={`${p}-st`}>Status</label><select id={`${p}-st`} className="input" value={v.status} onChange={(e) => setV({ ...v, status: e.target.value as St })}><option value="active">Active</option><option value="revoked">Revoked</option></select></div>
    <div className="sm:col-span-2 grid gap-2"><Msg m={msg} /><div><button className="btn btn-outline btn-sm" disabled={disabled}>{t ? 'Save term' : 'Add term'}</button></div></div>
  </form></ReadonlyFields>;
}

function ElectionForm({ el }: { el?: GovElection }) {
  const { save, msg, disabled } = useSave();
  const [v, setV] = useState({ label: el?.label ?? '', electionDate: el?.electionDate?.slice(0, 10) ?? '', status: el?.status ?? 'active' as St });
  const p = `ge-${el?.id ?? 'new'}`;
  return <ReadonlyFields><form className="grid gap-3 sm:grid-cols-3 items-end" onSubmit={async (e) => { e.preventDefault(); if (await save(el?.id, { entity: 'election', ...v, ...(el ? { version: el.version } : {}) }) && !el) setV({ label: '', electionDate: '', status: 'active' }); }}>
    <div className="field"><label className="label" htmlFor={`${p}-l`}>Election label</label><input id={`${p}-l`} className="input" value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} maxLength={200} required /></div>
    <div className="field"><label className="label" htmlFor={`${p}-d`}>Election date</label><input id={`${p}-d`} type="date" className="input" value={v.electionDate} onChange={(e) => setV({ ...v, electionDate: e.target.value })} required /></div>
    <div className="field"><label className="label" htmlFor={`${p}-st`}>Status</label><select id={`${p}-st`} className="input" value={v.status} onChange={(e) => setV({ ...v, status: e.target.value as St })}><option value="active">Active</option><option value="revoked">Revoked</option></select></div>
    <div className="sm:col-span-3 grid gap-2"><Msg m={msg} /><div><button className="btn btn-outline btn-sm" disabled={disabled}>{el ? 'Save election' : 'Add election'}</button></div></div>
  </form></ReadonlyFields>;
}

function CandidacyForm({ g, c }: { g: Governance; c?: GovCandidacy }) {
  const { save, msg, disabled } = useSave();
  const [v, setV] = useState({ officeId: c?.officeId ?? '', electionId: c?.electionId ?? '', userId: c?.userId ?? '', label: c?.label ?? '', startsAt: isoToUtcInput(c?.startsAt), endsAt: isoToUtcInput(c?.endsAt), status: c?.status ?? 'active' });
  const p = `gc-${c?.id ?? 'new'}`;
  return <ReadonlyFields><form className="grid gap-3 sm:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); if (await save(c?.id, { entity: 'candidacy', ...v, userId: v.userId.trim(), startsAt: utcInputToIso(v.startsAt), endsAt: utcInputToIso(v.endsAt), ...(c ? { version: c.version } : {}) }) && !c) setV({ officeId: '', electionId: '', userId: '', label: '', startsAt: '', endsAt: '', status: 'active' }); }}>
    <div className="field"><label className="label" htmlFor={`${p}-o`}>Office sought</label><select id={`${p}-o`} className="input" value={v.officeId} onChange={(e) => setV({ ...v, officeId: e.target.value })} required><option value="">Choose office</option>{g.offices.map((o) => <option key={o.id} value={o.id}>{govOfficeName(g.offices, o.id)}</option>)}</select></div>
    <div className="field"><label className="label" htmlFor={`${p}-el`}>Election</label><select id={`${p}-el`} className="input" value={v.electionId} onChange={(e) => setV({ ...v, electionId: e.target.value })} required><option value="">Choose election</option>{g.elections.filter((x) => x.status === 'active' || x.id === v.electionId).map((x) => <option key={x.id} value={x.id}>{x.label} · {day(x.electionDate)}</option>)}</select></div>
    <div className="field"><label className="label" htmlFor={`${p}-u`}>Candidate member ID</label><input id={`${p}-u`} className="input" value={v.userId} onChange={(e) => setV({ ...v, userId: e.target.value })} required /></div>
    <div className="field"><label className="label" htmlFor={`${p}-l`}>Label</label><input id={`${p}-l`} className="input" value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} maxLength={200} required /></div>
    <div className="field"><label className="label" htmlFor={`${p}-s`}>Starts (UTC)</label><input id={`${p}-s`} type="datetime-local" step={1} className="input" value={v.startsAt} onChange={(e) => setV({ ...v, startsAt: e.target.value })} required /></div>
    <div className="field"><label className="label" htmlFor={`${p}-e`}>Ends (exclusive, UTC)</label><input id={`${p}-e`} type="datetime-local" step={1} className="input" value={v.endsAt} onChange={(e) => setV({ ...v, endsAt: e.target.value })} required /></div>
    <div className="field"><label className="label" htmlFor={`${p}-st`}>Status</label><select id={`${p}-st`} className="input" value={v.status} onChange={(e) => setV({ ...v, status: e.target.value })}><option value="active">Active</option><option value="revoked">Revoked</option></select></div>
    <div className="sm:col-span-2 grid gap-2"><Msg m={msg} /><div><button className="btn btn-outline btn-sm" disabled={disabled}>{c ? 'Save candidacy' : 'Add candidacy'}</button></div></div>
  </form></ReadonlyFields>;
}

function RevokeAuthority({ a }: { a: GovAuthority }) {
  const { save, msg, disabled } = useSave();
  const [reason, setReason] = useState('');
  const id = `ga-${a.id}-r`;
  return <ReadonlyFields><form className="flex flex-wrap gap-2 items-end" onSubmit={async (e) => { e.preventDefault(); if (await save(undefined, { entity: 'revoke-authority', authorityId: a.id, reason: reason.trim(), version: a.version })) setReason(''); }}>
    <div className="field !mb-0 flex-1 min-w-48"><label className="label" htmlFor={id}>Revocation reason</label><input id={id} className="input" value={reason} onChange={(e) => setReason(e.target.value)} minLength={10} maxLength={500} required aria-describedby={`${id}-h`} /><p id={`${id}-h`} className="hint">At least 10 characters.</p></div>
    <button className="btn btn-danger btn-sm" disabled={disabled || reason.trim().length < 10}>Revoke authority</button>
    <div className="w-full"><Msg m={msg} /></div>
  </form></ReadonlyFields>;
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return <details className="rule-thin pt-3" open={count > 0}><summary className="cursor-pointer font-display text-lg">{title} <span className="meta">({count})</span></summary><div className="mt-3 space-y-4">{children}</div></details>;
}

/** Administrator governance: bodies, terms, elections, candidacies and authority bindings. */
export function TownhallGovernance() {
  const q = useGovernance(true);
  const [edit, setEdit] = useState('');
  if (q.isLoading) return <Skeleton lines={5} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} title="Governance records could not be loaded" />;
  const g = q.data!;
  const toggle = (k: string) => setEdit(edit === k ? '' : k);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2"><p className="hint">Only records entered here exist. No names, dates or candidates are filled in for you.</p><button className="btn btn-ghost btn-sm" onClick={() => void q.refetch()} aria-label="Refresh governance records"><RotateCw size={14} /></button></div>
      <Section title="Governing bodies" count={g.bodies.length}>
        {g.bodies.length === 0 && <p className="hint">No bodies recorded.</p>}
        {g.bodies.map((b) => <BodyForm key={`${b.id}-${b.version}`} b={b} />)}
        <BodyForm />
      </Section>
      <Section title="Terms of office" count={g.terms.length}>
        {g.terms.length === 0 && <p className="hint">No terms recorded. Office and staff verification needs a term.</p>}
        <ul className="space-y-2">{g.terms.map((t) => <li key={t.id} className="panel p-3 text-sm">
          <div className="flex flex-wrap gap-2 items-center"><span className={`chip ${t.status === 'revoked' ? 'chip-bad' : ''}`}>{t.status}</span><strong>{t.label}</strong><span className="hint">{govOfficeName(g.offices, t.officeId)} · holder {t.holderId || 'not recorded'} · {instant(t.startsAt)} until {instant(t.endsAt)} (exclusive) · v{t.version}</span>
            <button className="btn btn-ghost btn-sm ml-auto" aria-expanded={edit === `t${t.id}`} onClick={() => toggle(`t${t.id}`)}>Edit</button></div>
          {edit === `t${t.id}` && <div className="mt-3"><TermForm key={t.version} g={g} t={t} /></div>}
        </li>)}</ul>
        <TermForm g={g} />
      </Section>
      <Section title="Elections" count={g.elections.length}>
        {g.elections.length === 0 && <p className="hint">No elections recorded.</p>}
        <ul className="space-y-2">{g.elections.map((el) => <li key={el.id} className="panel p-3 text-sm">
          <div className="flex flex-wrap gap-2 items-center"><span className={`chip ${el.status === 'revoked' ? 'chip-bad' : ''}`}>{el.status}</span><strong>{el.label}</strong><span className="hint">{day(el.electionDate)} · v{el.version}</span>
            <button className="btn btn-ghost btn-sm ml-auto" aria-expanded={edit === `e${el.id}`} onClick={() => toggle(`e${el.id}`)}>Edit</button></div>
          {edit === `e${el.id}` && <div className="mt-3"><ElectionForm key={el.version} el={el} /></div>}
        </li>)}</ul>
        <ElectionForm />
      </Section>
      <Section title="Candidacies" count={g.candidacies.length}>
        {g.candidacies.length === 0 && <p className="hint">No candidacies recorded. Campaign verification needs a candidacy.</p>}
        <ul className="space-y-2">{g.candidacies.map((c) => <li key={c.id} className="panel p-3 text-sm">
          <div className="flex flex-wrap gap-2 items-center"><span className={`chip ${c.status === 'revoked' ? 'chip-bad' : ''}`}>{c.status}</span><strong>{c.label}</strong><span className="hint">{govOfficeName(g.offices, c.officeId)} · {g.elections.find((x) => x.id === c.electionId)?.label ?? 'Election not listed'} · member {c.userId} · {instant(c.startsAt)} until {instant(c.endsAt)} (exclusive) · v{c.version}</span>
            <button className="btn btn-ghost btn-sm ml-auto" aria-expanded={edit === `c${c.id}`} onClick={() => toggle(`c${c.id}`)}>Edit</button></div>
          {edit === `c${c.id}` && <div className="mt-3"><CandidacyForm key={c.version} g={g} c={c} /></div>}
        </li>)}</ul>
        <CandidacyForm g={g} />
      </Section>
      <Section title="Verified authorities" count={g.authorities.length}>
        {g.authorities.length === 0 ? <Empty title="No authorities recorded" body="Record a verification below once a term or candidacy exists." /> :
          <ul className="space-y-2">{g.authorities.map((a) => <li key={a.id} className="panel p-3 text-sm space-y-2">
            <div className="flex flex-wrap gap-2 items-center">
              <span className={`chip ${a.effective ? 'chip-accent' : a.revokedAt ? 'chip-bad' : 'chip-warn'}`}>{a.effective ? 'Effective now' : a.revokedAt ? 'Revoked' : 'Not current'}</span>
              <strong>member {a.userId}</strong><span>{a.affiliation} · {govOfficeName(g.offices, a.officeId)}</span>
            </div>
            <p className="hint">{a.termId ? `Term: ${g.terms.find((t) => t.id === a.termId)?.label ?? 'not listed'}` : a.candidacyId ? `Candidacy: ${g.candidacies.find((c) => c.id === a.candidacyId)?.label ?? 'not listed'}` : 'No binding'} · valid {instant(a.validFrom)} until {instant(a.validUntil)} (exclusive) · v{a.version}</p>
            <p className="hint">Method: {a.verificationMethod} · {/^https:\/\//i.test(a.verificationSource) ? <a className="underline" href={a.verificationSource} target="_blank" rel="noopener noreferrer">verification source</a> : 'source not a valid HTTPS link'}</p>
            {!a.effective && a.statusReason && <p className="hint" data-testid={`text-authority-status-${a.id}`}>Why not current: {a.statusReason}</p>}
            {a.revokedAt && <p className="hint">Revoked {instant(a.revokedAt)}{a.reason ? `: ${a.reason}` : ''}</p>}
            {!a.revokedAt && <RevokeAuthority key={a.version} a={a} />}
          </li>)}</ul>}
      </Section>
      <Section title="History" count={g.history.length}>
        {g.history.length === 0 ? <p className="hint">No governance changes recorded.</p> :
          <ol className="space-y-1 text-sm">{g.history.map((h) => <li key={h.id} className="meta">{fmtDate(h.createdAt, 'MMM d, yyyy h:mm a')} · {h.action} · {h.target}{detailText(h.detail) ? <> · <code className="break-all">{detailText(h.detail)}</code></> : null}</li>)}</ol>}
      </Section>
    </div>
  );
}
