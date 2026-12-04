import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearch } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, RotateCw } from 'lucide-react';
import { CivicCalendarView, type CivicCalendarRecord, type CivicParticipation } from '@/components/civic-views';
import type { ContentRecord } from '@workspace/api-client-react';
import { Empty, ErrorState, Notice, Page, PageHead, SignInPrompt, Skeleton } from '@/components/shell';
import { errMsg, fmtDate, hasRole, mfaState, useAct, useMe, useReadonly } from '@/lib/fs';
import { ReadonlyFields } from '@/components/readonly';
import { CivicMaintenance } from '@/components/civic-maintenance';
import { GOV_KEY, TownhallGovernance, useGovernance } from '@/components/townhall-governance';

type Flex = Record<string, unknown>;
type Feedback = { ok: boolean; text: string } | null;

/* ---------- shared desk read ---------- */
function useDeskRead<T>(action: string, enabled: boolean) {
  const { run } = useAct();
  return useQuery<T>({
    queryKey: ['action-desk', action],
    enabled,
    staleTime: 30_000,
    queryFn: async () => {
      const r = await run(action, undefined, {});
      if (!r.ok) throw Object.assign(new Error(r.message || 'This desk could not be loaded.'), { status: 403 });
      return (r.data ?? {}) as T;
    },
  });
}

function useSubmit(action: string) {
  const { run } = useAct();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  async function submit(id: string | undefined, value: Flex, readKey: string): Promise<Flex | null> {
    if (busy) return null;
    setBusy(true); setFeedback(null);
    try {
      const r = await run(action, id, value);
      if (!r.ok) { setFeedback({ ok: false, text: r.message || 'The request was not accepted.' }); return null; }
      setFeedback({ ok: true, text: r.message || 'Saved.' });
      await qc.invalidateQueries({ queryKey: ['action-desk', readKey] });
      return (r.data ?? {}) as Flex;
    } catch (e) {
      setFeedback({ ok: false, text: errMsg(e) });
      return null;
    } finally { setBusy(false); }
  }
  return { submit, busy, feedback, setFeedback };
}

function Fb({ f }: { f: Feedback }) {
  return <div aria-live="polite">{f && <Notice tone={f.ok ? 'ok' : 'bad'}>{f.text}</Notice>}</div>;
}
function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return <div className="field"><label className="label" htmlFor={id}>{label}</label>{children}{hint && <p className="hint">{hint}</p>}</div>;
}
const isHttps = (u: string) => { try { return new URL(u).protocol === 'https:'; } catch { return false; } };
const s = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

function Gate({ children }: { children: ReactNode }) {
  const { data: me, isLoading } = useMe();
  if (isLoading) return <Page narrow><Skeleton lines={4} /></Page>;
  if (!me?.authenticated) return <Page narrow><SignInPrompt text="Sign in as a resident to continue." /></Page>;
  return <>{children}</>;
}

/* =====================================================================
   TOWN HALL
   ===================================================================== */
