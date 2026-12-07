import { useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'wouter';
import { useEffect } from 'react';
import { FileCheck2, Upload, ShieldAlert, ExternalLink } from 'lucide-react';
import { Page, PageHead, Skeleton, ErrorState, Notice } from '@/components/shell';
import { ConfirmDialog } from '@/components/parts';
import { useAct, useMe, useReadonly, errMsg, fmtDate } from '@/lib/fs';
import { useToast } from '@/hooks/use-toast';
import { useEligibilityPolicy, useMine, useRefreshEligibility, ACT, FILE_TYPES, MAX_BYTES, LIVE, evidenceUrl, STATUS_LABEL, statusChip, APPEAL_REASONS, type Mine, type Source, type Policy, type Retention } from '@/lib/eligibility';

export function RetentionNotice({ retention }: { retention: Retention }) {
  return (
    <div className="space-y-2" data-testid="text-eligibility-retention">
      {!retention.intakeAvailable ? <Notice tone="warn"><strong>Applications and evidence uploads are unavailable.</strong> {retention.unavailableReason}</Notice> : retention.evidenceIntakeAvailable ? <Notice tone="warn"><strong>Isolated automated fixture.</strong> Fictional test images only. Do not upload real records.</Notice> : <Notice tone="info"><strong>No source documents required.</strong> You can request membership review under the current policy. Do not supply personal records; document uploads and reads remain unavailable.</Notice>}
      <p className="hint">{retention.text}</p>
    </div>
  );
}

export function RequirementSummary({ policy }: { policy?: Policy }) {
  const r = policy?.rules;
  const needP = !!r?.participationRequired, needR = !!r?.residencyRequired;
  return (
    <div className="panel p-5 text-sm space-y-2" data-testid="text-eligibility-requirements">
      <p className="kicker">What membership review needs{policy ? ` · policy v${policy.version}` : ''}</p>
      <ul className="list-disc pl-5 space-y-1.5">
        {needP && <li><strong>Participation in {r?.groupLabel}:</strong> {r?.participationInstructions} One configured event is enough.</li>}
        {needP && <li><strong>Qualifying events:</strong> {r?.qualifyingEvents.map(e => [e.label, e.cycle, e.jurisdiction].filter(Boolean).join(' · ')).join('; ')}.</li>}
        {needR && <li><strong>Residency in {r?.residencyJurisdiction}:</strong> {r?.residencyInstructions}</li>}
        {!needP && !needR && policy && <li>The current policy requires no evidence images. Consent and human review are still required.</li>}
        <li>Verify your email first.{(needP || needR) && ' PNG, JPEG or WebP, 3 MiB or less.'} A self-declaration alone cannot admit anyone.</li>
        {r?.effectiveFrom && <li>Policy takes effect: {fmtDate(r.effectiveFrom)}.</li>}
        {r?.effectiveUntil && <li>Policy and eligibility under it end: {fmtDate(r.effectiveUntil)}.</li>}
        {r?.renewAfterDays && <li>Fresh review is required {r.renewAfterDays} days after acceptance, or when the policy ends or changes, whichever comes first.</li>}
      </ul>
      {policy && !policy.active && <Notice tone="warn">This policy is not currently effective. Applications and admission are unavailable. Existing withdrawal and appeal paths remain available under their usual access rules.</Notice>}
      <p className="hint">Your public display name stays a pseudonym. Reviewers record eligibility outcomes; newsletter signup is separate. Approval does not open the community.</p>
    </div>
  );
}

/** Live, owner-versioned policy summary plus the full path to membership. */
export function LiveRequirements() {
  const q = useEligibilityPolicy();
  return (
    <div className="space-y-3" data-testid="live-requirements">
      {q.isLoading ? <Skeleton lines={3} /> : q.error ? <Notice tone="warn">The current eligibility policy could not be loaded. Admission is unavailable until it is configured.</Notice> : <RequirementSummary policy={q.data?.policy} />}
      <PathNotice policy={q.data?.policy} />
      <Link href="/account/eligibility" className="btn btn-outline btn-sm" data-testid="link-eligibility">Membership application</Link>
    </div>
  );
}
export function PathNotice({ policy }: { policy?: Policy }) {
  const r = policy?.rules;
  const ev = !r ? 'participation and residency evidence each accepted by a reviewer (as the current policy requires)' : [r.participationRequired && 'participation evidence accepted by a reviewer', r.residencyRequired && 'residency evidence accepted by a reviewer'].filter(Boolean).join(', ') || 'a reviewer decision under the current policy (no evidence images are currently required)';
  return <Notice tone="info"><span data-testid="text-membership-path">Membership needs separate steps: your email independently verified, {ev}, then a separate administrator approval. Even then the whole community stays closed until it opens.</span></Notice>;
}

export function EligibilityApplicant() {
  const { data: me, isLoading: meLoading } = useMe();
  const [, nav] = useLocation();
  useEffect(() => { if (me && !me.authenticated) nav('/account/login?returnTo=/account/eligibility', { replace: true }); }, [me, nav]);
  const q = useMine();
  if (meLoading || !me) return <Page narrow><Skeleton lines={6} /></Page>;
  if (!me.authenticated) return null;
  return (
    <Page narrow>
      <PageHead kicker="Private membership review" title="Membership application" lede="Voluntary, private and reviewed by a person under the current policy. Nothing here appears on your public profile." />
      <div className="mb-6"><Link href="/account" className="btn btn-ghost btn-sm">Back to your account</Link></div>
      {q.isLoading ? <div aria-busy="true"><Skeleton lines={8} /></div> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data ? <Body d={q.data} /> : null}
    </Page>
  );
}

function Body({ d }: { d: Mine }) {
  const a = d.application;
  const live = !!a && LIVE.includes(a.status);
  return (
    <div className="space-y-8">
      <RetentionNotice retention={d.retention} />
      <RequirementSummary policy={d.policy} />
      <PathNotice policy={d.policy} />
      {!d.emailVerified && <Notice tone="warn">Verify your email before applying for membership. <Link href="/account/security" className="underline">Go to security</Link>.</Notice>}
      {a && <StatusPanel d={d} />}
      {a && (a.status === 'denied' || !!d.appeals?.length) && <ApplicantAppeal d={d} />}
      {d.retention.evidenceIntakeAvailable && (d.policy.rules.participationRequired || d.policy.rules.residencyRequired) && d.policy.active && a && live && a.status === 'draft' && <Evidence d={d} />}
      {d.retention.intakeAvailable && d.policy.active && (!a || !live) && !d.appeals?.some(a=>a.state==='pending') && d.emailVerified && <StartForm key={d.policy.version} policy={d.policy} again={!!a} />}
    </div>
  );
}


function ApplicantAppeal({d}:{d:Mine}) {
  const {run,pending}=useAct(),readonly=useReadonly(),refresh=useRefreshEligibility();
  const [reason,setReason]=useState<keyof typeof APPEAL_REASONS>('procedure');
  const [message,setMessage]=useState(''),[error,setError]=useState(false);
  async function submit(e:FormEvent){
    e.preventDefault();
    if(!d.application||readonly||!d.retention.intakeAvailable)return;
    try{const r=await run(ACT('appeal'),d.application.id,{reason});if(!r.ok)throw Error(r.message);setError(false);setMessage(r.message);}
    catch(e){setError(true);setMessage(errMsg(e));}
    finally{refresh();}
  }
  return <section className="panel p-5 space-y-3" aria-labelledby="applicant-appeal-heading">
    <h2 id="applicant-appeal-heading" className="font-display text-2xl">Appeal a decision</h2>
    {!!d.appeals?.length?d.appeals.map(a=><div key={a.id}><p>{APPEAL_REASONS[a.reason]??'Review concern'} · <strong className="capitalize" data-testid="appeal-status">{a.state}</strong></p>
      <p className="hint">An appeal is not membership approval. Deleted evidence is not restored.</p></div>):
      d.retention.intakeAvailable&&d.emailVerified&&d.application?.status==='denied'?<form className="space-y-3" onSubmit={submit}>
        <p className="hint">Request an independent review using a structured reason. Do not include personal records.</p>
        <label className="label" htmlFor="appeal-reason">Reason for appeal</label>
        <select className="input" id="appeal-reason" value={reason} onChange={e=>setReason(e.target.value as keyof typeof APPEAL_REASONS)}>{Object.entries(APPEAL_REASONS).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select>
        <button className="btn btn-ink" type="submit" disabled={pending||readonly} data-testid="appeal-submit">Request independent review</button>
      </form>:<Notice tone="warn">A new appeal is unavailable under the current policy or application state.</Notice>}
    <div aria-live="polite">{message&&<Notice tone={error?'bad':'ok'}>{message}</Notice>}</div>
  </section>;
}

function StatusPanel({ d }: { d: Mine }) {
  const a = d.application!;
  const { run, pending } = useAct();
  const refresh = useRefreshEligibility();
  const { toast } = useToast();
  const [withdraw, setWithdraw] = useState(false);
  const live = LIVE.includes(a.status);
  const stale = a.policyVersion !== d.policy.version;
  const req = (['participation', 'residency'] as const).filter((k) => k === 'participation' ? d.policy.rules.participationRequired : d.policy.rules.residencyRequired);
  const ready = req.every((k) => d.sources.some((s) => s.category === k && s.state === 'ready'));
  async function submit() {
    try { const r = await run(ACT('submit'), a.id); toast({ title: r.ok ? r.message : 'Not submitted', description: r.ok ? undefined : r.message, variant: r.ok ? undefined : 'destructive' }); }
    catch (x) { toast({ title: 'Not submitted', description: errMsg(x), variant: 'destructive' }); }
    finally { refresh(); }
  }
  return (
    <section className="panel p-6 space-y-4" aria-labelledby="el-status" data-testid="status-eligibility">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <h2 id="el-status" className="font-display text-2xl">Your application</h2>
        <span className={`chip ${statusChip(a.status)}`} data-testid="text-eligibility-status">{STATUS_LABEL[a.status] ?? a.status}</span>
      </div>
      <dl className="meta grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {(a.qualifyingEventId || a.electionYear != null) && <><dt>Event</dt><dd>{a.qualifyingEventLabel ?? a.qualifyingEventId ?? `${a.electionYear} ${a.electionType ?? ''}`}</dd></>}
        <dt>Policy</dt><dd>v{a.policyVersion}{stale ? ' (superseded)' : ''}</dd>
        {a.expiresAt && live && <><dt>Application expires</dt><dd>{fmtDate(a.expiresAt)}</dd></>}
        {a.reviewedAt && <><dt>Reviewed</dt><dd>{fmtDate(a.reviewedAt)}</dd></>}
        {a.status === 'accepted' && a.validUntil && <><dt>Eligibility ends</dt><dd>{fmtDate(a.validUntil)}</dd></>}
      </dl>
      {(a.participation || a.residency) && (
        <div className="grid sm:grid-cols-2 gap-3">
          {([['Participation', a.participation, a.participationReason], ['Residency', a.residency, a.residencyReason]] as const).map(([l, v, why]) => (
            <div key={l} className="border border-border rounded-md p-3" data-testid={`text-decision-${l.toLowerCase()}`}>
              <p className="kicker">{l}</p><p className="font-medium capitalize">{!v || v === 'pending' ? 'not decided' : v}</p>{why && <p className="hint mt-1">{why}</p>}
            </div>
          ))}
        </div>
      )}
      {a.status === 'accepted' && (a.eligibilityCurrent ? <Notice tone="ok">Eligibility is current. Member approval is a separate step by an administrator, and the community stays closed until it opens. Policy changes and any review deadline require a new application.</Notice> : <Notice tone="warn">This acceptance no longer establishes current eligibility. A new application and review are required before admission.</Notice>)}
      {a.status === 'correction' && <Notice tone="warn">Review requested a new application. {d.retention.intakeAvailable ? 'Start a corrected application below.' : 'New applications and replacement uploads are currently unavailable.'}</Notice>}
      {(a.status === 'denied' || a.status === 'expired' || a.status === 'withdrawn') && <p className="hint">Any active source evidence was deleted when this application ended. {d.retention.intakeAvailable ? 'You can start a new application below.' : 'New applications and replacement uploads are currently unavailable.'}</p>}
      {stale && live && <Notice tone="warn">The policy changed. Withdraw this application and apply under the current policy.</Notice>}
      {a.status === 'submitted' && <p className="hint">Awaiting private human review. This page refreshes every 15 seconds.</p>}
      {(live || a.status === 'accepted') && (
        <div className="flex flex-wrap gap-2">
          {d.retention.intakeAvailable && a.status === 'draft' && <button className="btn btn-ink" disabled={pending || !ready || stale || !d.policy.active} onClick={submit} data-testid="button-eligibility-submit"><FileCheck2 size={15} />Submit for review</button>}
          <button className="btn btn-outline" disabled={pending} onClick={() => setWithdraw(true)} data-testid="button-eligibility-withdraw">{a.status === 'accepted' ? 'Withdraw accepted eligibility' : 'Withdraw application'}</button>
        </div>
      )}
      {a.status === 'draft' && !ready && <p className="hint">Submission needs a confirmed image for each required item. To replace an image, withdraw this draft and start again.</p>}
      <ConfirmDialog open={withdraw} onOpenChange={setWithdraw} title="Withdraw this application?" body={a.status === 'accepted' ? 'This ends your accepted eligibility and returns membership to pending. Source evidence was already deleted at review. You can start a new application later.' : 'Uploaded evidence is deleted before this completes. Your membership returns to pending. You can start a new application afterward.'} confirmLabel="Withdraw"
        onConfirm={async () => { try { const r = await run(ACT('withdraw'), a.id); if (!r.ok) throw new Error(r.message); toast({ title: r.message }); } finally { refresh(); } }} />
    </section>
  );
}

function Evidence({ d }: { d: Mine }) {
  const req = (['participation', 'residency'] as const).filter((k) => k === 'participation' ? d.policy.rules.participationRequired : d.policy.rules.residencyRequired);
  return (
    <section className="space-y-4" aria-labelledby="el-ev">
      <h2 id="el-ev" className="font-display text-2xl rule pt-3">Evidence</h2>
      {req.map((k) => <Slot key={k} appId={d.application!.id} category={k} source={d.sources.find((s) => s.category === k)} instructions={k === 'participation' ? d.policy.rules.participationInstructions : d.policy.rules.residencyInstructions} />)}
    </section>
  );
}

function Slot({ appId, category, source, instructions }: { appId: string; category: 'participation' | 'residency'; source?: Source; instructions: string }) {
  const { run } = useAct();
  const refresh = useRefreshEligibility();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const id = `el-file-${category}`;
  async function upload(file: File) {
    setErr('');
    if (!(FILE_TYPES as readonly string[]).includes(file.type)) { setErr('Use a PNG, JPEG or WebP image.'); return; }
    if (file.size > MAX_BYTES || file.size < 1) { setErr('The image must be 3 MiB or less.'); return; }
    setBusy(true);
    try {
      const r = await run(ACT('upload'), appId, { category, contentType: file.type, size: file.size });
      if (!r.ok) throw new Error(r.message);
      const sourceId = String(r.data?.sourceId ?? ''); const url = String(r.data?.uploadURL ?? '');
      const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
      if (!put.ok) throw new Error('The image could not be stored. Withdraw and start again if this repeats.');
      const c = await run(ACT('confirm'), appId, { sourceId });
      if (!c.ok) throw new Error(c.message);
    } catch (x) { setErr(errMsg(x)); }
    finally { setBusy(false); if (input.current) input.current.value = ''; refresh(); }
  }
  const ready = source?.state === 'ready';
  return (
    <div className="panel p-5 space-y-3" data-testid={`slot-${category}`}>
      <div className="flex flex-wrap justify-between gap-2 items-center">
        <p className="font-display text-xl capitalize">{category}</p>
        <span className={`chip ${ready ? 'chip-accent' : source ? 'chip-warn' : ''}`} data-testid={`status-source-${category}`}>{ready ? 'stored privately' : source ? source.state : 'needed'}</span>
      </div>
      <p className="hint">{instructions} Redact unrelated history and identifiers.</p>
      {ready ? (
        <a href={evidenceUrl(source!.id)} target="_blank" rel="noopener noreferrer" className="inline-flex gap-1.5 items-center underline text-sm" data-testid={`link-source-${category}`}><ExternalLink size={13} />View your stored image</a>
      ) : source ? (
        <p className="hint">An upload was started but not confirmed. Withdraw and start a new application to try again.</p>
      ) : (
        <div className="field">
          <label className="label" htmlFor={id}>Redacted image</label>
          <input ref={input} id={id} type="file" accept={FILE_TYPES.join(',')} className="input" disabled={busy} aria-describedby={err ? `${id}-e` : undefined}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); }} data-testid={`input-source-${category}`} />
          {busy && <p className="hint inline-flex gap-1 items-center" role="status"><Upload size={13} />Uploading privately...</p>}
        </div>
      )}
      {err && <p id={`${id}-e`} className="err" role="alert">{err}</p>}
    </div>
  );
}

