import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { ShieldCheck, Lock } from 'lucide-react';
import { Page, PageHead, Skeleton, ErrorState, Empty, Notice } from '@/components/shell';
import { ConfirmDialog } from '@/components/parts';
import {ReadonlyFields} from '@/components/readonly';
import { useAct, useReadonly, errMsg, fmtDate } from '@/lib/fs';
import { useToast } from '@/hooks/use-toast';
import { ELIG_KEY, useReviewer, useQueue, useInspect, useAssignments, useRefreshEligibility, ACT, evidenceUrl, STATUS_LABEL, statusChip, APPEAL_REASONS, type Appeal, type Policy, type Decision } from '@/lib/eligibility';
import { RetentionNotice } from '@/pages/eligibility-applicant';
import { setQueryParam } from '@/lib/fs';

const P_REASONS = ['accepted', 'missing', 'participation', 'mismatch', 'redaction', 'policy'] as const;
const R_REASONS = ['accepted', 'missing', 'residency', 'mismatch', 'redaction', 'policy'] as const;

export function EligibilityAdmin() {
  const r = useReviewer();
  const q = useQueue(r.allowed);
  const [sel, setSelState] = useState(() => new URLSearchParams(window.location.search).get('id') || '');
  const setSel = (id: string) => { setSelState(id); setQueryParam('id', id || null); };
  if (r.isLoading) return <Page><Skeleton lines={6} /></Page>;
  if (!r.allowed) return (
    <Page narrow>
      <PageHead kicker="Eligibility review" title="Restricted workspace" lede={!r.staff ? 'Only owners and administrators can review eligibility evidence.' : 'Verify two-factor in this session to open the review workspace.'} />
      {r.staff && <Link href="/account/security" className="btn btn-ink"><ShieldCheck size={15} />Verify two-factor</Link>}
    </Page>
  );
  return (
    <Page>
      <PageHead kicker="Dedicated reviewer workspace" title="Eligibility review" lede="Separate decisions for participation and residency. Every review deletes source evidence. Member approval is its own step." />
      <div className="flex flex-wrap gap-2 mb-6"><Link href="/admin/prelaunch" className="btn btn-ghost btn-sm">Back to prelaunch administration</Link></div>
      {q.isLoading ? <Skeleton lines={8} /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data && (
        <div className="space-y-10">
          <RetentionNotice retention={q.data.retention} />
          {r.owner && q.data.retention.intakeAvailable && <AssignmentPanel />}
          <div className="grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] gap-8">
            <section aria-labelledby="eq-h">
              <h2 id="eq-h" className="font-display text-2xl rule pt-3 mb-3">Queue <span className="meta">refreshes every 15s</span></h2>
              {q.data.items.length === 0 ? <Empty title="No applications" body="Only cases currently assigned to you appear here." /> : (
                <ul className="divide-y divide-border">{q.data.items.map((a) => (
                  <li key={a.id}><button className={`w-full text-left py-3 px-2 flex flex-wrap gap-2 justify-between items-center ${sel === a.id ? 'bg-accent/10' : 'hover:bg-muted'}`} aria-pressed={sel === a.id} onClick={() => setSel(a.id)} data-testid={`button-queue-${a.id}`}>
                    <span><span className="font-mono text-xs">{a.id.slice(0, 8)}</span> <span className="meta">v{a.policyVersion}{a.electionYear != null ? ` · ${a.electionYear} ${a.electionType ?? ''}` : ''}</span></span>
                    <span className={`chip ${statusChip(a.status)}`}>{STATUS_LABEL[a.status] ?? a.status}</span>
                  </button></li>
                ))}</ul>
              )}
            </section>
            <section aria-live="polite">
              {sel && q.data.items.some(item => item.id === sel) ? <Inspector key={sel} onDone={() => setSel('')} id={sel} applicantId={q.data.items.find((i) => i.id === sel)?.applicantId ?? ''} policy={q.data.policy} reasons={q.data.reasons} intakeAvailable={q.data.retention.intakeAvailable} self={q.data.items.find((i) => i.id === sel)?.applicantId === r.me?.id} /> : <p className="hint">Select an application to inspect it. Inspection is audited.</p>}
            </section>
          </div>
          {r.owner && <PolicyEditor policy={q.data.policy} />}
        </div>
      )}
    </Page>
  );
}