type Office = { id: string; data?: { office?: string; jurisdiction?: string; occupant?: string; officialUrl?: string; applicability?: string }; status?: string };
type Identity = { officeId: string; affiliation: 'office' | 'staff' | 'campaign'; verifiedAt?: string; name?: string };
type Question = {
  preparationKey?: string; civicContext?: {occurrenceId?: string; eventId?: string; bodyId?: string; officeId?: string; title?: string};
  id: string; title: string; body: string; state: string; public?: boolean; officeId?: string | null; reply?: string | null;
  attribution?: string | null; version: number; history?: Flex[]; createdAt?: string; updatedAt?: string;
  privateNote?: string; attachmentIds?: string[]; deliveryEvidence?: Flex | null; responseDueAt?: string | null; authorId?: string;
  canReply?: boolean; canEdit?: boolean;
  publicationConsent?: boolean; residentAttribution?: 'anonymous' | 'pseudonym'; authorName?: string;
  groupedWith?: string | null; duplicateOf?: string | null;
  replyIdentity?: { affiliation?: string; displayName?: string; termLabel?: string; candidacyLabel?: string; electionLabel?: string; contextStartsAt?: string; contextEndsAt?: string; contextVersion?: number; electionVersion?: number } | null;
};
const AFFIL: Record<string, string> = { office: 'Office holder', staff: 'Office staff', campaign: 'Campaign' };
const utcInstant = (v?: string) => { if (!v) return ''; const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`; };
function ReplyAttribution({ r, id }: { r: NonNullable<Question['replyIdentity']>; id: string }) {
  const ctx = r.affiliation === 'campaign'
    ? [r.candidacyLabel && `candidacy ${r.candidacyLabel}`, r.electionLabel && `election ${r.electionLabel}${r.electionVersion != null ? ` (v${r.electionVersion})` : ''}`]
    : [r.termLabel && `term ${r.termLabel}`];
  const from = utcInstant(r.contextStartsAt); const until = utcInstant(r.contextEndsAt);
  const parts = [r.displayName, AFFIL[r.affiliation ?? ''] ?? r.affiliation, ...ctx, (from || until) && `${from || 'start not recorded'} until ${until || 'open'} (exclusive)`, r.contextVersion != null && `context v${r.contextVersion}`].filter(Boolean);
  if (!parts.length) return null;
  return <p className="meta mt-2" data-testid={`text-reply-identity-${id}`}>Attribution when replied: {parts.join(' · ')}. This is a record from the time of the reply, not a current role.</p>;
}
type TownhallDesk = { questions?: Question[]; offices?: Office[]; identities?: Identity[]; canReview?: boolean; canWrite?: boolean };

const STATES: Record<string, string> = {
  suggested: 'Suggested', 'ready-to-send': 'Ready to send', sent: 'Delivery recorded', unanswered: 'Unanswered',
  declined: 'Declined', answered: 'Answered', removed: 'Removed',
};
const stateTone = (st: string) => st === 'answered' ? 'chip-accent' : st === 'removed' || st === 'declined' ? 'chip-bad' : st === 'unanswered' ? 'chip-warn' : '';
const officeName = (offices: Office[], id?: string | null) => {
  if (!id) return 'No office chosen';
  const o = offices.find((x) => x.id === id);
  return o ? [o.data?.office, o.data?.jurisdiction].filter(Boolean).join(' · ') || 'Office' : 'Office not listed';
};

function QuestionForm({ offices, editing, onDone }: { offices: Office[]; editing?: Question; onDone: () => void }) {
  const { submit, busy, feedback } = useSubmit('townhall-save');
  const requestKey = useRef<string>(crypto.randomUUID());
  const [title, setTitle] = useState(editing?.title ?? '');
  const [body, setBody] = useState(editing?.body ?? '');
  const [officeId, setOfficeId] = useState(editing?.officeId ?? '');
  const [privateNote, setPrivateNote] = useState(editing?.privateNote ?? '');
  // Consent always starts unchecked, including on edit, and resets whenever the text changes.
  const [consent, setConsent] = useState(false);
  const [attribution, setAttribution] = useState<'anonymous' | 'pseudonym'>(editing?.residentAttribution ?? 'anonymous');
  const pre = editing ? `edit-${editing.id}` : 'new-q';
  async function go(e: FormEvent) {
    e.preventDefault();
    const r = await submit(editing?.id, {
      requestKey: requestKey.current, title: title.trim(), body: body.trim(), officeId: officeId || null,
      privateNote: privateNote.trim(), attachmentIds: editing?.attachmentIds ?? [],
      publicationConsent: consent, residentAttribution: attribution,
      ...(editing ? { version: editing.version } : {}),
    }, 'townhall-desk');
    if (r) { requestKey.current = crypto.randomUUID(); setConsent(false); if (!editing) { setTitle(''); setBody(''); setPrivateNote(''); setOfficeId(''); setAttribution('anonymous'); } onDone(); }
  }
  return (
    <ReadonlyFields><form className="grid gap-4" onSubmit={go} data-testid={`form-${pre}`}>
      <Field id={`${pre}-title`} label="Question title"><input id={`${pre}-title`} className="input" value={title} onChange={(e) => { setTitle(e.target.value); setConsent(false); }} maxLength={200} required /></Field>
      <Field id={`${pre}-body`} label="Question" hint="Ask one accountable question. Cite sources in the text; it is reviewed before any public listing."><textarea id={`${pre}-body`} className="input" value={body} onChange={(e) => { setBody(e.target.value); setConsent(false); }} minLength={10} maxLength={4000} required /></Field>
      <Field id={`${pre}-office`} label="Office addressed">
        <select id={`${pre}-office`} className="input" value={officeId ?? ''} onChange={(e) => setOfficeId(e.target.value)}>
          <option value="">Not decided yet</option>
          {offices.map((o) => <option key={o.id} value={o.id}>{officeName(offices, o.id)}{o.data?.occupant ? ` (${o.data.occupant})` : ''}</option>)}
        </select>
      </Field>
      <Field id={`${pre}-note`} label="Private note to reviewers" hint="Never shown publicly. Do not include addresses or contact details."><textarea id={`${pre}-note`} className="input min-h-20" value={privateNote} onChange={(e) => setPrivateNote(e.target.value)} maxLength={2000} /></Field>
      <fieldset className="grid gap-2 rounded-md border border-border p-3">
        <legend className="label px-1">Publication</legend>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={consent} onChange={(e) => setConsent(e.target.checked)} aria-describedby={`${pre}-consent-h`} data-testid={`checkbox-consent-${pre}`} /><span>Reviewers may publish this question's title and text after review.</span></label>
        <p id={`${pre}-consent-h`} className="hint">Leave unchecked to keep it private. Your private note and attachments are never published. Information about other people, or their correspondence, needs their separate permission; this box does not cover it.{editing ? ' Editing requires you to confirm again.' : ''}</p>
        <Field id={`${pre}-attr`} label="If published, show me as">
          <select id={`${pre}-attr`} className="input" value={attribution} onChange={(e) => setAttribution(e.target.value as 'anonymous' | 'pseudonym')}>
            <option value="anonymous">Anonymous resident</option>
            <option value="pseudonym">My display name</option>
          </select>
        </Field>
      </fieldset>
      {editing && <p className="hint">Saving an edit returns this question to private, suggested status for fresh review.</p>}
      <Fb f={feedback} />
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-ink" disabled={busy} data-testid={`button-save-${pre}`}>{busy ? 'Saving…' : editing ? 'Save edit' : 'Suggest question'}</button>
        {editing && <button type="button" className="btn btn-outline" onClick={onDone}>Cancel</button>}
      </div>
    </form></ReadonlyFields>
  );
}

function ReviewForm({ q }: { q: Question }) {
  const { submit, busy, feedback, setFeedback } = useSubmit('townhall-review');
  const [state, setState] = useState(q.state);
  const [isPublic, setPublic] = useState(!!q.public);
  const [reason, setReason] = useState('');
  const [receipt, setReceipt] = useState(false);
  const [evidenceUrl, setEvidenceUrl] = useState('');
  const [due, setDue] = useState('');
  const [reply, setReply] = useState(q.reply ?? '');
  const [basis, setBasis] = useState<'' | 'public-source' | 'explicit-permission'>('');
  const hasReceipt = !!q.deliveryEvidence;
  const needsReply = state === 'declined' || state === 'answered';
  const pre = `rev-${q.id}`;
  async function go(e: FormEvent) {
    e.preventDefault();
    if (state === 'sent' && (!receipt || !isHttps(evidenceUrl))) return setFeedback({ ok: false, text: 'Recording delivery needs a confirmed receipt and an HTTPS evidence link.' });
    if (state === 'unanswered' && (!hasReceipt || !q.responseDueAt || new Date(q.responseDueAt).getTime() > Date.now())) return setFeedback({ ok: false, text: 'Unanswered needs a prior recorded receipt and a response deadline that has passed.' });
    if (needsReply && (!hasReceipt || !isHttps(evidenceUrl) || !reply.trim())) return setFeedback({ ok: false, text: 'Declined or answered needs a recorded receipt, an HTTPS source link, and the reply text.' });
    const replyChanged = needsReply && reply.trim() !== (q.reply ?? '').trim();
    if (replyChanged && isPublic && !basis) return setFeedback({ ok: false, text: 'Choose a publication basis for this reply text.' });
    if (!reason.trim()) return setFeedback({ ok: false, text: 'Give a review reason.' });
    await submit(q.id, {
      version: q.version, state, public: state === 'removed' ? false : isPublic, reason: reason.trim(),
      ...(state === 'sent' ? { receipt: true, evidenceUrl, ...(due ? { responseDueAt: new Date(due).toISOString() } : {}) } : {}),
      ...(needsReply ? { evidenceUrl, reply: reply.trim(), ...(basis ? { replyPublicationBasis: basis } : {}) } : {}),
    }, 'townhall-desk');
  }
  return (
    <ReadonlyFields><form className="grid gap-3 sm:grid-cols-2" onSubmit={go} aria-label={`Review ${q.title}`}>
      <Field id={`${pre}-state`} label="Review state">
        <select id={`${pre}-state`} className="input" value={state} onChange={(e) => setState(e.target.value)}>
          {Object.entries(STATES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Field>
      <div className="field justify-end"><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isPublic && state !== 'removed'} disabled={state === 'removed'} onChange={(e) => setPublic(e.target.checked)} />List to residents</label></div>
      {state === 'sent' && <>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={receipt} onChange={(e) => setReceipt(e.target.checked)} />A delivery receipt was obtained outside this site</label>
        <Field id={`${pre}-due`} label="Response due (optional)"><input id={`${pre}-due`} type="datetime-local" className="input" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
      </>}
      {(state === 'sent' || needsReply) && <Field id={`${pre}-ev`} label={state === 'sent' ? 'Delivery evidence (HTTPS)' : 'Reply source (HTTPS)'}><input id={`${pre}-ev`} type="url" className="input" value={evidenceUrl} onChange={(e) => setEvidenceUrl(e.target.value)} aria-invalid={!!evidenceUrl && !isHttps(evidenceUrl)} /></Field>}
      {needsReply && <div className="sm:col-span-2"><Field id={`${pre}-reply`} label="Reply as published by the office"><textarea id={`${pre}-reply`} className="input" value={reply} onChange={(e) => setReply(e.target.value)} maxLength={6000} /></Field></div>}
      {needsReply && <div className="sm:col-span-2"><Field id={`${pre}-basis`} label="Publication basis for the reply" hint="Required to publish new or changed reply text. An office's identity alone does not authorize publishing private correspondence: use a public source, or record that the sender explicitly permitted publication.">
        <select id={`${pre}-basis`} className="input" value={basis} onChange={(e) => setBasis(e.target.value as typeof basis)}>
          <option value="">Not chosen (keep previous basis)</option>
          <option value="public-source">Already published by the office at the source link</option>
          <option value="explicit-permission">Sender explicitly permitted publication</option>
        </select>
      </Field></div>}
      {state === 'removed' && <p className="hint sm:col-span-2">Removal clears the controlled question and reply text.</p>}
      <div className="sm:col-span-2"><Field id={`${pre}-reason`} label="Reason (kept in history)"><input id={`${pre}-reason`} className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></Field></div>
      <div className="sm:col-span-2 grid gap-2"><Fb f={feedback} /><div><button type="submit" className="btn btn-outline btn-sm" disabled={busy} data-testid={`button-review-${q.id}`}>{busy ? 'Recording…' : 'Record review'}</button></div></div>
    </form></ReadonlyFields>
  );
}

function ReplyForm({ q }: { q: Question }) {
  const { submit, busy, feedback, setFeedback } = useSubmit('townhall-reply');
  const [body, setBody] = useState('');
  const [publish, setPublish] = useState(false);
  async function go(e: FormEvent) {
    e.preventDefault();
    if (!publish) return setFeedback({ ok: false, text: 'Confirm publication before posting.' });
    if (await submit(q.id, { version: q.version, body: body.trim(), publicationConsent: true }, 'townhall-desk')) { setBody(''); setPublish(false); }
  }
  return (
    <ReadonlyFields><form className="grid gap-2" onSubmit={go}>
      <Field id={`reply-${q.id}`} label="Reply on behalf of your verified affiliation" hint="Attribution (office, staff or campaign) is added by the server from your recorded identity."><textarea id={`reply-${q.id}`} className="input" value={body} onChange={(e) => { setBody(e.target.value); setPublish(false); }} minLength={10} maxLength={12000} required /></Field>
      {body.trim() && <div className="rounded-md border border-border p-3 text-sm" aria-label="Publication preview">
        <p className="kicker mb-1">Preview: question</p><p className="font-serif whitespace-pre-wrap">{q.title}{q.body ? `\n\n${q.body}` : ''}</p>
        <p className="kicker mt-3 mb-1">Preview: your reply (plain text)</p><p className="font-serif whitespace-pre-wrap">{body.trim()}</p>
      </div>}
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={publish} disabled={!body.trim()} onChange={(e) => setPublish(e.target.checked)} data-testid={`checkbox-reply-publish-${q.id}`} /><span>I confirm this exact reply may be published with this question.</span></label>
      <Fb f={feedback} />
      <div><button type="submit" className="btn btn-ink btn-sm" disabled={busy || !publish}>{busy ? 'Posting…' : 'Publish reply'}</button></div>
    </form></ReadonlyFields>
  );
}

function GroupControl({ q, all }: { q: Question; all: Question[] }) {
  const { submit, busy, feedback, setFeedback } = useSubmit('townhall-group');
  const current = q.duplicateOf ?? q.groupedWith ?? null;
  const [target, setTarget] = useState(current ?? '');
  const [reason, setReason] = useState('');
  const candidates = all.filter((x) => x.id !== q.id && x.state !== 'removed');
  const pre = `grp-${q.id}`;
  async function send(dup: string | null) {
    if (reason.trim().length < 10) return setFeedback({ ok: false, text: 'Give a reason of at least 10 characters.' });
    if (await submit(q.id, { version: q.version, duplicateOf: dup, reason: reason.trim() }, 'townhall-desk')) setReason('');
  }
  return (
    <div className="grid gap-2" role="group" aria-labelledby={`${pre}-h`}>
      <p id={`${pre}-h`} className="text-sm font-medium">Group with a related question</p>
      <p className="hint">Grouping only links questions. Each keeps its own text and attribution.</p>
      <Field id={`${pre}-t`} label="Related question">
        <select id={`${pre}-t`} className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">Choose</option>
          {candidates.map((x) => <option key={x.id} value={x.id}>{x.title} · {STATES[x.state] ?? x.state}</option>)}
        </select>
      </Field>
      <Field id={`${pre}-r`} label="Reason (at least 10 characters)"><input id={`${pre}-r`} className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} /></Field>
      <Fb f={feedback} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-outline btn-sm" disabled={busy || !target || target === current} onClick={() => send(target)} data-testid={`button-group-${q.id}`}>{busy ? 'Saving…' : 'Group'}</button>
        {current && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => send(null)} data-testid={`button-ungroup-${q.id}`}>Ungroup</button>}
      </div>
    </div>
  );
}

function VerifyOffice({ offices }: { offices: Office[] }) {
  const { submit, busy, feedback, setFeedback } = useSubmit('townhall-office-verify');
  const { data: me } = useMe();
  const gov = useGovernance(true);
  const qc = useQueryClient();
  const blank = { userId: '', officeId: '', affiliation: 'office', method: '', source: '', termId: '', candidacyId: '', validFrom: '', validUntil: '' };
  const [v, setV] = useState(blank);
  const terms = (gov.data?.terms ?? []).filter((t) => t.officeId === v.officeId && t.status === 'active');
  const cands = (gov.data?.candidacies ?? []).filter((c) => c.officeId === v.officeId && c.status === 'active' && (!v.userId.trim() || c.userId === v.userId.trim()));
  const campaign = v.affiliation === 'campaign';
  async function go(e: FormEvent) {
    e.preventDefault();
    if (v.userId.trim() === me?.id) return setFeedback({ ok: false, text: 'You cannot verify your own affiliation.' });
    if (!isHttps(v.source)) return setFeedback({ ok: false, text: 'Verification source must be an HTTPS link.' });
    if (campaign ? !v.candidacyId : !v.termId) return setFeedback({ ok: false, text: campaign ? 'Choose the candidacy this campaign authority belongs to.' : 'Choose the term this authority belongs to.' });
    const r = await submit(undefined, {
      userId: v.userId.trim(), officeId: v.officeId, affiliation: v.affiliation, method: v.method.trim(), source: v.source,
      ...(campaign ? { candidacyId: v.candidacyId } : { termId: v.termId }),
      ...(v.validFrom ? { validFrom: new Date(v.validFrom).toISOString() } : {}), ...(v.validUntil ? { validUntil: new Date(v.validUntil).toISOString() } : {}),
    }, 'townhall-desk');
    if (r) { setV(blank); await qc.invalidateQueries({ queryKey: GOV_KEY }); }
  }
  return (
    <ReadonlyFields><form className="grid gap-3 sm:grid-cols-2" onSubmit={go}>
      <Field id="ov-user" label="Member ID"><input id="ov-user" className="input" value={v.userId} onChange={(e) => setV({ ...v, userId: e.target.value, candidacyId: '' })} required /></Field>
      <Field id="ov-office" label="Office"><select id="ov-office" className="input" value={v.officeId} onChange={(e) => setV({ ...v, officeId: e.target.value, termId: '', candidacyId: '' })} required><option value="">Choose office</option>{offices.map((o) => <option key={o.id} value={o.id}>{officeName(offices, o.id)}</option>)}</select></Field>
      <Field id="ov-aff" label="Affiliation"><select id="ov-aff" className="input" value={v.affiliation} onChange={(e) => setV({ ...v, affiliation: e.target.value, termId: '', candidacyId: '' })}><option value="office">Office holder</option><option value="staff">Staff</option><option value="campaign">Campaign</option></select></Field>
      {campaign ? <Field id="ov-cand" label="Candidacy" hint={v.officeId && cands.length === 0 ? 'No active candidacy for this office and member. Add one under Governance.' : undefined}><select id="ov-cand" className="input" value={v.candidacyId} onChange={(e) => setV({ ...v, candidacyId: e.target.value })} required><option value="">Choose candidacy</option>{cands.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></Field>
        : <Field id="ov-term" label="Term" hint={v.officeId && terms.length === 0 ? 'No active term for this office. Add one under Governance.' : undefined}><select id="ov-term" className="input" value={v.termId} onChange={(e) => setV({ ...v, termId: e.target.value })} required><option value="">Choose term</option>{terms.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></Field>}
      <Field id="ov-from" label="Valid from (optional)" hint="Must fall inside the term or candidacy."><input id="ov-from" type="date" className="input" value={v.validFrom} onChange={(e) => setV({ ...v, validFrom: e.target.value })} /></Field>
      <Field id="ov-until" label="Valid until (optional)"><input id="ov-until" type="date" className="input" min={v.validFrom || undefined} value={v.validUntil} onChange={(e) => setV({ ...v, validUntil: e.target.value })} /></Field>
      <Field id="ov-method" label="Verification method"><input id="ov-method" className="input" value={v.method} onChange={(e) => setV({ ...v, method: e.target.value })} maxLength={200} required /></Field>
      <Field id="ov-source" label="Source (HTTPS)"><input id="ov-source" type="url" className="input" value={v.source} onChange={(e) => setV({ ...v, source: e.target.value })} required /></Field>
      {gov.error && <p className="err sm:col-span-2" role="alert">Terms and candidacies could not be loaded: {errMsg(gov.error)}</p>}
      <div className="sm:col-span-2 grid gap-2"><Fb f={feedback} /><div><button className="btn btn-ink btn-sm" disabled={busy}>{busy ? 'Recording…' : 'Record verification'}</button></div></div>
    </form></ReadonlyFields>
  );
}

function QuestionCard({ q, desk }: { q: Question; desk: TownhallDesk }) {
  const [editing, setEditing] = useState(false);
  const offices = desk.offices ?? [];
  const canReplyHere = q.canReply === true;
  return (
    <article className="panel p-5 md:p-6" id={`q-${q.id}`} data-testid={`card-question-${q.id}`}>
      <div className="flex flex-wrap gap-2 mb-2">
        <span className={`chip ${stateTone(q.state)}`}>{STATES[q.state] ?? q.state}</span>
        <span className="chip">{q.public ? 'Listed' : 'Private'}</span>
        <span className="chip">{officeName(offices, q.officeId)}</span>
      </div>
      {editing ? <QuestionForm offices={offices} editing={q} onDone={() => setEditing(false)} /> : <>
        <h3 className="font-display text-2xl">{q.state === 'removed' ? 'Removed question' : q.title}</h3>
        {q.state!=='removed'&&q.civicContext?.occurrenceId&&<p className="hint mt-2">Meeting context: <Link className="underline" href={`/civic-desk?occurrence=${encodeURIComponent(q.civicContext.occurrenceId)}`}>{q.civicContext.title||'View the sourced meeting'}</Link></p>}
        {q.preparationKey&&<p className="hint mt-2"><Link className="underline" href={`/participate?draft=${encodeURIComponent(q.preparationKey)}`}>Back to your private meeting notes</Link></p>}
        {q.body && <p className="mt-2 font-serif text-lg whitespace-pre-wrap">{q.body}</p>}
        {(() => { const g = q.groupedWith ? (desk.questions ?? []).find((x) => x.id === q.groupedWith) : undefined;
          return g ? <p className="hint mt-2" data-testid={`text-grouped-${q.id}`}>Grouped with related question: <a href={`#q-${g.id}`} className="underline">{g.state === 'removed' ? 'Removed question' : g.title}</a></p> : null; })()}
        <p className="meta mt-2">Asked by {q.authorName || 'an anonymous resident'} · {fmtDate(q.createdAt)}{q.updatedAt && q.updatedAt !== q.createdAt ? ` · updated ${fmtDate(q.updatedAt)}` : ''} · v{q.version}</p>
        {q.reply && <div className="mt-4 border-l-2 border-accent pl-4"><p className="kicker">Reply{q.attribution ? ` · ${q.attribution}` : ''}</p><p className="font-serif whitespace-pre-wrap mt-1">{q.reply}</p>{q.replyIdentity && <ReplyAttribution r={q.replyIdentity} id={q.id} />}</div>}
        {q.privateNote !== undefined && <div className="mt-4 rounded-md bg-muted/50 p-3 text-sm">
          <p className="kicker mb-1">Private copy</p>
          {q.privateNote && <p className="whitespace-pre-wrap">Note: {q.privateNote}</p>}
          <p className="hint">Attachments on file: {q.attachmentIds?.length ?? 0}</p>
          <p className="hint">Delivery evidence: {q.deliveryEvidence ? 'recorded' : 'none recorded'}{q.responseDueAt ? ` · response due ${fmtDate(q.responseDueAt, 'MMM d, yyyy h:mm a')}` : ''}</p>
        </div>}
        {!!q.history?.length && <details className="mt-3"><summary className="hint cursor-pointer" title="Dates and actions only; earlier text is not kept here">Review history ({q.history.length})</summary>
          <ol className="mt-2 space-y-1 text-sm">{q.history.map((h, i) => <li key={i} className="meta">{fmtDate(s(h.at), 'MMM d, yyyy h:mm a') || 'Time unknown'} · {s(h.action) || 'change'}{s(h.version) ? ` · v${s(h.version)}` : ''}</li>)}</ol>
        </details>}
        {q.canEdit === true && q.state !== 'removed' && <button className="btn btn-outline btn-sm mt-3" onClick={() => setEditing(true)} data-testid={`button-edit-${q.id}`}>Edit my question</button>}
      </>}
      {desk.canReview && !editing && <details className="mt-4 rule-thin pt-3"><summary className="cursor-pointer text-sm font-medium">Review</summary><div className="mt-3"><ReviewForm q={q} /></div><div className="mt-4 rule-thin pt-3"><GroupControl q={q} all={desk.questions ?? []} /></div></details>}
      {canReplyHere && !editing && <div className="mt-4 rule-thin pt-3"><ReplyForm q={q} /></div>}
    </article>
  );
}

