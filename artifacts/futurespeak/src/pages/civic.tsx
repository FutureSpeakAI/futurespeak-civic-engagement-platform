import { useMemo, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useUrlState } from '@/lib/url-state';
import { getGetWorkspaceQueryKey, getListRecordsQueryKey, useListRecords, type ContentRecord } from '@workspace/api-client-react';
import { useWorkspace } from '@/components/parts';
import { PrivateParticipationToolsView, type ParticipationDraft } from '@/components/civic-views';
import { EMPTY_FIELDS, draftAsText, type ParticipationContext, type ParticipationFields, type ParticipationTracking, type PreparationMeeting } from '@/components/private-participation-tools-view';
import { Notice, Page, PageHead, SignInPrompt } from '@/components/shell';
import { useAct, useMe, errMsg } from '@/lib/fs';
import { ReadonlyFields } from '@/components/readonly';

type StoredDraft = { key: string; kind: string; title: string; body: string; version: number; updatedAt: string };
type ActivityCategory = 'follow-meeting' | 'community-event' | 'public-comment' | 'petition-action' | 'public-record-request' | 'meeting-notes' | 'substantive-followup' | 'accessibility-contribution' | 'civic-record-correction';

const activityLabels: Record<ActivityCategory, string> = {
  'follow-meeting': 'Follow a government meeting',
  'community-event': 'Attend a community event',
  'public-comment': 'Submit a public comment or testimony',
  'petition-action': 'Take a meaningful petition action',
  'public-record-request': 'Submit a public-records request',
  'meeting-notes': 'Share reviewed meeting notes',
  'substantive-followup': 'Follow up on a documented civic question',
  'accessibility-contribution': 'Contribute an accessibility improvement',
  'civic-record-correction': 'Submit a civic-calendar correction',
};

