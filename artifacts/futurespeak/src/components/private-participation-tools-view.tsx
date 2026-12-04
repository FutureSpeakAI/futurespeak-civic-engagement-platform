import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { Download, FileText, LockKeyhole, Pause, Play, Plus, Printer, RotateCcw, Save, Trash2, Type } from 'lucide-react';
import { ReadonlyFields } from '@/components/readonly';
import { useReadonly } from '@/lib/fs';

export type ParticipationDraftType =
  | 'comment-prep'
  | 'records-request-worksheet'
  | 'petition-worksheet'
  | 'meeting-notes-follow-up';

export type TrackingStage = 'draft' | 'submitted-for-review' | 'sent' | 'receipt-recorded' | 'response-received';
export interface ParticipationFields {
  opening: string; issue: string; request: string; sources: string; custodian: string; records: string;
  dateFrom: string; dateTo: string; costPreference: string; externalUrl: string; followUpDate: string;
}
export interface ParticipationContext { occurrenceId?: string; eventId?: string; bodyId?: string; officeId?: string }
export interface ParticipationTracking { stage: TrackingStage; sentAt?: string; deliveryRoute?: string; receipt?: string; response?: string }
export interface PreparationMeeting extends ParticipationContext { title: string; sourceUrl?: string; sourceCheckedAt?: string }

export interface ParticipationDraft {
  id?: string;
  version?: number;
  type: ParticipationDraftType;
  title: string;
  body: string;
  state: string;
  updatedAt?: string | null;
  fields?: ParticipationFields;
  context?: ParticipationContext;
  reportId?: string;
  questionId?: string;
  reportStatus?: string;
  tracking?: ParticipationTracking;
}

export interface PrivateParticipationToolsViewProps {
  drafts: ParticipationDraft[];
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onSave: (draft: ParticipationDraft) => Promise<ParticipationDraft | void> | void;
  onDelete: (draft: ParticipationDraft) => Promise<void> | void;
  meetings?: PreparationMeeting[];
  initialContext?: ParticipationContext;
  onCreateReport?: (draft: ParticipationDraft) => Promise<{ id: string; version?: number; status?: string }>;
  onCreateQuestion?: (draft: ParticipationDraft, consent: boolean, attribution: 'anonymous' | 'pseudonym') => Promise<{ id: string; version?: number }>;
  onTrack?: (draft: ParticipationDraft, tracking: ParticipationTracking) => Promise<ParticipationDraft | void>;
  /** Draft key selected in the address bar, if any. */
  selectedId?: string;
  /** Update the address-bar selection. push adds a history entry. */
  onSelect?: (id: string | null, push: boolean) => void;
}

const TYPE_LABELS: Record<ParticipationDraftType, string> = {
  'comment-prep': 'Comment preparation',
  'records-request-worksheet': 'Records-request worksheet',
  'petition-worksheet': 'Petition worksheet',
  'meeting-notes-follow-up': 'Meeting notes / follow-up',
};
const STAGES: Record<TrackingStage, string> = {
  draft: 'Draft', 'submitted-for-review': 'Submitted for review', sent: 'Sent (by you)', 'receipt-recorded': 'Receipt recorded', 'response-received': 'Response received',
};
export const EMPTY_FIELDS: ParticipationFields = { opening: '', issue: '', request: '', sources: '', custodian: '', records: '', dateFrom: '', dateTo: '', costPreference: '', externalUrl: '', followUpDate: '' };

const isHttps = (u: string) => { try { return new URL(u).protocol === 'https:'; } catch { return false; } };
const words = (t: string) => (t.trim() ? t.trim().split(/\s+/).length : 0);
const ctxKey = (c?: ParticipationContext) => c?.occurrenceId ? `o:${c.occurrenceId}` : c?.eventId ? `e:${c.eventId}` : '';

function formatUpdated(value?: string | null): string {
  if (!value) return 'Update time unknown';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Update time unknown';
  return `Updated ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)}`;
}
const mmss = (sec: number) => `${Math.floor(Math.abs(sec) / 60)}:${String(Math.abs(sec) % 60).padStart(2, '0')}`;