function TownHallInner() {
  const { data: me } = useMe();
  const q = useDeskRead<TownhallDesk>('townhall-desk', true);
  const [filter, setFilter] = useState('');
  const desk = q.data;
  const list = useMemo(() => (desk?.questions ?? []).filter((x) => !filter || x.state === filter), [desk, filter]);
  const ownerAdmin = hasRole(me?.roles);
  const mfa = mfaState(me);
  const readonly = useReadonly();
  const search = useSearch();
  const focusQ = new URLSearchParams(search).get('question');
  useEffect(() => {
    if (!focusQ || !desk) return;
    const el = document.getElementById(`q-${focusQ}`);
    if (el) { el.scrollIntoView({ block: 'start' }); el.setAttribute('tabindex', '-1'); el.focus({ preventScroll: true }); }
  }, [focusQ, desk]);
  return (
    <Page>
      <PageHead kicker="Civic life" title="Town hall" lede="Sourced questions for public offices. Nothing is sent from this site; delivery is recorded only with a receipt and evidence.">
        <Link href="/civic-desk" className="btn btn-outline btn-sm">Civic desk</Link>
      </PageHead>
      {q.isLoading ? <Skeleton lines={6} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} title="Town hall could not be loaded" /> : desk && <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section aria-labelledby="qs">
          <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
            <h2 id="qs" className="font-display text-2xl">Questions</h2>
            <div className="field"><label className="label" htmlFor="q-filter">State</label><select id="q-filter" className="input" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">All</option>{Object.entries(STATES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
          </div>
          {list.length === 0 ? <Empty title="No questions here yet" body={filter ? 'Nothing in this state.' : 'Suggested questions appear here after you write one.'} /> :
            <div className="space-y-4">{list.map((x) => <QuestionCard key={x.id} q={x} desk={desk} />)}</div>}
        </section>
        <aside className="space-y-6">
          {desk.canWrite ? <section className="panel p-5"><p className="kicker mb-2">Suggest</p><QuestionForm offices={desk.offices ?? []} onDone={() => undefined} /></section>
            : <Notice>Your account can read questions but not suggest them.</Notice>}
          <section className="panel p-5" aria-labelledby="offices-h">
            <h2 id="offices-h" className="font-display text-xl mb-3">Offices</h2>
            {(desk.offices ?? []).length === 0 ? <p className="hint">No offices listed.</p> : <ul className="space-y-3">{desk.offices!.map((o) => <li key={o.id} className="text-sm">
              <p className="font-medium">{officeName(desk.offices!, o.id)}</p>
              <p className="hint">{o.data?.occupant || 'Occupant not listed'}{o.status ? ` · ${o.status}` : ''}</p>
              {o.data?.applicability && <p className="hint">{o.data.applicability}</p>}
              {o.data?.officialUrl && <a className="text-primary underline text-sm" href={o.data.officialUrl} target="_blank" rel="noopener noreferrer">Official site</a>}
            </li>)}</ul>}
          </section>
          {(desk.identities ?? []).length > 0 && <section className="panel p-5"><h2 className="font-display text-xl mb-2">Your verified affiliations</h2><ul className="text-sm space-y-1">{desk.identities!.map((i, n) => <li key={n}>{i.name ? `${i.name} · ` : ''}{i.affiliation} · {officeName(desk.offices ?? [], i.officeId)}{i.verifiedAt ? ` · verified ${fmtDate(i.verifiedAt)}` : ' · not verified'}</li>)}</ul></section>}
          {ownerAdmin && <section className="panel p-5" aria-labelledby="gov-h"><h2 id="gov-h" className="font-display text-xl mb-3">Governance</h2>
            {mfa.verified || readonly ? <TownhallGovernance /> : <Notice tone="warn">Governance changes need two-factor confirmation in this session. <Link href="/account/security" className="underline">Security settings</Link></Notice>}
          </section>}
          {ownerAdmin && <section className="panel p-5"><h2 className="font-display text-xl mb-3">Verify an office affiliation</h2>
            {mfa.verified || readonly ? <VerifyOffice offices={desk.offices ?? []} /> : <Notice tone="warn">Owner/administrator verification needs two-factor confirmation in this session. <Link href="/account/security" className="underline">Security settings</Link></Notice>}
          </section>}
        </aside>
      </div>}
    </Page>
  );
}
export function TownHallPage() { return <Gate><TownHallInner /></Gate>; }