function CivicActivityForm() {
  const { run, pending } = useAct();
  const qc = useQueryClient();
  const eventsQuery = useListRecords({ kind: 'event', view: 'public' }, { query: { queryKey: getListRecordsQueryKey({ kind: 'event', view: 'public' }), staleTime: 60_000 } });
  const events = (eventsQuery.data?.items ?? []) as ContentRecord[];
  const [category, setCategory] = useState<ActivityCategory>('public-comment');
  const [activityDate, setActivityDate] = useState(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date()));
  const [eventId, setEventId] = useState('');
  const [method, setMethod] = useState<'in-person' | 'remote' | 'recording' | 'accessible-remote'>('in-person');
  const [completionState, setCompletionState] = useState<'prepared' | 'submitted' | 'delivered' | 'reviewed'>('submitted');
  const [petitionKey, setPetitionKey] = useState('');
  const [subjectKey, setSubjectKey] = useState('');
  const [description, setDescription] = useState('');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const matchingEvents = useMemo(() => events.filter((event) => {
    const eventType = String(event.data?.eventType ?? '');
    return category === 'follow-meeting' ? eventType === 'government-meeting'
      : category === 'community-event' ? ['club-social', 'community-event', 'training'].includes(eventType)
      : false;
  }), [category, events]);
  const needsEvent = category === 'follow-meeting' || category === 'community-event';

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFeedback(null);
    try {
      const result = await run('civic-contribution', undefined, {
        category, activityDate, description: description.trim(),
        evidenceKey: `self-reported:${crypto.randomUUID()}`,
        completionState,
        evidenceLabel: 'self-reported',
        ...(needsEvent ? { eventId, participationMethod: method } : {}),
        ...(category === 'petition-action' ? { petitionKey: petitionKey.trim() } : {}),
        ...(category === 'substantive-followup' ? { subjectKey: subjectKey.trim() } : {}),
      });
      if (!result.ok) throw new Error(result.message || 'The activity could not be recorded.');
      setFeedback({ ok: true, text: result.message || 'Your private activity record was saved.' });
      setDescription('');
      setPetitionKey('');
      setSubjectKey('');
      setEventId('');
      await qc.invalidateQueries({ queryKey: getGetWorkspaceQueryKey() });
    } catch (reason) {
      setFeedback({ ok: false, text: errMsg(reason) });
    }
  }

  return (
    <section className="panel mx-auto mb-8 w-full max-w-5xl p-5 md:p-7" aria-labelledby="record-activity-title">
      <p className="kicker">Private activity record</p>
      <h2 id="record-activity-title" className="mt-2 font-display text-2xl">Record completed civic activity</h2>
      <p className="hint mt-2">This records your claim privately; it does not submit comments, contact offices, sign petitions, RSVP, or notify organizers. Do not include private contact details or signature lists.</p>
      <ReadonlyFields><form className="mt-5 grid gap-4 md:grid-cols-2" onSubmit={submit}>
        <div className="field md:col-span-2">
          <label className="label" htmlFor="civic-activity-category">Activity type</label>
          <select id="civic-activity-category" className="input" value={category} onChange={(e) => { setCategory(e.target.value as ActivityCategory); setEventId(''); }}>
            {Object.entries(activityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="civic-activity-date">Date completed</label>
          <input id="civic-activity-date" type="date" className="input" value={activityDate} max={new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date())} onChange={(e) => setActivityDate(e.target.value)} required />
          <p className="hint">Week limits use Monday–Sunday in America/Chicago.</p>
        </div>
        <div className="field">
          <label className="label" htmlFor="civic-completion-state">Completion status</label>
          <select id="civic-completion-state" className="input" value={completionState} onChange={(e) => setCompletionState(e.target.value as typeof completionState)}>
            <option value="prepared">Prepared only</option>
            <option value="submitted">Submitted</option>
            <option value="delivered">Delivered</option>
            <option value="reviewed">Reviewed</option>
          </select>
          {['public-comment', 'public-record-request'].includes(category) && <p className="hint">Preparation alone is not eligible for these categories.</p>}
        </div>
        {needsEvent && <div className="field md:col-span-2">
          <label className="label" htmlFor="civic-event">Published event</label>
          <select id="civic-event" className="input" value={eventId} onChange={(e) => setEventId(e.target.value)} required>
            <option value="">Choose a matching event</option>
            {matchingEvents.map((event) => <option key={event.id} value={event.id}>{event.title}</option>)}
          </select>
          {eventsQuery.isLoading && <p className="hint">Loading published events…</p>}
          {eventsQuery.error && <p className="err" role="alert">{errMsg(eventsQuery.error)}</p>}
          {!eventsQuery.isLoading && !eventsQuery.error && matchingEvents.length === 0 && <p className="hint">No published event of this type is available. Date-only events cannot be reported as attended.</p>}
        </div>}
        {needsEvent && <div className="field">
          <label className="label" htmlFor="civic-participation-method">How did you take part?</label>
          <select id="civic-participation-method" className="input" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
            <option value="in-person">In person</option>
            <option value="remote">Remote</option>
            <option value="recording">Recording</option>
            <option value="accessible-remote">Accessible remote option</option>
          </select>
        </div>}
        {category === 'petition-action' && <div className="field md:col-span-2">
          <label className="label" htmlFor="civic-petition-key">Petition label</label>
          <input id="civic-petition-key" className="input" value={petitionKey} onChange={(e) => setPetitionKey(e.target.value)} maxLength={200} required />
          <p className="hint">One qualifying activity per petition. Do not enter signatory names or contact details.</p>
        </div>}
        {category === 'substantive-followup' && <div className="field md:col-span-2">
          <label className="label" htmlFor="civic-followup-key">Previously documented question or issue</label>
          <input id="civic-followup-key" className="input" value={subjectKey} onChange={(e) => setSubjectKey(e.target.value)} maxLength={200} required />
        </div>}
        <div className="field md:col-span-2">
          <label className="label" htmlFor="civic-activity-description">Brief activity description</label>
          <textarea id="civic-activity-description" className="input min-h-28" value={description} onChange={(e) => setDescription(e.target.value)} minLength={5} maxLength={2000} required />
          <p className="hint">This description is stored in your private activity history. Claims marked self-reported remain labeled that way.</p>
        </div>
        {feedback && <div className="md:col-span-2"><Notice tone={feedback.ok ? 'ok' : 'bad'}>{feedback.text}</Notice></div>}
        <div className="md:col-span-2"><button type="submit" className="btn btn-ink" disabled={pending || (needsEvent && !eventId)}>{pending ? 'Recording…' : 'Record activity privately'}</button></div>
      </form></ReadonlyFields>
    </section>
  );
}