function Inspector({ id, applicantId, policy, reasons, self, onDone, intakeAvailable }: { onDone: () => void; id: string; applicantId: string; policy: Policy; reasons: Record<string, string>; self: boolean; intakeAvailable: boolean }) {
  const q = useInspect(id, true);
  if (q.isLoading) return <Skeleton lines={6} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return null;
  const a = q.data.application;
  return (
    <div className="panel p-6 space-y-5" data-testid="panel-inspect">
      <div className="flex flex-wrap justify-between gap-2"><h2 className="font-display text-2xl">Application {a.id.slice(0, 8)}</h2><span className={`chip ${statusChip(a.status)}`}>{STATUS_LABEL[a.status] ?? a.status}</span></div>
      <dl className="meta grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {a.electionYear != null && <><dt>Event</dt><dd>{a.electionYear} {a.electionType ?? ''}</dd></>}<dt>Jurisdiction</dt><dd>{a.jurisdiction || 'cleared'}</dd>
        <dt>Policy</dt><dd>v{a.policyVersion}{a.policyVersion !== policy.version ? ' (superseded)' : ''}</dd><dt>Revision</dt><dd>{a.revision}</dd>
        {a.expiresAt && <><dt>Expires</dt><dd>{fmtDate(a.expiresAt)}</dd></>}
      </dl>
      {!['draft','submitted'].includes(a.status) || q.data.sources.length === 0 ? <p className="hint">No source evidence remains.</p> : (
        <div className="grid sm:grid-cols-2 gap-4">{q.data.sources.map((s) => (
          <figure key={s.id} className="border border-border rounded-md p-2">
            {s.state === 'ready' ? <img src={evidenceUrl(s.id)} alt={`Redacted ${s.category} evidence`} className="w-full max-h-[420px] object-contain bg-muted" referrerPolicy="no-referrer" /> : <p className="hint p-4">Upload not confirmed.</p>}
            <figcaption className="meta mt-1 capitalize">{s.category} · {s.state}</figcaption>
          </figure>
        ))}</div>
      )}
      {a.status === 'submitted' && (self ? <Notice tone="warn">Self-review is not allowed.</Notice> : intakeAvailable ? <ReviewForm onDone={onDone} id={id} revision={a.revision} reasons={reasons} /> : <Notice tone="warn">Eligibility decisions are unavailable outside isolated automated fixtures.</Notice>)}
      {!!q.data.appeals?.length && <AppealReview id={a.id} appeals={q.data.appeals} enabled={intakeAvailable && !self} />}
      {a.status === 'accepted' && applicantId && <MemberApproval applicantId={applicantId} />}
    </div>
  );
}