function StartForm({ policy, again }: { policy: Policy; again: boolean }) {
  const { run, pending } = useAct();
  const refresh = useRefreshEligibility();
  const { toast } = useToast();
  const needP = policy.rules.participationRequired;
  const needEvidence = needP || policy.rules.residencyRequired;
  const [f, setF] = useState({ qualifyingEventId: '', jurisdiction: '', actualParticipation: false, ownRecords: false, redacted: false, consent: false });
  const [err, setErr] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (needP && !f.qualifyingEventId) { setErr('Choose your one qualifying event.'); return; }
    if (needP && f.jurisdiction.trim().length < 2) { setErr('Name the jurisdiction or organization that issued your record.'); return; }
    if ((needP && !f.actualParticipation) || (needEvidence && (!f.ownRecords || !f.redacted)) || !f.consent) { setErr('All displayed confirmations are required.'); return; }
    setErr('');
    try {
      const r = await run(ACT('start'), undefined, { policyVersion: policy.version, consent: true, ...(needEvidence ? { ownRecords: true, redacted: true } : {}), ...(needP ? { qualifyingEventId: f.qualifyingEventId, actualParticipation: true, jurisdiction: f.jurisdiction.trim() } : {}) });
      if (!r.ok) { setErr(r.message); return; }
      toast({ title: r.message });
    } catch (x) { setErr(errMsg(x)); } finally { refresh(); }
  }
  const box = (k: 'actualParticipation' | 'ownRecords' | 'redacted' | 'consent', text: string) => (
    <label className="flex gap-3 items-start text-sm"><input type="checkbox" className="mt-1 h-4 w-4" checked={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.checked })} data-testid={`checkbox-${k}`} /><span>{text}</span></label>
  );
  return (
    <form onSubmit={submit} className="panel p-6 space-y-4" noValidate aria-labelledby="el-start">
      <h2 id="el-start" className="font-display text-2xl">{again ? 'Start a new application' : 'Start an application'}</h2>
      <p className="hint">Optional. Starting records your consent under policy v{policy.version}. You can withdraw at any time. {!needEvidence && 'This application asks for no source documents, home address or participation history.'}</p>
      {needP && <><div className="field"><label className="label" htmlFor="el-event">Qualifying event</label>
        <select id="el-event" className="input" value={f.qualifyingEventId} onChange={(e) => { const selected = policy.rules.qualifyingEvents.find(event => event.id === e.target.value); setF({ ...f, qualifyingEventId: e.target.value, jurisdiction: selected?.jurisdiction ?? '' }); }} data-testid="select-qualifying-event">
          <option value="">Choose</option>{policy.rules.qualifyingEvents.map(event => <option key={event.id} value={event.id}>{[event.label, event.cycle, event.jurisdiction].filter(Boolean).join(' · ')}</option>)}</select></div>
      <div className="field"><label className="label" htmlFor="el-jur">Issuing jurisdiction or organization</label>
        <input id="el-jur" className="input" maxLength={100} value={f.jurisdiction} onChange={(e) => setF({ ...f, jurisdiction: e.target.value })} data-testid="input-jurisdiction" />
        <p className="hint">Identify the record's issuer. Do not enter your home address or personal identifiers.</p></div></>}
      <fieldset className="space-y-2"><legend className="label mb-1">Confirmations</legend>
        {needP && box('actualParticipation', 'The record shows my own participation in the selected event under the requirements above.')}
        {needEvidence && box('ownRecords', 'The records are my own.')}
        {needEvidence && box('redacted', 'I will redact unrelated history, personal identifiers and sensitive details that this policy does not require.')}
        {box('consent', needEvidence ? 'I opt in to private human review of these records under the retention terms above.' : 'I request private human review of my membership application under the current policy, without source documents.')}
      </fieldset>
      {err && <Notice tone="bad">{err}</Notice>}
      <button className="btn btn-ink" disabled={pending} data-testid="button-eligibility-start"><ShieldAlert size={15} />{pending ? 'Starting...' : 'Start private application'}</button>
    </form>
  );
}