type ParseDraftValue = Record<string, unknown>;
const TYPES = ['comment-prep', 'records-request-worksheet', 'petition-worksheet', 'meeting-notes-follow-up'];
const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** Legacy plaintext (or unrecognised JSON) private notes stay readable and reopenable, unchanged.
 *  Nothing is written on read; an explicit Save converts the note to the structured envelope. */
function legacyDraft(row: StoredDraft): ParticipationDraft {
  return {
    id: row.key, version: row.version, type: 'meeting-notes-follow-up' as ParticipationDraft['type'], title: row.title || '',
    body: typeof row.body === 'string' ? row.body : '', state: 'draft', updatedAt: row.updatedAt,
    fields: { ...EMPTY_FIELDS }, context: {},
  };
}
function parseDraft(row: StoredDraft): ParticipationDraft | null {
  let value: ParseDraftValue;
  try { value = JSON.parse(row.body) as ParseDraftValue; } catch { return legacyDraft(row); }
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !TYPES.includes(str(value.type))) return legacyDraft(row);
    const rf = (value.fields && typeof value.fields === 'object' ? value.fields : {}) as Record<string, unknown>;
    const fields = Object.fromEntries(Object.keys(EMPTY_FIELDS).map((k) => [k, str(rf[k])])) as unknown as ParticipationFields;
    const rc = (value.context && typeof value.context === 'object' ? value.context : {}) as Record<string, unknown>;
    const context: ParticipationContext = {};
    for (const k of ['occurrenceId', 'eventId', 'bodyId', 'officeId'] as const) if (str(rc[k])) context[k] = str(rc[k]);
    const tr = value.tracking && typeof value.tracking === 'object' ? value.tracking as ParticipationTracking : undefined;
    return {
      id: row.key, version: row.version, type: value.type as ParticipationDraft['type'], title: row.title || '',
      body: str(value.body), state: 'draft', updatedAt: row.updatedAt, fields, context,
      reportId: str(value.reportId) || undefined, reportStatus: str(value.reportStatus) || undefined,
      questionId: str(value.questionId) || undefined, tracking: tr,
    };
  } catch {
    return null;
  }
}
function envelope(d: ParticipationDraft) {
  return JSON.stringify({
    type: d.type, state: 'draft', body: d.body, fields: { ...EMPTY_FIELDS, ...(d.fields ?? {}) }, context: d.context ?? {},
    ...(d.reportId ? { reportId: d.reportId } : {}), ...(d.questionId ? { questionId: d.questionId } : {}), ...(d.tracking ? { tracking: d.tracking } : {}),
  });
}