/* =====================================================================
   CIVIC DESK
   ===================================================================== */
type DeskEvent = CivicCalendarRecord & { version?: number; canonicalKey?: string; linkedPublishedRecordId?: string | null; data?: Flex };
type Source = { id: string; url: string; label?: string; checkedAt?: string | null; status?: string; error?: string | null; version?: number };
type Agenda = { id: string; occurrenceId: string; documentUrl?: string; documentVersion?: string; summary?: string; status?: string; decision?: string; version: number };
type CivicDesk = { events?: DeskEvent[]; sources?: Source[]; agendas?: Agenda[]; canReview?: boolean; remindersAvailable?: boolean; canRemind?: boolean; reminders?: { occurrenceId: string; enabled: boolean }[] };

/** One reminder about one confirmed, timed, future imported occurrence. Explicit opt-in; separate from newsletter consent. */
function ReminderControl({ e, enabled, available, canRemind }: { e: DeskEvent; enabled: boolean; available: boolean; canRemind: boolean }) {
  const { submit, busy, feedback } = useSubmit('civic-reminder');
  const c = toCalendar(e);
  const certainty = s(deskData(e).certainty);
  const start = c.startsAt ? new Date(c.startsAt).getTime() : NaN;
  const conflicted = deskData(e).conflicted === true || (e as { conflicted?: unknown }).conflicted === true;
  const eligible = !Number.isNaN(start) && start > Date.now() && !c.dateOnly && certainty === 'confirmed' && !conflicted;
  // Withdrawal stays reachable even if the provider becomes unavailable or eligibility changes.
  if (!enabled && !canRemind) return null;
  const pre = `rem-${e.id}`;
  return (
    <ReadonlyFields><div className="grid gap-2" role="group" aria-labelledby={`${pre}-h`} data-testid={`reminder-${e.id}`}>
      <p id={`${pre}-h`} className="text-sm font-medium">Reminder{enabled ? ' requested' : ''}</p>
      {enabled ? <>
        <p className="hint">You asked for one email reminder about this meeting. A request is not a delivery confirmation.</p>
        <div><button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void submit(e.id, { enabled: false }, 'civic-desk')} aria-label={`Withdraw reminder for ${c.title}`} data-testid={`button-reminder-off-${e.id}`}>{busy ? 'Withdrawing…' : 'Withdraw reminder'}</button></div>
      </> : !available ? <p className="hint">Email reminders are unavailable right now; no reminder can be scheduled.</p>
        : !eligible ? <p className="hint">Reminders are only offered for confirmed meetings with a listed future time.</p> : <>
        <p className="hint">Opt in to one email reminder before this meeting. This is separate from newsletter consent, and delivery is not guaranteed.</p>
        <div><button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void submit(e.id, { enabled: true }, 'civic-desk')} aria-label={`Request one email reminder for ${c.title}`} data-testid={`button-reminder-on-${e.id}`}>{busy ? 'Requesting…' : 'Request reminder'}</button></div>
      </>}
      <Fb f={feedback} />
    </div></ReadonlyFields>
  );
}