/** These controls are available only in the guarded synthetic workflow. */
function AssignmentPanel() {
  const q = useAssignments(true);
  const {run,pending}=useAct();
  const readonly=useReadonly();
  const refresh=useRefreshEligibility();
  const [caseId,setCaseId]=useState('');
  const [reviewer,setReviewer]=useState('');
  const [message,setMessage]=useState('');
  const [error,setError]=useState(false);
  const selected=q.data?.items.find(item=>item.id===caseId);
  async function change(reviewerId:string,assigned:boolean) {
    if(!selected||!reviewerId||readonly)return;
    try {
      const r=await run(ACT('assign'),selected.id,{reviewerId,assigned});
      if(!r.ok)throw new Error(r.message);
      setError(false);setMessage(assigned?'Reviewer assigned.':'Reviewer assignment revoked.');
    }catch(e){setError(true);setMessage(errMsg(e));}
    finally{refresh();}
  }
  return <section className="panel p-5 space-y-4" aria-labelledby="assignment-heading">
    <h2 id="assignment-heading" className="font-display text-2xl">Case reviewer assignments</h2>
    <p className="hint">Assign only active MFA-enrolled staff. Assignment is case-specific and never grants membership or opens the community. Synthetic fixture only.</p>
    {q.isLoading?<Skeleton lines={3}/>:q.error?<ErrorState error={q.error} onRetry={()=>q.refetch()}/>:<>
      <div className="field"><label className="label" htmlFor="assignment-case">Case</label>
        <select id="assignment-case" className="input" data-testid="assignment-case" value={caseId} onChange={e=>{setCaseId(e.target.value);setReviewer('');setMessage('');}}>
          <option value="">Select case</option>{q.data?.items.map(item=><option key={item.id} value={item.id}>{item.id.slice(0,8)} · {STATUS_LABEL[item.status]??item.status}</option>)}
        </select></div>
      {selected&&<>
        <div className="field"><label className="label" htmlFor="assignment-reviewer">Reviewer</label>
          <select id="assignment-reviewer" className="input" data-testid="assignment-reviewer" value={reviewer} onChange={e=>setReviewer(e.target.value)}>
            <option value="">Select active reviewer</option>{q.data?.reviewers.filter(r=>!selected.reviewers.includes(r.id)).map(r=><option key={r.id} value={r.id}>{r.name}</option>)}
          </select></div>
        <button type="button" className="btn btn-ink" disabled={readonly||pending||!reviewer} onClick={()=>void change(reviewer,true)} data-testid="assignment-add">Assign reviewer</button>
        <h3 className="font-medium">Current assignments</h3>
        {!selected.reviewers.length?<p className="hint">No assigned reviewers.</p>:<ul className="space-y-2">{selected.reviewers.map(id=><li key={id} className="flex flex-wrap gap-2 items-center justify-between">
          <span>{q.data?.reviewers.find(r=>r.id===id)?.name??'Previously assigned reviewer'}</span>
          <button type="button" className="btn btn-outline btn-sm" disabled={readonly||pending} onClick={()=>void change(id,false)} aria-label={'Revoke reviewer '+(q.data?.reviewers.find(r=>r.id===id)?.name??id.slice(0,8))}>Revoke</button></li>)}</ul>}
      </>}
    </>}
    <div aria-live="polite">{message&&<Notice tone={error?'bad':'ok'}>{message}</Notice>}</div>
  </section>;
}
function AppealReview({id,appeals,enabled}:{id:string;appeals:Appeal[];enabled:boolean}){
  const {run,pending}=useAct(),readonly=useReadonly(),refresh=useRefreshEligibility();
  const [message,setMessage]=useState(''),[error,setError]=useState(false);
  const [resolution,setResolution]=useState<'upheld'|'reopened'|null>(null);
  return <section className="space-y-3 border-t border-border pt-4" aria-label="Appeal review">
    <h3 className="font-display text-xl">Appeal review</h3>
    {appeals.map(a=><div key={a.id} className="space-y-2">
      <p>{APPEAL_REASONS[a.reason]??'Review concern'} · <strong className="capitalize">{a.state}</strong></p>
      {a.state==='pending'&&(enabled&&a.canResolve?<div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-outline" disabled={readonly||pending} onClick={()=>setResolution('upheld')}>Uphold decision</button>
        <button type="button" className="btn btn-ink" disabled={readonly||pending} onClick={()=>setResolution('reopened')} data-testid="appeal-reopen">Reopen review</button>
      </div>:<p className="hint">A different assigned reviewer must resolve this appeal.</p>)}
    </div>)}
    <div aria-live="polite">{message&&<Notice tone={error?'bad':'ok'}>{message}</Notice>}</div>
    <ConfirmDialog open={resolution!==null} onOpenChange={open=>{if(!open)setResolution(null);}} title="Resolve this appeal?" body="Reopening requires a fresh review. It never restores deleted evidence or grants admission." confirmLabel="Resolve appeal"
      onConfirm={async()=>{if(!resolution||readonly)return;try{const r=await run(ACT('appeal-review'),id,{resolution});if(!r.ok)throw Error(r.message);setError(false);setMessage(r.message);}catch(e){setError(true);setMessage(errMsg(e));throw e;}finally{refresh();}}}/>
  </section>;
}