export function ParticipationToolsPage() {
  const { data: me } = useMe();
  const workspace = useWorkspace(!!me?.authenticated);
  const { run } = useAct();
  const search = useSearch();
  const sp = new URLSearchParams(search);
  const [urlState, setUrlState] = useUrlState(['draft']);
  const initialContext: ParticipationContext = {};
  if (sp.get('occurrenceId')) initialContext.occurrenceId = sp.get('occurrenceId')!;
  if (sp.get('eventId')) initialContext.eventId = sp.get('eventId')!;
  const ctxQuery = useQuery({
    queryKey: ['civic-preparation-context', initialContext.occurrenceId ?? '', initialContext.eventId ?? ''],
    enabled: !!me?.authenticated,
    staleTime: 60_000,
    queryFn: async () => {
      const r = await run('civic-preparation-context', undefined, { ...initialContext });
      if (!r.ok) throw new Error(r.message || 'Meetings could not be loaded.');
      return (r.data ?? {}) as { meetings?: PreparationMeeting[]; context?: PreparationMeeting };
    },
  });
  if (!me?.authenticated) return <Page narrow><SignInPrompt /></Page>;

  const rows = (workspace.data?.drafts ?? []) as unknown as StoredDraft[];
  const drafts = rows.filter((row) => row.kind === 'civic')
    .map(parseDraft)
    .filter((draft): draft is ParticipationDraft => !!draft);
  const validated = ctxQuery.data?.context;
  const startContext: ParticipationContext | undefined = validated ? { occurrenceId: validated.occurrenceId, eventId: validated.eventId, bodyId: validated.bodyId, officeId: validated.officeId } : undefined;

  async function save(draft: ParticipationDraft): Promise<ParticipationDraft> {
    const id = draft.id || `civic-${crypto.randomUUID()}`;
    const result = await run('save-draft', id, {
      kind: 'civic', title: draft.title, body: envelope(draft),
      ...(draft.version ? { version: draft.version } : {}),
    }, 'civic');
    if (!result.ok) throw new Error(result.message || 'The private draft was not saved.');
    const d = (result.data ?? {}) as { version?: number; updatedAt?: string };
    return { ...draft, id, version: typeof d.version === 'number' ? d.version : (draft.version ?? 0) + 1, updatedAt: d.updatedAt ?? new Date().toISOString() };
  }

  async function remove(draft: ParticipationDraft) {
    if (!draft.id || !draft.version) throw new Error('The draft version is missing. Reload before deleting.');
    const result = await run('delete-draft', draft.id, { version: draft.version }, 'civic');
    if (!result.ok) throw new Error(result.message || 'The private draft was not deleted.');
  }
  async function createReport(d: ParticipationDraft) {
    const r = await run('civic-preparation-report', d.id, { version: d.version, title: d.title || 'Meeting notes', body: draftAsText(d) });
    if (!r.ok) throw new Error(r.message || 'The article draft was not created.');
    const data = (r.data ?? {}) as { id?: string; version?: number; status?: string };
    return { id: String(data.id ?? ''), version: typeof data.version === 'number' ? data.version : undefined, status: data.status };
  }
  async function createQuestion(d: ParticipationDraft, consent: boolean, attribution: 'anonymous' | 'pseudonym') {
    const r = await run('civic-preparation-question', d.id, { version: d.version, title: d.title || 'Question from meeting notes', body: d.fields?.request || d.body, publicationConsent: consent, residentAttribution: attribution });
    if (!r.ok) throw new Error(r.message || 'The question was not created.');
    const data = (r.data ?? {}) as { id?: string; version?: number };
    return { id: String(data.id ?? ''), version: typeof data.version === 'number' ? data.version : undefined };
  }
  async function track(d: ParticipationDraft, t: ParticipationTracking) {
    const r = await run('civic-preparation-track', d.id, { version: d.version, ...t });
    if (!r.ok) throw new Error(r.message || 'Tracking was not recorded.');
    const data = (r.data ?? {}) as { version?: number; envelope?: { tracking?: ParticipationTracking } };
    return { ...d, version: data.version ?? d.version, tracking: data.envelope?.tracking ?? t };
  }

  return (
    <Page>
      <PageHead kicker="Civic life" title="Prepare privately" lede="Work through a comment, public-records worksheet, petition outline, or meeting follow-up. Nothing is sent from this page." />
      <nav aria-label="Return" className="mb-5 flex flex-wrap gap-2">
        {validated?.occurrenceId && <Link className="btn btn-outline btn-sm" href={`/civic-desk?occurrence=${encodeURIComponent(validated.occurrenceId)}`}>Back to {validated.title}</Link>}
        {validated?.eventId && <Link className="btn btn-outline btn-sm" href={`/events/${encodeURIComponent(validated.eventId)}`}>Back to {validated.title}</Link>}
        <Link className="btn btn-outline btn-sm" href="/events">Back to the civic calendar</Link>
        <Link className="btn btn-outline btn-sm" href="/account">Your account</Link>
      </nav>
      {ctxQuery.error && (initialContext.occurrenceId || initialContext.eventId) && <div className="mb-5"><Notice tone="warn">That meeting could not be confirmed: {errMsg(ctxQuery.error)}</Notice></div>}
      <CivicActivityForm />
      <PrivateParticipationToolsView
        drafts={drafts}
        isLoading={workspace.isLoading}
        error={workspace.error ? errMsg(workspace.error) : null}
        onRetry={() => { void workspace.refetch(); }}
        onSave={save}
        onDelete={remove}
        meetings={ctxQuery.data?.meetings ?? []}
        initialContext={startContext}
        onCreateReport={createReport}
        onCreateQuestion={createQuestion}
        onTrack={track}
        selectedId={urlState.draft}
        onSelect={(id, push) => setUrlState({ draft: id }, push)}
      />
    </Page>
  );
}