function historyLabels(d: Flex): string[] {
  const h = Array.isArray(d.history) ? d.history as Flex[] : [];
  return h.map((x) => `Earlier v${s(x.version) || '?'}: ${s(x.date) || 'date unknown'} · ${s(x.certainty) || 'certainty unknown'}${s(x.sourceCheckedAt) ? ` · checked ${fmtDate(s(x.sourceCheckedAt))}` : ''}`);
}
function participationOf(d: Flex): CivicParticipation | null {
  const p = d.participation && typeof d.participation === 'object' ? d.participation as Flex : null;
  if (!p) return null;
  const keys: (keyof CivicParticipation)[] = ['observeUrl', 'remoteSpeakingUrl', 'writtenCommentUrl', 'registrationUrl', 'deadline', 'deadlineDate', 'deadlineLabel', 'callbackNote', 'specialMeetingNote', 'accommodationContact', 'preferredAccommodationDate', 'boundaryUrl'];
  const out: CivicParticipation = {};
  keys.forEach((k) => { const v = s(p[k]); if (v) out[k] = v; });
  return out;
}
const deskData = (e: DeskEvent) => (e.data ?? {}) as Flex;
const deskKey = (e: DeskEvent) => e.canonicalKey || s(deskData(e).canonicalKey);
const deskSourceUrl = (e: DeskEvent) => s(deskData(e).sourceUrl) || e.sourceLinks?.[0]?.url || '';

export function toCalendar(e: DeskEvent): CivicCalendarRecord {
  const d = deskData(e);
  const certainty = s(d.certainty);
  const labels = [...(e.uncertaintyLabels ?? [])];
  if (certainty === 'provisional' && !labels.includes('Provisional')) labels.push('Provisional');
  if (s(d.supersedesDate)) labels.push(`Replaces listing of ${s(d.supersedesDate)}`);
  if (s(d.recurrence)) labels.push(`Recurs: ${s(d.recurrence)}`);
  if ((e.dateOnly ?? s(d.dateOnly)) && !(e.startsAt ?? s(d.startsAt))) labels.push('Time unknown (date only, not all-day)');
  const ag = s(d.agendaState); if (ag) labels.push(ag === 'published' ? 'Agenda published' : ag === 'pending' ? 'Agenda pending' : 'Agenda unverified');
  if (s(d.venue)) labels.push(`Venue: ${s(d.venue)}`);
  if (s(d.sourceNote)) labels.push(`Source note: ${s(d.sourceNote)}`);
  if (d.reviewRequired === true) labels.push('Needs review');
  labels.push(...historyLabels(d));
  const src = deskSourceUrl(e);
  return {
    ...e,
    title: e.title || s(d.title), startsAt: e.startsAt ?? (s(d.startsAt) || null), endsAt: e.endsAt ?? (s(d.endsAt) || null),
    dateOnly: e.dateOnly ?? (s(d.dateOnly) || null), timezone: e.timezone || s(d.timezone) || 'America/Chicago',
    bodyOrOrganizer: e.bodyOrOrganizer || s(d.bodyOrOrganizer), areaOrJurisdiction: e.areaOrJurisdiction || s(d.areaOrJurisdiction),
    access: e.access ?? (d.access && typeof d.access === 'object' ? d.access as CivicCalendarRecord['access'] : undefined),
    sourceCheckedAt: e.sourceCheckedAt ?? (s(d.sourceCheckedAt) || null),
    status: e.status || (certainty === 'canceled' ? 'Canceled' : certainty || 'Status not confirmed'), uncertaintyLabels: labels, href: undefined,
    sourceLinks: e.sourceLinks?.length ? e.sourceLinks : src ? [{ url: src, label: 'Official source' }] : [],
    participation: participationOf(d) ?? e.participation ?? null,
  };
}

/** Shared read of imported occurrences for the Events calendar. */
export function useCivicDeskEvents(enabled: boolean) {
  return useDeskRead<CivicDesk>('civic-desk', enabled);
}

const TYPE_KEYS = ['government-meeting', 'club-social', 'community-event', 'training', 'deadline'];
const DESK_TYPE_LABELS: Record<string, string> = { 'government-meeting': 'Government meeting', 'club-social': 'Club / social', 'community-event': 'Community event', training: 'Training', deadline: 'Deadline' };
/** Shape an imported occurrence like a published event so the existing Events filters apply. */
export function deskEventToContent(e: DeskEvent): ContentRecord {
  const c = toCalendar(e);
  const d = deskData(e);
  const type = s(d.type) || (TYPE_KEYS.includes(c.type ?? '') ? c.type ?? '' : '');
  const certainty = s(d.certainty);
  const now = new Date().toISOString();
  return {
    id: `civic-${e.id}`, kind: 'event', title: c.title, body: c.body ?? '', status: certainty === 'canceled' ? 'cancelled' : 'published',
    authorName: '', version: e.version ?? 1, createdAt: now, updatedAt: now, demonstration: false,
    data: {
      eventType: type, civicStatus: certainty === 'canceled' ? '' : certainty, bodyName: c.bodyOrOrganizer ?? '', jurisdiction: c.areaOrJurisdiction ?? '',
      startsAt: c.startsAt ?? '', endsAt: c.endsAt ?? '', dateOnly: c.dateOnly ?? '', timezone: c.timezone || 'America/Chicago',
      access: c.access ?? {}, sourceLinks: c.sourceLinks ?? [], sourceCheckedAt: c.sourceCheckedAt ?? '', uncertaintyLabels: c.uncertaintyLabels ?? [],
      participation: c.participation ?? null, civicDeskHref: `/civic-desk#occ-${encodeURIComponent(e.id)}`,
      canonicalKey: deskKey(e), importedSourceUrl: deskSourceUrl(e),
    },
  };
}