function ReviewForm({ id, revision, reasons, onDone }: { onDone: () => void; id: string; revision: number; reasons: Record<string, string> }) {
  const { run, pending } = useAct();
  const readonly = useReadonly();
  const qc = useQueryClient();
  const refresh = useRefreshEligibility();
  const { toast } = useToast();
  const [v, setV] = useState({ participation: '' as Decision | '', participationReason: '', residency: '' as Decision | '', residencyReason: '' });
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState('');
  const match = (d: string, why: string) => !!d && !!why && (d === 'accepted') === (why === 'accepted');
  function check(e: FormEvent) {
    e.preventDefault();
    if (!match(v.participation, v.participationReason) || !match(v.residency, v.residencyReason)) { setErr('Choose a decision and a matching reason for both requirements.'); return; }
    setErr(''); setOpen(true);
  }
  const block = (k: 'participation' | 'residency', list: readonly string[]) => (
    <fieldset disabled={readonly} className="border border-border rounded-md p-4 space-y-3"><legend className="label px-1 capitalize">{k}</legend>
      <div className="flex flex-wrap gap-3">{(['accepted', 'correction', 'denied'] as const).map((d) => (
        <label key={d} className="flex gap-2 items-center text-sm"><input type="radio" name={`d-${k}`} checked={v[k] === d} onChange={() => setV({ ...v, [k]: d, [`${k}Reason`]: d === 'accepted' ? 'accepted' : v[`${k}Reason`] === 'accepted' ? '' : v[`${k}Reason`] })} data-testid={`radio-${k}-${d}`} />{d}</label>
      ))}</div>
      <div className="field"><label className="label" htmlFor={`rs-${k}`}>Reason shown to applicant</label>
        <select id={`rs-${k}`} className="input" value={v[`${k}Reason`]} onChange={(e) => setV({ ...v, [`${k}Reason`]: e.target.value })} data-testid={`select-${k}-reason`}>
          <option value="">Choose</option>{list.filter((r) => (v[k] === 'accepted') === (r === 'accepted')).map((r) => <option key={r} value={r}>{reasons[r] ?? r}</option>)}
        </select></div>
    </fieldset>
  );
  return (
    <form onSubmit={check} className="space-y-4" noValidate>
      <h3 className="font-display text-xl rule pt-3">Decisions</h3>
      {block('participation', P_REASONS)}{block('residency', R_REASONS)}
      {err && <Notice tone="bad">{err}</Notice>}
      <button className="btn btn-ink" disabled={pending || readonly} data-testid="button-review-save">Save decisions</button>
      <ConfirmDialog open={open} onOpenChange={setOpen} title="Save both decisions?" body="Source evidence is deleted immediately, including for correction or denial. Membership stays pending until a separate approval." confirmLabel="Save and delete evidence"
        onConfirm={async () => { try { const r = await run(ACT('review'), id, { revision, ...v }); if (!r.ok) throw new Error(r.message); onDone(); qc.removeQueries({ queryKey: [...ELIG_KEY, 'inspect', id] }); toast({ title: r.message }); } catch (x) { throw new Error(errMsg(x)); } finally { refresh(); } }} />
    </form>
  );
}

function MemberApproval({ applicantId }: { applicantId: string }) {
  const { run } = useAct();
  const readonly = useReadonly();
  const refresh = useRefreshEligibility();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  return (
    <div className="border-t border-border pt-4 space-y-2">
      <p className="hint">Eligibility accepted. Approval records "Member approved" only; the community stays closed.</p>
      <button className="btn btn-outline btn-sm" disabled={readonly} onClick={() => setOpen(true)} data-testid="button-member-approve">Approve membership</button>
      <ConfirmDialog open={open} onOpenChange={setOpen} title="Mark Member approved?" body="Requires current-policy accepted evidence and verified email. Roles and community closure are unchanged." confirmLabel="Approve"
        onConfirm={async () => { try { const r = await run('prelaunch-membership', applicantId, { approval: 'approved' }); if (!r.ok) throw new Error(r.message); toast({ title: r.message }); } finally { refresh(); } }} />
    </div>
  );
}