export function draftAsText(d: ParticipationDraft): string {
  const f = d.fields ?? EMPTY_FIELDS;
  const lines = [d.title || TYPE_LABELS[d.type], TYPE_LABELS[d.type], ''];
  const add = (label: string, v: string) => { if (v.trim()) lines.push(`${label}:`, v.trim(), ''); };
  if (d.type === 'records-request-worksheet') {
    add('Records custodian', f.custodian); add('Records sought', f.records);
    if (f.dateFrom || f.dateTo) lines.push(`Date range: ${f.dateFrom || 'unspecified'} to ${f.dateTo || 'unspecified'}`, '');
    add('Cost preference', f.costPreference);
  } else {
    add('Opening', f.opening); add('Issue', f.issue); add('Request', f.request);
  }
  if (d.type === 'petition-worksheet') add('Organizer page', f.externalUrl);
  add('Text', d.body); add('Sources', f.sources);
  if (f.followUpDate) lines.push(`Follow up on: ${f.followUpDate}`, '');
  if(d.context)for(const [label,value] of Object.entries(d.context))if(value)lines.push(`${label}: ${value}`);
  if(d.tracking){
    lines.push('',`Private tracking (self-reported): ${d.tracking.stage}`);
    if(d.tracking.sentAt)lines.push(`Sent on (recorded by you): ${d.tracking.sentAt}`);
    if(d.tracking.deliveryRoute)lines.push(`Delivery route: ${d.tracking.deliveryRoute}`);
    if(d.tracking.receipt)lines.push(`Receipt: ${d.tracking.receipt}`);
    if(d.tracking.response)lines.push(`Response: ${d.tracking.response}`);
  }
  lines.push('Prepared privately. Not submitted by this site.');
  return lines.join('\n');
}

function Timer() {
  const [mode, setMode] = useState<'countdown' | 'elapsed'>('countdown');
  const [limit, setLimit] = useState(3);
  const [sec, setSec] = useState(0);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => setSec((x) => x + 1), 1000);
    return () => window.clearInterval(t);
  }, [running]);
  const remaining = limit * 60 - sec;
  const shown = mode === 'countdown' ? remaining : sec;
  return (
    <div className="panel p-4 grid gap-3" role="group" aria-labelledby="timer-h">
      <p id="timer-h" className="kicker">Speaking timer</p>
      <div className="flex flex-wrap gap-3 items-end">
        <div className="field !mb-0"><label className="label" htmlFor="timer-mode">Mode</label><select id="timer-mode" className="input" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}><option value="countdown">Countdown</option><option value="elapsed">Elapsed</option></select></div>
        {mode === 'countdown' && <div className="field !mb-0"><label className="label" htmlFor="timer-limit">Minutes allowed</label><input id="timer-limit" type="number" min={1} max={30} className="input w-24" value={limit} onChange={(e) => setLimit(Math.max(1, Math.min(30, Number(e.target.value) || 1)))} /></div>}
      </div>
      <p className={`font-display text-5xl tabular-nums ${mode === 'countdown' && remaining < 0 ? 'text-destructive' : ''}`} role="timer" aria-live="off">{mode === 'countdown' && remaining < 0 ? '-' : ''}{mmss(shown)}</p>
      {mode === 'countdown' && remaining <= 0 && <p className="hint" role="status">Time allowed has passed. Nothing is submitted.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-ink btn-sm" onClick={() => setRunning(!running)}>{running ? <><Pause size={14} aria-hidden="true" />Pause</> : <><Play size={14} aria-hidden="true" />Start</>}</button>
        <button type="button" className="btn btn-outline btn-sm" onClick={() => { setRunning(false); setSec(0); }}><RotateCcw size={14} aria-hidden="true" />Reset</button>
      </div>
    </div>
  );
}