/** Drop an imported occurrence only when an existing event is genuinely the same one. */
export function importedCivicExtras(existing: ContentRecord[], imported: DeskEvent[]): ContentRecord[] {
  const keys = new Set(existing.map((x) => s(x.data?.civicCanonicalKey) || s(x.data?.canonicalKey)).filter(Boolean));
  const when = (x: { startsAt?: unknown; dateOnly?: unknown }) => {
    const st = s(x.startsAt); const t = st ? new Date(st).getTime() : NaN;
    return Number.isNaN(t) ? (s(x.dateOnly) ? `d:${s(x.dateOnly)}` : '') : `t:${t}`;
  };
  const srcTime = new Set<string>();
  for (const x of existing) {
    const w = when(x.data ?? {}); if (!w) continue;
    const links = Array.isArray(x.data?.sourceLinks) ? (x.data.sourceLinks as Flex[]).map((l) => s(l.url)) : [];
    links.filter(Boolean).forEach((u) => srcTime.add(`${u}|${w}`));
  }
  return imported.filter((e) => {
    if(e.linkedPublishedRecordId)return false;
    const k = deskKey(e);
    if (k && keys.has(k)) return false;
    const c = toCalendar(e);
    const w = when({ startsAt: c.startsAt, dateOnly: c.dateOnly }); const u = deskSourceUrl(e);
    return !(w && u && srcTime.has(`${u}|${w}`));
  }).map(deskEventToContent);
}

function AgendaForm({ events, agenda, onDone }: { events: DeskEvent[]; agenda?: Agenda; onDone: () => void }) {
  const { submit, busy, feedback, setFeedback } = useSubmit('civic-agenda-save');
  const [v, setV] = useState({ occurrenceId: agenda?.occurrenceId ?? '', documentUrl: agenda?.documentUrl ?? '', documentVersion: agenda?.documentVersion ?? '', summary: agenda?.summary ?? '', decision: agenda?.decision ?? '' });
  const pre = agenda ? `ag-${agenda.id}` : 'ag-new';
  async function go(e: FormEvent) {
    e.preventDefault();
    if (!isHttps(v.documentUrl)) return setFeedback({ ok: false, text: 'Agenda document must be an HTTPS link.' });
    if (await submit(agenda?.id, { ...v, ...(agenda ? { version: agenda.version } : {}) }, 'civic-desk')) { if (!agenda) setV({ occurrenceId: '', documentUrl: '', documentVersion: '', summary: '', decision: '' }); onDone(); }
  }
  return (
    <ReadonlyFields><form className="grid gap-3 sm:grid-cols-2" onSubmit={go}>
      <div className="sm:col-span-2"><Field id={`${pre}-occ`} label="Occurrence"><select id={`${pre}-occ`} className="input" value={v.occurrenceId} onChange={(e) => setV({ ...v, occurrenceId: e.target.value })} required><option value="">Choose</option>{events.map((ev) => <option key={ev.id} value={ev.id}>{ev.title} {ev.dateOnly || (ev.startsAt ? fmtDate(ev.startsAt) : '')}</option>)}</select></Field></div>
      <Field id={`${pre}-url`} label="Document (HTTPS)"><input id={`${pre}-url`} type="url" className="input" value={v.documentUrl} onChange={(e) => setV({ ...v, documentUrl: e.target.value })} required /></Field>
      <Field id={`${pre}-ver`} label="Document version / posted date"><input id={`${pre}-ver`} className="input" value={v.documentVersion} onChange={(e) => setV({ ...v, documentVersion: e.target.value })} required /></Field>
      <div className="sm:col-span-2"><Field id={`${pre}-sum`} label="Summary"><textarea id={`${pre}-sum`} className="input" value={v.summary} onChange={(e) => setV({ ...v, summary: e.target.value })} maxLength={4000} required /></Field></div>
      <div className="sm:col-span-2"><Field id={`${pre}-dec`} label="Decision recorded (if any)"><input id={`${pre}-dec`} className="input" value={v.decision} onChange={(e) => setV({ ...v, decision: e.target.value })} maxLength={1000} /></Field></div>
      <p className="hint sm:col-span-2">Saved agendas are unverified until reviewed. Editing resets review.</p>
      <div className="sm:col-span-2 grid gap-2"><Fb f={feedback} /><div className="flex gap-2"><button className="btn btn-ink btn-sm" disabled={busy}>{busy ? 'Saving…' : 'Save agenda'}</button>{agenda && <button type="button" className="btn btn-outline btn-sm" onClick={onDone}>Cancel</button>}</div></div>
    </form></ReadonlyFields>
  );
}

function AgendaRow({ a, events, canReview }: { a: Agenda; events: DeskEvent[]; canReview: boolean }) {
  const [edit, setEdit] = useState(false);
  const [reason, setReason] = useState('');
  const rev = useSubmit('civic-agenda-review');
  const ev = events.find((e) => e.id === a.occurrenceId);
  if (edit) return <li className="panel p-4"><AgendaForm events={events} agenda={a} onDone={() => setEdit(false)} /></li>;
  return (
    <li className="panel p-4" data-testid={`row-agenda-${a.id}`}>
      <div className="flex flex-wrap gap-2 mb-1"><span className={`chip ${a.status === 'reviewed' ? 'chip-accent' : 'chip-warn'}`}>{a.status || 'unverified'}</span><span className="chip">v{a.version}</span></div>
      <p className="font-medium">{ev?.title ?? 'Occurrence not found'}</p>
      {a.documentUrl && <a className="text-primary underline text-sm break-all" href={a.documentUrl} target="_blank" rel="noopener noreferrer">Document {a.documentVersion}</a>}
      {a.summary && <p className="font-serif mt-2 whitespace-pre-wrap">{a.summary}</p>}
      {a.decision && <p className="text-sm mt-1">Decision: {a.decision}</p>}
      {canReview && <div className="mt-3 flex flex-wrap items-end gap-2">
        <button className="btn btn-outline btn-sm" onClick={() => setEdit(true)}>Edit</button>
        {a.status !== 'reviewed' && <ReadonlyFields><form className="flex flex-wrap items-end gap-2" onSubmit={async (e) => { e.preventDefault(); if (await rev.submit(a.id, { version: a.version, reason: reason.trim() }, 'civic-desk')) setReason(''); }}>
          <div className="field"><label className="label" htmlFor={`agr-${a.id}`}>Review reason</label><input id={`agr-${a.id}`} className="input" value={reason} onChange={(e) => setReason(e.target.value)} required /></div>
          <button className="btn btn-ink btn-sm" disabled={rev.busy}>{rev.busy ? 'Recording…' : `Accept version ${a.version}`}</button>
        </form></ReadonlyFields>}
      </div>}
      <div className="mt-2"><Fb f={rev.feedback} /></div>
    </li>
  );
}

const blankRecord = () => ({ canonicalKey: '', title: '', type: 'government-meeting', dateOnly: '', startsAt: '', endsAt: '', certainty: 'provisional', bodyOrOrganizer: '', areaOrJurisdiction: '', sourceUrl: '', recurrence: '', supersedesDate: '', watch: '', speakRemotely: '', writtenComments: '', observeUrl: '', remoteSpeakingUrl: '', writtenCommentUrl: '', registrationUrl: '', deadline: '', deadlineDate: '', deadlineLabel: '', callbackNote: '', specialMeetingNote: '', accommodationContact: '', preferredAccommodationDate: '', boundaryUrl: '' });
type Rec = ReturnType<typeof blankRecord>;
const tri = (v: string) => (v === 'yes' ? true : v === 'no' ? false : undefined);

function buildRecord(r: Rec): Flex {
  const toIso = (v: string) => (v ? new Date(v).toISOString() : undefined);
  const access: Flex = {}; (['watch', 'speakRemotely', 'writtenComments'] as const).forEach((k) => { const t = tri(r[k]); if (t !== undefined) access[k] = t; });
  const participation: Flex = {}; (['observeUrl', 'remoteSpeakingUrl', 'writtenCommentUrl', 'registrationUrl', 'deadlineDate', 'deadlineLabel', 'callbackNote', 'specialMeetingNote', 'accommodationContact', 'preferredAccommodationDate', 'boundaryUrl'] as const).forEach((k) => { if (r[k].trim()) participation[k] = r[k].trim(); });
  if (r.deadline) participation.deadline = toIso(r.deadline);
  const out: Flex = { canonicalKey: r.canonicalKey.trim(), title: r.title.trim(), type: r.type, timezone: 'America/Chicago', certainty: r.certainty, bodyOrOrganizer: r.bodyOrOrganizer.trim(), areaOrJurisdiction: r.areaOrJurisdiction.trim(), sourceUrl: r.sourceUrl.trim(), access, participation };
  if (r.dateOnly) out.dateOnly = r.dateOnly;
  if (r.startsAt) out.startsAt = toIso(r.startsAt);
  if (r.endsAt) out.endsAt = toIso(r.endsAt);
  if (r.recurrence.trim()) out.recurrence = r.recurrence.trim();
  if (r.supersedesDate) out.supersedesDate = r.supersedesDate;
  return out;
}