function PolicyEditor({ policy }: { policy: Policy }) {
  const { run } = useAct();
  const readonly = useReadonly();
  const refresh = useRefreshEligibility();
  const { toast } = useToast();
  const [f, setF] = useState({ years: policy.rules.years.join(', '), participationRequired: policy.rules.participationRequired, residencyRequired: policy.rules.residencyRequired, municipality: policy.rules.municipality, party: policy.rules.party, reason: '', ack: false });
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const years = f.years.split(/[\s,]+/).filter(Boolean).map(Number);
  function check(e: FormEvent) {
    e.preventDefault();
    if ((f.participationRequired && !years.length) || years.length > 20 || years.some((y) => !Number.isInteger(y) || y < 1900 || y > 2200)) { setErr('List up to 20 valid years; participation review requires at least one.'); return; }
    if (f.municipality.trim().length < 2 || f.party.trim().length < 2) { setErr('Enter the configured locality and participation label.'); return; }
    if (f.reason.trim().length < 10) { setErr('Give a reason of at least 10 characters.'); return; }
    if (!f.ack) { setErr('Acknowledge that earlier eligibility is invalidated.'); return; }
    setErr(''); setOpen(true);
  }
  return (
    <ReadonlyFields><form onSubmit={check} className="panel p-6 space-y-4" noValidate aria-labelledby="pe-h">
      <h2 id="pe-h" className="font-display text-2xl flex gap-2 items-center"><Lock size={18} />Eligibility policy <span className="meta">v{policy.version} · owner only</span></h2>
      <div className="field"><label className="label" htmlFor="pe-years">Qualifying years</label><input id="pe-years" className="input font-mono" value={f.years} onChange={(e) => setF({ ...f, years: e.target.value })} data-testid="input-policy-years" /></div>
      <div className="field"><label className="label" htmlFor="pe-mun">Municipality (city limits)</label><input id="pe-mun" className="input" maxLength={100} value={f.municipality} onChange={(e) => setF({ ...f, municipality: e.target.value })} data-testid="input-policy-municipality" /></div>
      <div className="field"><label className="label" htmlFor="pe-party">Participation group label</label><input id="pe-party" className="input" maxLength={100} value={f.party} onChange={(e) => setF({ ...f, party: e.target.value })} /></div>
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={f.participationRequired} onChange={(e) => setF({ ...f, participationRequired: e.target.checked })} data-testid="checkbox-policy-participation" />Participation evidence required</label>
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={f.residencyRequired} onChange={(e) => setF({ ...f, residencyRequired: e.target.checked })} data-testid="checkbox-policy-residency" />Residency evidence required</label>
      <div className="field"><label className="label" htmlFor="pe-reason">Reason for change</label><textarea id="pe-reason" className="input" maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} data-testid="input-policy-reason" /></div>
      <label className="flex gap-2 text-sm items-start"><input type="checkbox" className="mt-1" checked={f.ack} onChange={(e) => setF({ ...f, ack: e.target.checked })} data-testid="checkbox-policy-ack" />I understand a new version invalidates all earlier eligibility. Nobody is grandfathered.</label>
      {err && <Notice tone="bad">{err}</Notice>}
      <button className="btn btn-danger" disabled={readonly} data-testid="button-policy-save">Save new version</button>
      <ConfirmDialog open={open} onOpenChange={setOpen} typed="NEW POLICY" title={`Publish policy v${policy.version + 1}?`} body="Earlier applications and approvals stop establishing eligibility. The community remains closed." confirmLabel="Save version"
        onConfirm={async () => { try { const r = await run(ACT('policy-update'), undefined, { version: policy.version, rules: { years, participationRequired: f.participationRequired, residencyRequired: f.residencyRequired, municipality: f.municipality.trim(), party: f.party.trim() }, reason: f.reason.trim(), acknowledgeInvalidation: true }); if (!r.ok) throw new Error(r.message); toast({ title: r.message }); setF((x) => ({ ...x, reason: '', ack: false })); } finally { refresh(); } }} />
    </form></ReadonlyFields>
  );
}