function TrackingForm({ draft, onTrack, readonly }: { readonly: boolean; draft: ParticipationDraft; onTrack: NonNullable<PrivateParticipationToolsViewProps['onTrack']> }) {
  const [t, setT] = useState<ParticipationTracking>(draft.tracking ?? { stage: 'draft' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <fieldset className="grid gap-3 rounded-md border border-border p-4 sm:grid-cols-2" disabled={readonly}>
      <legend className="label px-1">Private tracking</legend>
      <p className="hint sm:col-span-2">These are your own private notes about what you did elsewhere. The app sends nothing, contacts no one, and awards nothing automatically.</p>
      <div className="field"><label className="label" htmlFor="trk-stage">Stage</label><select id="trk-stage" className="input" value={t.stage} onChange={(e) => setT({ ...t, stage: e.target.value as TrackingStage })}>{Object.entries(STAGES).filter(([k]) => draft.type !== 'meeting-notes-follow-up' || k !== 'submitted-for-review').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      <div className="field"><label className="label" htmlFor="trk-sent">Sent on</label><input id="trk-sent" type="date" className="input" value={t.sentAt ?? ''} onChange={(e) => setT({ ...t, sentAt: e.target.value })} /></div>
      <div className="field sm:col-span-2"><label className="label" htmlFor="trk-route">Delivery route</label><input id="trk-route" className="input" maxLength={200} value={t.deliveryRoute ?? ''} onChange={(e) => setT({ ...t, deliveryRoute: e.target.value })} placeholder="For example: clerk's online portal" /></div>
      <div className="field sm:col-span-2"><label className="label" htmlFor="trk-receipt">Receipt</label><input id="trk-receipt" className="input" maxLength={500} value={t.receipt ?? ''} onChange={(e) => setT({ ...t, receipt: e.target.value })} /></div>
      <div className="field sm:col-span-2"><label className="label" htmlFor="trk-response">Response</label><textarea id="trk-response" className="input min-h-20" maxLength={4000} value={t.response ?? ''} onChange={(e) => setT({ ...t, response: e.target.value })} /></div>
      {msg && <p className={`sm:col-span-2 text-sm ${msg.ok ? 'hint' : 'err'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
      <div className="sm:col-span-2"><button type="button" className="btn btn-outline btn-sm" disabled={busy || readonly || !draft.id} onClick={async () => {
        setBusy(true); setMsg(null);
        try { await onTrack(draft, t); setMsg({ ok: true, text: 'Private tracking recorded.' }); }
        catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'Tracking was not saved.' }); }
        finally { setBusy(false); }
      }}>{busy ? 'Recording…' : 'Record tracking privately'}</button>{!draft.id && <span className="hint ml-2">Save the draft first.</span>}</div>
    </fieldset>
  );
}

function DraftSkeleton() {
  return (
    <div className="space-y-3" aria-label="Loading private drafts" aria-busy="true" role="status">
      <span className="sr-only">Loading private drafts</span>
      {[0, 1].map((item) => <div className="panel p-5" key={item}><div className="skel h-4 w-32 mb-3" /><div className="skel h-6 w-3/4 mb-3" /><div className="skel h-4 w-full" /></div>)}
    </div>
  );
}

export function PrivateParticipationToolsView({
  drafts, isLoading = false, error, onRetry, onSave, onDelete, meetings = [], initialContext, onCreateReport, onCreateQuestion, onTrack, selectedId = '', onSelect,
}: PrivateParticipationToolsViewProps) {
  const [editing, setEditing] = useState<ParticipationDraft | null>(null);
  const [mode, setMode] = useState<'edit' | 'read'>('edit');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'status' | 'error'; text: string } | null>(null);
  const readonly = useReadonly();
  const [qConsent, setQConsent] = useState(false);
  const [qAttr, setQAttr] = useState<'anonymous' | 'pseudonym'>('anonymous');
  const titleRef = useRef<HTMLInputElement>(null);
  const existing = drafts.find((draft) => draft.id === editing?.id);
  const f = editing?.fields ?? EMPTY_FIELDS;
  const setF = (patch: Partial<ParticipationFields>) => editing && setEditing({ ...editing, fields: { ...f, ...patch } });

  useEffect(() => { if (editing && mode === 'edit') titleRef.current?.focus(); }, [editing?.id, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Hydrate from the address bar once the draft is loaded; refetches never overwrite open edits.
  useEffect(() => {
    if (selectedId) {
      if (editing?.id === selectedId) return;
      const d = drafts.find((x) => x.id === selectedId);
      if (d) openDraft(d);
    } else if (editing?.id) {
      setEditing(null); setConfirmDelete(false);
    }
  }, [selectedId, drafts]); // eslint-disable-line react-hooks/exhaustive-deps

  function openDraft(draft: ParticipationDraft) {
    setEditing({ ...draft, fields: { ...EMPTY_FIELDS, ...(draft.fields ?? {}) } });
    setMode('edit'); setConfirmDelete(false); setFeedback(null); setQConsent(false);
  }

  async function saveDraft() {
    if (!editing) return;
    if (editing.type === 'petition-worksheet' && f.externalUrl && !isHttps(f.externalUrl)) { setFeedback({ kind: 'error', text: 'The organizer page must be an HTTPS link.' }); return; }
    setBusy(true);
    setFeedback({ kind: 'status', text: 'Saving private draft…' });
    try {
      const saved = await onSave({ ...editing, title: editing.title.trim() });
      if (saved) {
        setEditing((cur) => cur ? { ...cur, id: saved.id, version: saved.version, updatedAt: saved.updatedAt } : cur);
        if (saved.id && saved.id !== selectedId) onSelect?.(saved.id, false);
      }
      setFeedback({ kind: 'status', text: 'Draft saved privately.' });
    } catch (reason) {
      setFeedback({ kind: 'error', text: reason instanceof Error ? reason.message : 'The draft could not be saved. Try again.' });
    } finally { setBusy(false); }
  }

  async function deleteDraft() {
    if (!editing || !editing.id) return;
    setBusy(true);
    try {
      await onDelete(editing);
      setEditing(null); setConfirmDelete(false);
      onSelect?.(null, false);
      setFeedback({ kind: 'status', text: 'Draft deleted.' });
    } catch (reason) {
      setFeedback({ kind: 'error', text: reason instanceof Error ? reason.message : 'The draft could not be deleted. Try again.' });
    } finally { setBusy(false); }
  }

  async function native(kind: 'report' | 'question') {
    if (!editing || readonly) return;
    if (editing.type === 'petition-worksheet' && f.externalUrl && !isHttps(f.externalUrl)) { setFeedback({ kind: 'error', text: 'The organizer page must be an HTTPS link.' }); return; }
    setBusy(true); setFeedback({ kind: 'status', text: 'Saving current edits first…' });
    try {
      // Save current edits so the promoted text, context and sources match the durable draft.
      const saved = await onSave({ ...editing, title: editing.title.trim() });
      let current: ParticipationDraft = saved ? { ...editing, id: saved.id, version: saved.version, updatedAt: saved.updatedAt } : editing;
      setEditing(current);
      if (current.id && current.id !== selectedId) onSelect?.(current.id, false);
      if (!current.id) throw new Error('Save the draft first.');
      if (kind === 'report' && onCreateReport) {
        const r = await onCreateReport(current);
        current = { ...current, reportId: r.id, reportStatus: r.status ?? current.reportStatus, version: r.version ?? current.version };
        setFeedback({ kind: 'status', text: 'Your own article draft was created. Open it to edit and submit through normal review.' });
      } else if (kind === 'question' && onCreateQuestion) {
        const r = await onCreateQuestion(current, qConsent, qAttr);
        current = { ...current, questionId: r.id, version: r.version ?? current.version };
        setFeedback({ kind: 'status', text: 'A private town hall question was created with this context.' });
      }
      setEditing(current);
    } catch (e) { setFeedback({ kind: 'error', text: e instanceof Error ? e.message : 'Not created.' }); }
    finally { setBusy(false); }
  }

  function download() {
    if (!editing) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([draftAsText(editing)], { type: 'text/plain;charset=utf-8' }));
    a.download = `${(editing.title || TYPE_LABELS[editing.type]).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'draft'}.txt`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  const meetingFor = (c?: ParticipationContext) => meetings.find((m) => ctxKey(m) === ctxKey(c));
  const meeting = meetingFor(editing?.context);

  return (
    <section className="mx-auto w-full max-w-5xl px-4 py-8 md:px-8 md:py-12" aria-labelledby="participation-tools-title">
      <style>{`@media print { body:has(#participation-print) * { visibility: hidden !important; } body #participation-print, body #participation-print * { visibility: visible !important; } #participation-print { position: absolute; left: 0; top: 0; width: 100%; padding: 2rem; font-size: 14pt; color: #1a1a1a; } }`}</style>
      <header className="mb-7 border-b border-border pb-6 md:mb-9 print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <p className="kicker">Private workspace</p>
          <span className="chip chip-accent"><LockKeyhole size={11} aria-hidden="true" />Private to you</span>
        </div>
        <h2 id="participation-tools-title" className="mt-2 font-display text-3xl md:text-4xl font-semibold">Participation tools</h2>
        <p className="mt-3 max-w-2xl font-serif text-lg leading-relaxed text-muted-foreground">Prepare a comment, a records request, a petition outline, or meeting notes. These are drafts only; nothing here is sent or submitted.</p>
        <p className="mt-2 max-w-2xl hint" data-testid="text-tools-petition-note">Petition worksheets here are for private planning only. They do not collect signatures or establish a valid petition.</p>
      </header>
      {editing ? (
        <form className="panel p-5 md:p-7" onSubmit={(event) => { event.preventDefault(); void saveDraft(); }} aria-label="Private draft editor">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
            <div>
              <p className="kicker">{TYPE_LABELS[editing.type]}</p>
              <p className="meta mt-1">{editing.id ? `${formatUpdated(existing?.updatedAt ?? editing.updatedAt)} · v${editing.version ?? 1}` : 'Not saved yet'}</p>
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="View mode">
              <button type="button" className={`btn btn-sm ${mode === 'edit' ? 'btn-ink' : 'btn-outline'}`} aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>Edit</button>
              <button type="button" className={`btn btn-sm ${mode === 'read' ? 'btn-ink' : 'btn-outline'}`} aria-pressed={mode === 'read'} onClick={() => setMode('read')}><Type size={14} aria-hidden="true" />Large-text read</button>
            </div>
          </div>

          {mode === 'read' ? (
            <div className="mt-5 grid gap-5">
              <div id="participation-print" className="font-serif text-2xl leading-relaxed whitespace-pre-wrap md:text-3xl" aria-label="Large-text reading view">{draftAsText(editing)}</div>
            </div>
          ) : (
            <ReadonlyFields><div className="mt-5 grid gap-4 md:grid-cols-2">
              <div className="field">
                <label className="label" htmlFor="participation-draft-type">Draft type</label>
                <select id="participation-draft-type" className="input" value={editing.type} onChange={(event) => setEditing({ ...editing, type: event.target.value as ParticipationDraftType })} disabled={busy}>
                  {Object.entries(TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </div>
              <div className="field">
                <label className="label" htmlFor="participation-draft-title">Title <span className="hint font-normal">(optional)</span></label>
                <input ref={titleRef} id="participation-draft-title" className="input" maxLength={240} value={editing.title} onChange={(event) => setEditing({ ...editing, title: event.target.value })} disabled={busy} />
              </div>
              <div className="field md:col-span-2">
                <label className="label" htmlFor="participation-context">Meeting or event</label>
                <select id="participation-context" className="input" value={ctxKey(editing.context)} onChange={(e) => { const m = meetings.find((x) => ctxKey(x) === e.target.value); setEditing({ ...editing, context: m ? { occurrenceId: m.occurrenceId, eventId: m.eventId, bodyId: m.bodyId, officeId: m.officeId } : {} }); }}>
                  <option value="">No meeting linked</option>
                  {meetings.map((m) => <option key={ctxKey(m)} value={ctxKey(m)}>{m.title}</option>)}
                  {editing.context && ctxKey(editing.context) && !meeting && <option value={ctxKey(editing.context)}>Linked record (not in current list)</option>}
                </select>
                {meeting?.sourceUrl && <p className="hint"><a className="underline" href={meeting.sourceUrl} target="_blank" rel="noopener noreferrer">Official source</a>{meeting.sourceCheckedAt ? ` · checked ${formatUpdated(meeting.sourceCheckedAt).replace('Updated ', '')}` : ''}</p>}
              </div>
              {editing.type === 'petition-worksheet' && <p className="hint md:col-span-2" role="note" data-testid="text-petition-worksheet-note">This is a private planning worksheet. It does not collect signatures or create a legally valid petition. Check the receiving body's official requirements before you circulate or file anything.</p>}

              {editing.type === 'records-request-worksheet' ? <>
                <div className="field"><label className="label" htmlFor="pf-custodian">Records custodian</label><input id="pf-custodian" className="input" maxLength={300} value={f.custodian} onChange={(e) => setF({ custodian: e.target.value })} /></div>
                <div className="field"><label className="label" htmlFor="pf-cost">Cost preference</label><input id="pf-cost" className="input" maxLength={300} value={f.costPreference} onChange={(e) => setF({ costPreference: e.target.value })} placeholder="For example: notify me before costs exceed $25" /></div>
                <div className="field md:col-span-2"><label className="label" htmlFor="pf-records">Records sought</label><textarea id="pf-records" className="input min-h-24" maxLength={4000} value={f.records} onChange={(e) => setF({ records: e.target.value })} /></div>
                <div className="field"><label className="label" htmlFor="pf-from">Date range from</label><input id="pf-from" type="date" className="input" value={f.dateFrom} onChange={(e) => setF({ dateFrom: e.target.value })} /></div>
                <div className="field"><label className="label" htmlFor="pf-to">Date range to</label><input id="pf-to" type="date" className="input" value={f.dateTo} min={f.dateFrom || undefined} onChange={(e) => setF({ dateTo: e.target.value })} /></div>
                <p className="hint md:col-span-2">Response deadlines differ by agency and law. This worksheet keeps no universal countdown; record your own follow-up date below.</p>
              </> : <>
                <div className="field md:col-span-2"><label className="label" htmlFor="pf-opening">{editing.type === 'comment-prep' ? 'Opening (who you are, which item)' : 'Opening'}</label><textarea id="pf-opening" className="input min-h-16" maxLength={2000} value={f.opening} onChange={(e) => setF({ opening: e.target.value })} /></div>
                <div className="field"><label className="label" htmlFor="pf-issue">Issue</label><textarea id="pf-issue" className="input min-h-20" maxLength={4000} value={f.issue} onChange={(e) => setF({ issue: e.target.value })} /></div>
                <div className="field"><label className="label" htmlFor="pf-request">Request</label><textarea id="pf-request" className="input min-h-20" maxLength={4000} value={f.request} onChange={(e) => setF({ request: e.target.value })} /></div>
              </>}
              {editing.type === 'petition-worksheet' && <div className="field md:col-span-2"><label className="label" htmlFor="pf-url">Organizer page (HTTPS, optional)</label><input id="pf-url" type="url" className="input" value={f.externalUrl} aria-invalid={!!f.externalUrl && !isHttps(f.externalUrl)} onChange={(e) => setF({ externalUrl: e.target.value })} /></div>}
              <div className="field md:col-span-2">
                <label className="label" htmlFor="participation-draft-body">{editing.type === 'comment-prep' ? 'Full comment' : editing.type === 'meeting-notes-follow-up' ? 'Meeting notes' : 'Working text'}</label>
                <textarea id="participation-draft-body" className="input min-h-[13rem]" value={editing.body} onChange={(event) => setEditing({ ...editing, body: event.target.value })} disabled={busy} aria-describedby="pf-wc" />
                <p id="pf-wc" className="hint" aria-live="polite">{words(editing.body)} words{editing.type === 'comment-prep' ? ` · about ${Math.max(1, Math.round(words(editing.body) / 130))} min spoken` : ''}</p>
              </div>
              <div className="field"><label className="label" htmlFor="pf-sources">Sources (one per line)</label><textarea id="pf-sources" className="input min-h-20" maxLength={4000} value={f.sources} onChange={(e) => setF({ sources: e.target.value })} /></div>
              <div className="field"><label className="label" htmlFor="pf-follow">Follow-up date</label><input id="pf-follow" type="date" className="input" value={f.followUpDate} onChange={(e) => setF({ followUpDate: e.target.value })} /></div>
            </div></ReadonlyFields>
          )}

          {editing.type === 'comment-prep' && <div className="mt-5"><Timer /></div>}
          <div className="mt-5 flex flex-wrap gap-2 border-t border-border pt-4">
            <button type="button" className="btn btn-outline btn-sm" onClick={download}><Download size={14} aria-hidden="true" />Download text</button>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => { setMode('read'); setTimeout(() => window.print(), 50); }}><Printer size={14} aria-hidden="true" />Print</button>
          </div>

          {editing.type === 'meeting-notes-follow-up' && (
            <div className="mt-5 grid gap-4 rounded-md border border-border p-4">
              <p className="kicker">Publish elsewhere on FutureSpeak.AI</p>
              <div className="flex flex-wrap items-center gap-2">
                {editing.reportId ? <>
                  <Link className="btn btn-outline btn-sm" href={`/account/contributions?resume=${encodeURIComponent(editing.reportId)}`}>Open your article draft</Link>
                  <span className="chip">{editing.reportStatus ? `Article status: ${editing.reportStatus}` : 'Article status shown in your contributions'}</span>
                </> : <button type="button" className="btn btn-outline btn-sm" disabled={busy || readonly || !onCreateReport} onClick={() => void native('report')}>Start an article draft from these notes</button>}
              </div>
              <p className="hint">Creates your own article draft. It is reviewed only after you submit it from your contributions.</p>
              {editing.questionId ? <Link className="btn btn-outline btn-sm w-fit" href={`/town-hall?question=${encodeURIComponent(editing.questionId)}`}>Open your town hall question</Link> : <div className="grid gap-2">
                <ReadonlyFields><div className="grid gap-2">
                <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={qConsent} onChange={(e) => setQConsent(e.target.checked)} /><span>Reviewers may publish this question's title and text after review.</span></label>
                <div className="field"><label className="label" htmlFor="pf-qattr">If published, show me as</label><select id="pf-qattr" className="input" value={qAttr} onChange={(e) => setQAttr(e.target.value as typeof qAttr)}><option value="anonymous">Anonymous resident</option><option value="pseudonym">My display name</option></select></div>
                </div></ReadonlyFields>
                <button type="button" className="btn btn-outline btn-sm w-fit" disabled={busy || readonly || !onCreateQuestion} onClick={() => void native('question')}>Suggest a town hall question</button>
              </div>}
            </div>
          )}
          {onTrack && editing.id && <div className="mt-5"><TrackingForm key={`${editing.id}-${editing.version}`} readonly={readonly} draft={editing} onTrack={async (d, t) => { const r = await onTrack(d, t); if (r) setEditing((c) => c ? { ...c, version: r.version, tracking: r.tracking } : c); }} /></div>}

          {feedback && <p className={`mt-4 text-sm ${feedback.kind === 'error' ? 'err' : 'hint'}`} role={feedback.kind === 'error' ? 'alert' : 'status'} aria-live="polite">{feedback.text}</p>}
          {confirmDelete && (
            <div className="mt-5 border-l-2 border-destructive bg-destructive/5 p-4" role="group" aria-label="Confirm draft deletion">
              <p className="text-sm font-medium">Delete this private draft?</p>
              <p className="hint mt-1">This cannot be undone.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="btn btn-danger btn-sm" onClick={() => void deleteDraft()} disabled={busy}>Confirm delete</button>
                <button type="button" className="btn btn-outline btn-sm" onClick={() => setConfirmDelete(false)} disabled={busy}>Keep draft</button>
              </div>
            </div>
          )}
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="submit" className="btn btn-ink" disabled={busy || readonly}><Save size={15} aria-hidden="true" />{busy ? 'Saving…' : 'Save draft'}</button>
            {editing.id && !confirmDelete && <button type="button" className="btn btn-outline" onClick={() => setConfirmDelete(true)} disabled={busy || readonly}><Trash2 size={15} aria-hidden="true" />Delete draft</button>}
            <button type="button" className="btn btn-ghost" onClick={() => { setEditing(null); setFeedback(null); setConfirmDelete(false); onSelect?.(null, false); }} disabled={busy}>Close editor</button>
          </div>
        </form>
      ) : (
        <div className="grid gap-7 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h3 className="font-display text-2xl">Your drafts</h3>
              <button type="button" className="btn btn-ink" onClick={() => openDraft({ type: 'comment-prep', title: '', body: '', state: 'draft', fields: { ...EMPTY_FIELDS }, context: initialContext ?? {} })}><Plus size={16} aria-hidden="true" />New draft</button>
            </div>
            {feedback && <p className="mb-4 text-sm" role="status" aria-live="polite">{feedback.text}</p>}
            {isLoading ? <DraftSkeleton /> : error ? (
              <div className="panel p-6" role="alert">
                <p className="kicker !text-destructive">Drafts unavailable</p>
                <p className="mt-2 font-serif text-lg">Your private drafts could not be loaded.</p>
                <p className="hint mt-1">{error}</p>
                {onRetry && <button type="button" className="btn btn-outline mt-4" onClick={onRetry}>Try again</button>}
              </div>
            ) : drafts.length === 0 ? (
              <div className="panel border-dashed p-7 md:p-9">
                <FileText size={22} aria-hidden="true" className="text-primary" />
                <h4 className="mt-3 font-display text-xl">No drafts yet</h4>
                <p className="mt-1 font-serif text-lg text-muted-foreground">Start a private working note when you are ready. It stays a draft until you choose what to do with it elsewhere.</p>
              </div>
            ) : (
              <ul className="divide-y divide-border border-y border-border">
                {drafts.map((draft, index) => (
                  <li key={draft.id ?? `draft-${index}`} className="py-4">
                    <button type="button" className="group w-full rounded-sm text-left focus-visible:outline" onClick={() => { openDraft(draft); if (draft.id) onSelect?.(draft.id, true); }} aria-label={`Edit draft: ${draft.title || TYPE_LABELS[draft.type]}`}>
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="kicker">{TYPE_LABELS[draft.type] ?? 'Draft'}</span>
                        <span className="chip">{STAGES[draft.tracking?.stage ?? 'draft']}</span>
                        {meetingFor(draft.context) && <span className="chip">{meetingFor(draft.context)!.title}</span>}
                      </span>
                      <span className="mt-1 block font-display text-xl font-semibold group-hover:text-primary">{draft.title || 'Untitled draft'}</span>
                      <span className="meta mt-1 block">{formatUpdated(draft.updatedAt)}</span>
                      <span className="mt-2 block line-clamp-2 font-serif text-base text-muted-foreground">{draft.body || draft.fields?.records || 'No text saved yet.'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <aside className="h-fit border-l-2 border-accent/60 bg-accent/[0.07] p-5">
            <p className="kicker mb-2">A useful boundary</p>
            <h3 className="font-display text-xl">Preparation is not submission.</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">Saving keeps your working copy here. Downloads and prints go to your device. There is no send action; tracking records only what you tell it.</p>
          </aside>
        </div>
      )}
    </section>
  );
}