function ImportForm({ sources }: { sources: Source[] }) {
  const { submit, busy, feedback, setFeedback } = useSubmit('civic-import');
  const qc = useQueryClient();
  const [src, setSrc] = useState({ sourceId: '', label: '', url: '', observedAt: '', error: '' });
  const [rv, setRv] = useState({ method: '', evidenceReviewedAt: '', fetchedAt: '', fetchStatus: '', limitations: '', nextAction: '', coverage: '', bodyIds: '' });
  const rvT = (k: keyof typeof rv, label: string, type = 'text', hint?: string) => <Field id={`imp-rv-${k}`} label={label} hint={hint}><input id={`imp-rv-${k}`} type={type} className="input" value={rv[k]} onChange={(e) => setRv({ ...rv, [k]: e.target.value })} data-testid={`input-review-${k}`} /></Field>;
  const [recs, setRecs] = useState<Rec[]>([]);
  const [json, setJson] = useState('');
  const pick = (id: string) => { const x = sources.find((y) => y.id === id); setSrc({ ...src, sourceId: id, label: x?.label ?? src.label, url: x?.url ?? src.url }); };
  const upd = (i: number, k: keyof Rec, val: string) => setRecs(recs.map((r, n) => (n === i ? { ...r, [k]: val } : r)));
  async function go(e: FormEvent) {
    e.preventDefault();
    if (!isHttps(src.url)) return setFeedback({ ok: false, text: 'Source URL must be HTTPS.' });
    let records: Flex[] = recs.map(buildRecord);
    if (json.trim()) {
      try { const p = JSON.parse(json); if (!Array.isArray(p)) throw new Error(); records = [...records, ...p]; } catch { return setFeedback({ ok: false, text: 'JSON batch must be an array of records.' }); }
    }
    if (records.some((r) => !r.dateOnly && !r.startsAt)) return setFeedback({ ok: false, text: 'Each record needs a date or start time.' });
    const value: Flex = { sourceId: src.sourceId.trim(), label: src.label.trim(), url: src.url.trim(), observedAt: new Date(src.observedAt || Date.now()).toISOString(), records };
    if (src.error.trim()) value.error = src.error.trim();
    if (Object.values(rv).some((x) => x.trim())) {
      if (!rv.method.trim() || !rv.nextAction.trim()) return setFeedback({ ok: false, text: 'A source review needs at least a method and a next action.' });
      value.review = { method: rv.method.trim(), evidenceReviewedAt: rv.evidenceReviewedAt ? new Date(rv.evidenceReviewedAt).toISOString() : null, fetchedAt: rv.fetchedAt ? new Date(rv.fetchedAt).toISOString() : null, fetchStatus: rv.fetchStatus.trim(), limitations: rv.limitations.trim(), nextAction: rv.nextAction.trim(), coverage: rv.coverage.trim(), bodyIds: rv.bodyIds.split(',').map((x) => x.trim()).filter(Boolean) };
    }
    if (await submit(undefined, value, 'civic-desk')) { setRecs([]); setJson(''); await qc.invalidateQueries({ queryKey: ['action-desk', 'civic-maintenance-read'] }); }
  }
  const sel = (i: number, k: keyof Rec, label: string, opts: [string, string][]) => <Field id={`imp-${i}-${k}`} label={label}><select id={`imp-${i}-${k}`} className="input" value={recs[i][k]} onChange={(e) => upd(i, k, e.target.value)}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>;
  const txt = (i: number, k: keyof Rec, label: string, type = 'text', req = false) => <Field id={`imp-${i}-${k}`} label={label}><input id={`imp-${i}-${k}`} type={type} className="input" value={recs[i][k]} onChange={(e) => upd(i, k, e.target.value)} required={req} /></Field>;
  const triOpts: [string, string][] = [['', 'Unknown'], ['yes', 'Listed'], ['no', 'Not available']];
  return (
    <ReadonlyFields><form className="grid gap-4" onSubmit={go}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="imp-src" label="Existing source (optional)"><select id="imp-src" className="input" value={src.sourceId} onChange={(e) => pick(e.target.value)}><option value="">New source</option>{sources.map((x) => <option key={x.id} value={x.id}>{x.label || x.url}</option>)}</select></Field>
        <Field id="imp-sid" label="Source ID"><input id="imp-sid" className="input" value={src.sourceId} onChange={(e) => setSrc({ ...src, sourceId: e.target.value })} required /></Field>
        <Field id="imp-label" label="Source label"><input id="imp-label" className="input" value={src.label} onChange={(e) => setSrc({ ...src, label: e.target.value })} required /></Field>
        <Field id="imp-url" label="Source URL (HTTPS)"><input id="imp-url" type="url" className="input" value={src.url} onChange={(e) => setSrc({ ...src, url: e.target.value })} required /></Field>
        <Field id="imp-obs" label="Observed at" hint="Leave blank for now."><input id="imp-obs" type="datetime-local" className="input" value={src.observedAt} onChange={(e) => setSrc({ ...src, observedAt: e.target.value })} /></Field>
        <Field id="imp-err" label="Check failed? Record the error" hint="Leave blank if the source loaded (even with no records)."><input id="imp-err" className="input" value={src.error} onChange={(e) => setSrc({ ...src, error: e.target.value })} /></Field>
      </div>
      <details className="panel p-4"><summary className="cursor-pointer text-sm font-medium">Source review (optional)</summary>
        <p className="hint mt-2">Describe how this source was reviewed. Leave fetch time blank unless the server actually fetched it.</p>
        <div className="grid gap-3 sm:grid-cols-2 mt-3">{rvT('method', 'Review method')}{rvT('evidenceReviewedAt', 'Evidence reviewed at', 'datetime-local')}{rvT('fetchedAt', 'Fetched at (only if fetched)', 'datetime-local')}{rvT('fetchStatus', 'Fetch status')}{rvT('coverage', 'Coverage')}{rvT('bodyIds', 'Body IDs', 'text', 'Comma separated.')}{rvT('nextAction', 'Next action')}{rvT('limitations', 'Limitations')}</div>
      </details>
      {recs.map((_, i) => <fieldset key={i} className="panel p-4 grid gap-3 sm:grid-cols-2">
        <legend className="kicker px-1">Record {i + 1}</legend>
        {txt(i, 'canonicalKey', 'Canonical key', 'text', true)}{txt(i, 'title', 'Title', 'text', true)}
        {sel(i, 'type', 'Type', [['government-meeting', 'Government meeting'], ['club-social', 'Club / social'], ['community-event', 'Community event'], ['training', 'Training'], ['deadline', 'Deadline']])}
        {sel(i, 'certainty', 'Certainty', [['confirmed', 'Confirmed'], ['provisional', 'Provisional'], ['canceled', 'Canceled']])}
        {txt(i, 'dateOnly', 'Date only (time unknown)', 'date')}{txt(i, 'startsAt', 'Starts (Central)', 'datetime-local')}{txt(i, 'endsAt', 'Ends (Central)', 'datetime-local')}
        {txt(i, 'bodyOrOrganizer', 'Body / organizer', 'text', true)}{txt(i, 'areaOrJurisdiction', 'Jurisdiction / area', 'text', true)}{txt(i, 'sourceUrl', 'Record source URL', 'url', true)}
        {txt(i, 'recurrence', 'Recurrence note')}{txt(i, 'supersedesDate', 'Replaces earlier date', 'date')}
        {sel(i, 'watch', 'Watch', triOpts)}{sel(i, 'speakRemotely', 'Speak remotely', triOpts)}{sel(i, 'writtenComments', 'Written comments', triOpts)}
        {txt(i, 'observeUrl', 'Observe link', 'url')}{txt(i, 'remoteSpeakingUrl', 'Remote speaking link', 'url')}{txt(i, 'writtenCommentUrl', 'Written comment link', 'url')}{txt(i, 'registrationUrl', 'Registration link', 'url')}
        {txt(i, 'deadline', 'Participation deadline (Central)', 'datetime-local')}{txt(i, 'deadlineDate', 'Deadline date only', 'date')}{txt(i, 'deadlineLabel', 'Deadline as stated')}{txt(i, 'callbackNote', 'Callback / sign-in note')}{txt(i, 'specialMeetingNote', 'Special meeting note')}{txt(i, 'accommodationContact', 'Accommodation contact (official)')}{txt(i, 'preferredAccommodationDate', 'Preferred accommodation request date', 'date')}{txt(i, 'boundaryUrl', 'Official boundary lookup link', 'url')}
        <div className="sm:col-span-2"><button type="button" className="btn btn-ghost btn-sm text-destructive" onClick={() => setRecs(recs.filter((__, n) => n !== i))}>Remove record</button></div>
      </fieldset>)}
      <div><button type="button" className="btn btn-outline btn-sm" onClick={() => setRecs([...recs, blankRecord()])} data-testid="button-add-record">Add record</button></div>
      <details><summary className="cursor-pointer text-sm font-medium">JSON batch (optional)</summary>
        <Field id="imp-json" label="Records array" hint="Appended to the records above. Same fields as the import contract."><textarea id="imp-json" className="input font-mono text-xs min-h-40" value={json} onChange={(e) => setJson(e.target.value)} /></Field>
      </details>
      <p className="hint">Submitting with no records and no error records a successful check that found nothing.</p>
      <Fb f={feedback} />
      <div><button className="btn btn-ink" disabled={busy} data-testid="button-import">{busy ? 'Importing…' : 'Record source check'}</button></div>
    </form></ReadonlyFields>
  );
}

function CivicDeskInner() {
  const { data: me } = useMe();
  const { run } = useAct();
  const readonlyDesk = useReadonly();
  const q = useDeskRead<CivicDesk>('civic-desk', true);
  const [exp, setExp] = useState<{ busy: boolean; f: Feedback }>({ busy: false, f: null });
  const [newAgenda, setNewAgenda] = useState(false);
  const admin = hasRole(me?.roles);
  const maintainer = hasRole(me?.roles, 'organizer') && (mfaState(me).verified || readonlyDesk);
  const desk = q.data;
  const events = desk?.events ?? [];
  const occ = new URLSearchParams(useSearch()).get('occurrence');
  useEffect(() => { if (occ && desk) document.getElementById(`occ-${occ}`)?.parentElement?.scrollIntoView({ block: 'start' }); }, [occ, desk]);
  async function exportIcs() {
    if (exp.busy) return;
    setExp({ busy: true, f: null });
    try {
      const r = await run('civic-calendar-export', undefined, {});
      const d = (r.data ?? {}) as { calendar?: string; filename?: string };
      if (!r.ok || !d.calendar) throw new Error(r.message || 'Export failed.');
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([d.calendar], { type: 'text/calendar' })); a.download = d.filename || 'civic-calendar.ics'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      setExp({ busy: false, f: { ok: true, text: 'Snapshot downloaded.' } });
    } catch (e) { setExp({ busy: false, f: { ok: false, text: errMsg(e) } }); }
  }
  return (
    <Page>
      <PageHead kicker="Civic life" title="Civic desk" lede="Where imported meetings come from, when each source was checked, and what agendas say. Unknown stays unknown.">
        <div className="flex flex-wrap gap-2"><Link href="/events" className="btn btn-outline btn-sm">Calendar</Link><Link href="/town-hall" className="btn btn-outline btn-sm">Town hall</Link></div>
      </PageHead>
      {q.isLoading ? <Skeleton lines={6} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} title="Civic desk could not be loaded" /> : desk && <div className="space-y-10">
        <section aria-labelledby="exp-h" className="panel p-5 flex flex-wrap items-center gap-3">
          <h2 id="exp-h" className="font-display text-xl mr-auto">Calendar file</h2>
          <button className="btn btn-outline btn-sm" onClick={exportIcs} disabled={exp.busy}><Download size={14} />{exp.busy ? 'Preparing…' : 'Download snapshot'}</button>
          <a className="btn btn-ghost btn-sm" href="/api/civic/calendar.ics">Updating feed (.ics)</a>
          <div className="w-full"><Fb f={exp.f} /><p className="hint mt-1">Both contain public meeting details only. The feed follows this site’s access rules.</p><p className="hint mt-1" data-testid="text-export-dateonly">Meetings with a listed time export as timed events. Meetings known only by day (time unknown) export as dated tasks due that day, not as all-day events and not at midnight.</p></div>
        </section>
        <section aria-labelledby="src-h">
          <div className="flex items-center justify-between mb-3"><h2 id="src-h" className="font-display text-2xl">Sources</h2><button className="btn btn-ghost btn-sm" onClick={() => void q.refetch()} aria-label="Refresh"><RotateCw size={14} /></button></div>
          {(desk.sources ?? []).length === 0 ? <Empty title="No sources monitored" body="Sources appear after an administrator records the first check." /> :
            <ul className="space-y-2">{desk.sources!.map((x) => {
              const failed = x.status === 'failed' || !!x.error;
              const emptyOk = x.status === 'ok-empty';
              return <li key={x.id} className="panel p-4 flex flex-wrap gap-3 items-start" data-testid={`row-source-${x.id}`}>
                <span className={`chip ${failed ? 'chip-bad' : emptyOk ? '' : x.status === 'ok' ? 'chip-accent' : 'chip-warn'}`}>{failed ? 'Check failed' : emptyOk ? 'Checked · nothing listed' : x.status || 'Status unknown'}</span>
                <div className="min-w-0 flex-1"><a href={x.url} target="_blank" rel="noopener noreferrer" className="text-primary underline break-all">{x.label || x.url}</a>
                  <p className="hint">{x.checkedAt ? `Checked ${fmtDate(x.checkedAt, 'MMM d, yyyy h:mm a')}` : 'Never checked'}</p>
                  {failed && x.error && <p className="err">{x.error}</p>}</div>
              </li>;
            })}</ul>}
        </section>
        <section>
          {events.map((e) => <span key={e.id} id={`occ-${e.id}`} className="sr-only">{e.title}</span>)}
          <CivicCalendarView events={events.map((ev) => { const c = toCalendar(ev); const t = s(deskData(ev).type) || s(c.type); return { ...c, type: DESK_TYPE_LABELS[t] || c.type, isDeadline: t === 'deadline' }; })} title="Imported occurrences" description="Canceled, provisional and replaced listings remain shown with their history."
            renderExtra={(ce) => { const e = events.find((x) => x.id === ce.id); if (!e) return null;
              return <div className="grid gap-3"><Link href={`/participate?occurrenceId=${encodeURIComponent(e.id)}`} className="btn btn-outline btn-sm w-fit" aria-label={`Prepare privately for ${e.title}`}>Prepare privately</Link><ReminderControl e={e} enabled={!!desk.reminders?.some((r) => r.occurrenceId === e.id && r.enabled)} available={desk.remindersAvailable === true} canRemind={desk.canRemind === true} /></div>; }} />
        </section>
        <section aria-labelledby="ag-h">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3"><h2 id="ag-h" className="font-display text-2xl">Agendas</h2>{desk.canReview && !newAgenda && <button className="btn btn-outline btn-sm" onClick={() => setNewAgenda(true)}>Add agenda</button>}</div>
          {newAgenda && <div className="panel p-4 mb-4"><AgendaForm events={events} onDone={() => setNewAgenda(false)} /></div>}
          {(desk.agendas ?? []).length === 0 ? <Empty title="No agendas recorded" /> : <ul className="space-y-3">{desk.agendas!.map((a) => <AgendaRow key={a.id} a={a} events={events} canReview={!!desk.canReview} />)}</ul>}
        </section>
        {maintainer ? <div className="panel p-5 md:p-7"><CivicMaintenance /></div> : hasRole(me?.roles, 'organizer') && <Notice tone="warn">Source review needs two-factor confirmation in this session. <Link href="/account/security" className="underline">Security settings</Link></Notice>}
        {admin && <section aria-labelledby="imp-h" className="panel p-5 md:p-7"><h2 id="imp-h" className="font-display text-2xl mb-4">Record a source check</h2><ImportForm sources={desk.sources ?? []} /></section>}
      </div>}
    </Page>
  );
}
// Public read under the global gate: guests on an open community may view sources and occurrences.
export function CivicDeskPage() { return <CivicDeskInner />; }
