import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Eye, PenLine, Plus, RotateCw, Lock } from 'lucide-react';
import { useCreateRecord, useUpdateRecord, useListRecords, getListRecordsQueryKey, getRecord, type ContentRecord } from '@workspace/api-client-react';
import { Skeleton, ErrorState, Empty, Notice, Body, Pager } from '@/components/shell';
import { ImageField } from '@/components/parts';
import { useMe, useSite, useRestricted, useModules, useReadonly, qp, errMsg, errStatus, str, arr, ago } from '@/lib/fs';
import { AttachmentsField, AttachmentList, parseAttachments } from '@/components/creator';
import { DeleteOwn } from '@/components/remove-contribution';
import { useToast } from '@/hooks/use-toast';

/* Member contribution desk. Members may only create and edit their OWN articles in
   draft or submitted state. No publish or schedule controls exist here; the server
   enforces the same rule regardless of what this UI sends. */

type Form = { attachments: string; issueId: string; title: string; excerpt: string; body: string; category: string; byline: string; tags: string; sourceLinks: string; image: string; imageAlt: string };
const EDITABLE = ['draft', 'submitted'];
const STATUS_LABEL: Record<string, string> = { draft: 'Draft, private to you', submitted: 'Submitted, with editors', review: 'In editorial review', scheduled: 'Scheduled by editors', published: 'Published', unpublished: 'Unpublished' };
const recoveryKey = (id: string, uid: string) => `fs:contrib:${uid}:${id}`;
const RECOVERY_FIELDS: (keyof Form)[] = ['attachments', 'issueId', 'title', 'excerpt', 'body', 'category', 'byline', 'tags', 'sourceLinks', 'image', 'imageAlt'];

/** Parses a stored recovery entry. Accepts v1 envelopes and legacy bare forms; rejects anything malformed. */
function parseRecovery(raw: string | null): { form: Form; savedAt: string } | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as unknown;
    if (!j || typeof j !== 'object') return null;
    const env = j as { v?: number; savedAt?: unknown; form?: unknown };
    const body = (env.v === 1 && env.form && typeof env.form === 'object' ? env.form : j) as Record<string, unknown>;
    const form = {} as Form;
    for (const k of RECOVERY_FIELDS) { const v = body[k]; if (v !== undefined && typeof v !== 'string') return null; form[k] = typeof v === 'string' ? v : ''; }
    const savedAt = env.v === 1 && typeof env.savedAt === 'string' && !isNaN(Date.parse(env.savedAt)) ? env.savedAt : '';
    return { form, savedAt };
  } catch { return null; }
}
function writeRecovery(key: string, form: Form) {
  try { localStorage.setItem(key, JSON.stringify({ v: 1, savedAt: new Date().toISOString(), form })); } catch { /* storage unavailable */ }
}

export type LocalRecovery = { id: string; title: string; savedAt: string };
/** Lists unsaved contribution text kept in this browser for ONE member only (keys are scoped by member id). */
export function listLocalRecoveries(uid: string | undefined): LocalRecovery[] {
  if (!uid) return [];
  const prefix = `fs:contrib:${uid}:`;
  const out: LocalRecovery[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const id = k.slice(prefix.length);
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) continue;
      const r = parseRecovery(localStorage.getItem(k));
      if (!r || !(r.form.title.trim() || r.form.body.trim())) continue;
      out.push({ id, title: r.form.title.trim().slice(0, 160), savedAt: r.savedAt });
    }
  } catch { return []; }
  return out.sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
}
export const recoveryHref = (id: string) => id === 'new' ? '/account/contributions?new=1' : `/account/contributions?resume=${encodeURIComponent(id)}`;

function toForm(r: ContentRecord | null): Form {
  return { attachments: JSON.stringify(parseAttachments(r?.data?.attachments)), issueId: str(r?.data, 'issueId'), title: r?.title ?? '', excerpt: str(r?.data, 'excerpt'), body: r?.body ?? '', category: r?.category ?? '', byline: str(r?.data, 'byline'), tags: arr(r?.data, 'tags').join(', '), sourceLinks: arr(r?.data, 'sourceLinks').join('\n'), image: str(r?.data, 'image'), imageAlt: str(r?.data, 'imageAlt') };
}
const same = (a: Form, b: Form) => (Object.keys(a) as (keyof Form)[]).every((k) => a[k] === b[k]);
export const safeUrl = (u: string) => /^https?:\/\/[^\s]+$/i.test(u) || (u.startsWith('/') && !u.startsWith('//')) ? u : '';
const lines = (s: string, sep: RegExp) => s.split(sep).map((x) => x.trim()).filter(Boolean);

/** view=mine is author-scoped on the server; the authorId filter is defence in depth only. */
export function ContributionsDesk() {
  const { data: me } = useMe();
  const { restricted } = useRestricted();
  const [page, setPage] = useState(1);
  const params = { kind: 'article', view: 'mine', page };
  const q = useListRecords(params, { query: { queryKey: getListRecordsQueryKey(params), enabled: !!me?.id } });
  const [edit, setEdit] = useState<ContentRecord | 'new' | null>(() => (qp('new') === '1' && !restricted ? 'new' : null));
  const [reading,setReading]=useState<ContentRecord|null>(null);
  const mine = (q.data?.items ?? []).filter((a) => !me?.id || a.authorId === me.id);
  const ro = useReadonly();
  // In the read-only preview the opened record is kept in the URL so it survives refresh and deep links.
  const open = (r: ContentRecord | 'new') => { setEdit(r); if (ro && r !== 'new') window.history.replaceState(window.history.state, '', `${window.location.pathname}?resume=${encodeURIComponent(r.id)}`); window.scrollTo({ top: 0 }); };

  const resumeId = qp('resume');
  const resumeTried = useRef(false);
  const [resumeErr, setResumeErr] = useState('');
  useEffect(() => {
    if (!resumeId || resumeTried.current || restricted || !me?.id) return;
    resumeTried.current = true;
    getRecord('article', resumeId).then((r) => {
      if (r.authorId !== me.id) { setResumeErr('That story is not yours, so it cannot be opened here.'); return; }
      if (!EDITABLE.includes(r.status)) { setReading(r); return; }
      setEdit(r);
    }).catch((e) => setResumeErr(`The saved story could not be loaded: ${errMsg(e)}`));
  }, [resumeId, restricted, me?.id]);
  if(reading)return <section className="space-y-5">
    <button className="btn btn-outline" onClick={()=>{setReading(null);window.history.replaceState(window.history.state,'',window.location.pathname);}}>Back to contributions</button>
    <Notice tone="info">Your saved article is read-only in its current editorial state. Your private drafts and editor feedback are not public profile activity.</Notice>
    <h1 className="font-display text-3xl">{reading.title}</h1><p className="chip">{STATUS_LABEL[reading.status]||reading.status}</p>
    {str(reading.data,'reviewFeedback')&&<Notice tone="info"><strong>Editor feedback, private to you: </strong>{str(reading.data,'reviewFeedback')}</Notice>}
    <Body text={reading.body}/><AttachmentList items={parseAttachments(reading.data.attachments)}/>
  </section>;
  if (edit) return <ContributionForm rec={edit === 'new' ? null : edit} onClose={() => { setEdit(null); if (qp('new') || qp('resume')) window.history.replaceState(window.history.state, '', window.location.pathname); q.refetch(); }} />;
  return (
    <div className="grid lg:grid-cols-[minmax(0,1fr)_300px] gap-10" data-testid="section-contributions">
      <section aria-labelledby="contrib-h">
        <div className="flex flex-wrap justify-between items-baseline gap-3 rule pt-3 mb-4">
          <h2 id="contrib-h" className="font-display text-2xl">Your stories</h2>
          {!restricted && <button className="btn btn-ink btn-sm" onClick={() => open('new')} disabled={ro} title={ro ? 'Disabled in the read-only preview' : undefined} data-testid="button-contrib-new"><Plus size={14} />New contribution</button>}
        </div>
        {resumeErr && <div className="mb-4" data-testid="text-contrib-resume-error"><Notice tone="warn">{resumeErr}</Notice></div>}
        {restricted && <div className="mb-4"><Notice tone="warn">Your account is restricted, so new contributions and edits are paused. Existing drafts stay private to you.</Notice></div>}
        {q.isLoading ? <Skeleton lines={4} /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} title="Your contributions could not be loaded" /> : mine.length === 0 ? (
          <Empty title="Nothing on your desk yet" body="Pitch a story or write an explainer. Drafts stay private to you until you submit them; editors review every submission before anything is published.">
            {!restricted && <button className="btn btn-ink mt-2" onClick={() => open('new')} disabled={ro} data-testid="button-contrib-empty-new"><PenLine size={15} />Start a draft</button>}
          </Empty>
        ) : (
          <ul className="divide-y divide-border border-b border-border" data-testid="list-contributions">
            {mine.map((a) => {
              const editable = EDITABLE.includes(a.status) && !restricted;
              return (
                <li key={a.id} className="py-4 flex flex-wrap justify-between gap-3 items-start" data-testid={`row-contrib-${a.id}`}>
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-xl leading-snug">{a.title || '(untitled)'}</p>
                    {str(a.data, 'excerpt') && <p className="font-serif text-muted-foreground line-clamp-2 mt-1">{str(a.data, 'excerpt')}</p>}
                    {str(a.data, 'reviewFeedback') && <p className="text-sm mt-2 border-l-2 border-accent pl-3" data-testid={`text-review-feedback-${a.id}`}><span className="kicker block">Editor feedback, private to you</span>{str(a.data, 'reviewFeedback')}</p>}
                    <p className="meta mt-1.5">Version {a.version} · updated {ago(a.updatedAt)}{a.category ? ` · ${a.category}` : ''}</p>
                  </div>
                  <div className="flex flex-wrap gap-2 items-center justify-end max-w-full">
                    <span className={`chip ${a.status === 'published' ? 'chip-accent' : a.status === 'draft' ? '' : 'chip-warn'}`} data-testid={`status-contrib-${a.id}`}>{STATUS_LABEL[a.status] ?? a.status}</span>
                    {a.status === 'published' && <Link href={`/news/${a.id}`} className="btn btn-ghost btn-sm" data-testid={`link-contrib-view-${a.id}`}>View</Link>}
                    {!restricted && <DeleteOwn rec={a} onDone={() => { void q.refetch(); }} />}
                    {editable ? <button className="btn btn-outline btn-sm" onClick={() => open(a)} data-testid={`button-contrib-edit-${a.id}`}>{ro ? 'Open read-only' : 'Edit'}</button>
                      : !EDITABLE.includes(a.status) && a.status !== 'published' && <button className="btn btn-outline btn-sm" onClick={()=>setReading(a)}><Eye size={12}/>Read submission</button>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {q.data && <Pager page={page} pages={q.data.pages} onPage={(p) => { setPage(p); window.scrollTo({ top: 0 }); }} />}
      </section>
      <aside className="space-y-4">
        <div className="panel p-5">
          <p className="kicker mb-3">How it works</p>
          <ol className="space-y-3 text-sm">
            <li><strong className="font-semibold">Draft.</strong> Private to you. Save as often as you like.</li>
            <li><strong className="font-semibold">Submit.</strong> Editors can now read it. You can still revise until they pick it up.</li>
            <li><strong className="font-semibold">Review.</strong> Only editors publish or schedule, and they may edit for clarity and accuracy.</li>
          </ol>
        </div>
        <p className="hint">Member contributions are labelled <span className="chip chip-accent">Member post</span> when published. Your display name appears as the author.</p>
      </aside>
    </div>
  );
}

function ContributionForm({ rec, onClose }: { rec: ContentRecord | null; onClose: () => void }) {
  const { data: site } = useSite();
  const { data: me } = useMe();
  const mods = useModules();
  const { toast } = useToast();
  const qc = useQueryClient();
  const create = useCreateRecord();
  const upd = useUpdateRecord();
  const uid = me?.id ?? 'anon';
  const [cur, setCur] = useState<ContentRecord | null>(rec);
  const saved = useRef<Form>(toForm(rec));
  const [f, setF] = useState<Form>(() => toForm(rec));
  const [recovered, setRecovered] = useState<Form | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad' | 'warn'; text: string } | null>(null);
  const [conflict, setConflict] = useState<ContentRecord | null>(null);
  const [preview, setPreview] = useState(false);
  const ro = useReadonly();
  const key = recoveryKey(cur?.id ?? 'new', uid);
  const dirty = !same(f, saved.current);

  // Offer local recovery once on open.
  useEffect(() => {
    try { const r = parseRecovery(localStorage.getItem(recoveryKey(rec?.id ?? 'new', uid)))?.form; if (r && !ro && !same(r, toForm(rec))) setRecovered(r); } catch { /* ignore */ }
  }, [rec, uid, ro]);
  // Keep a local copy of unsaved input.
  useEffect(() => {
    if (dirty && !ro) writeRecovery(key, f);
  }, [f, key, dirty, ro]);
  useEffect(() => {
    if (!dirty || ro) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty, ro]);

  const atts = (() => { try { return parseAttachments(JSON.parse(f.attachments || '[]')); } catch { return []; } })();
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const busy = create.isPending || upd.isPending;
  const submitted = cur?.status === 'submitted';

  async function save(status: 'draft' | 'submitted', versionOverride?: number) {
    setMsg(null);
    if (f.title.trim().length < 5) { setMsg({ tone: 'bad', text: 'Add a headline of at least 5 characters.' }); return; }
    if (status === 'submitted' && f.body.trim().length < 200) { setMsg({ tone: 'bad', text: `Submissions need at least 200 characters of body text (currently ${f.body.trim().length}).` }); return; }
    const sources = lines(f.sourceLinks, /\n/);
    const badSrc = sources.find((s) => !/^https?:\/\/\S+$/i.test(s));
    if (badSrc) { setMsg({ tone: 'bad', text: `Source links must be full http(s) URLs. Check: ${badSrc}` }); return; }
    if (f.image && !safeUrl(f.image)) { setMsg({ tone: 'bad', text: 'The lead image must be an uploaded file or an http(s) URL.' }); return; }
    if (f.image && !f.imageAlt.trim()) { setMsg({ tone: 'bad', text: 'Describe the lead image in the alt text field so screen reader users get it too.' }); return; }
    const data = { ...(cur?.data ?? {}), attachments: atts, issueId: f.issueId || undefined, excerpt: f.excerpt, byline: f.byline, tags: lines(f.tags, /,/), sourceLinks: sources, image: f.image, imageAlt: f.imageAlt, contentType: 'member' };
    const version = versionOverride ?? cur?.version;
    const payload = { title: f.title.trim(), body: f.body, status, category: f.category || undefined, data, ...(cur ? { version } : {}) };
    try {
      const r = cur ? await upd.mutateAsync({ kind: 'article', id: cur.id, data: payload }) : await create.mutateAsync({ kind: 'article', data: payload });
      try { localStorage.removeItem(key); localStorage.removeItem(recoveryKey('new', uid)); } catch { /* ignore */ }
      setCur(r); saved.current = toForm(r); setF(toForm(r)); setConflict(null);
      qc.invalidateQueries({ queryKey: ['/api/records'] });
      if (status === 'submitted') { toast({ title: 'Submitted to editors', description: 'You can keep revising until an editor picks it up.' }); setMsg({ tone: 'ok', text: `Submitted (version ${r.version}). Editors can now read it.` }); }
      else setMsg({ tone: 'ok', text: `Draft saved (version ${r.version}). Private to you.` });
    } catch (x) {
      if (errStatus(x) === 409 && cur) {
        try { setConflict(await getRecord('article', cur.id)); } catch { setConflict(null); }
        setMsg({ tone: 'warn', text: 'This story changed somewhere else since you opened it. Your text is kept here and in this browser. Choose below how to continue.' });
      } else setMsg({ tone: 'bad', text: `Not saved. Your text is kept in this browser. ${errMsg(x)}` });
    }
  }

  const close = () => { if (dirty && !window.confirm('Leave with unsaved changes? A copy stays in this browser and is offered next time.')) return; onClose(); };

  return (
    <div className="rise" data-testid="form-contribution">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <button className="btn btn-ghost btn-sm -ml-2" onClick={close} data-testid="button-contrib-back"><ArrowLeft size={14} />All contributions</button>
        <div className="flex items-center gap-2">
          <span className={`chip ${submitted ? 'chip-warn' : ''}`} data-testid="status-contrib-current">{cur ? STATUS_LABEL[cur.status] ?? cur.status : 'New, not saved'}</span>
          {cur && <span className="meta">v{cur.version}</span>}
          {dirty && <span className="meta" data-testid="text-contrib-unsaved">unsaved changes</span>}
        </div>
      </div>

      {cur && str(cur.data, 'civicDraftKey') && (() => {
        const ctx = (cur.data && typeof cur.data.civicContext === 'object' && cur.data.civicContext ? cur.data.civicContext : {}) as Record<string, unknown>;
        const label = (k: string) => (typeof ctx[k] === 'string' ? ctx[k] as string : '');
        const refs = [label('title'), label('occurrenceId') && `occurrence ${label('occurrenceId')}`, label('eventId') && `event ${label('eventId')}`].filter(Boolean);
        return <div className="mb-6 panel p-4 flex flex-wrap items-center gap-3" data-testid="block-contrib-civic-context">
          <div className="min-w-0 mr-auto"><p className="kicker">Started from your private meeting notes</p>{refs.length > 0 && <p className="hint break-words">{refs.join(' · ')}</p>}</div>
          <Link href={`/participate?draft=${encodeURIComponent(str(cur.data, 'civicDraftKey'))}`} className="btn btn-outline btn-sm" data-testid="link-contrib-civic-draft"><ArrowLeft size={14} aria-hidden="true" />Back to the notes worksheet</Link>
        </div>;
      })()}
      {cur && str(cur.data, 'reviewFeedback') && <div className="mb-6" data-testid="text-contrib-review-feedback"><Notice tone="info"><strong>Editor feedback (private to you):</strong> {str(cur.data, 'reviewFeedback')}</Notice></div>}
      {recovered && (
        <div className="mb-6"><Notice tone="warn"><div className="flex flex-wrap gap-3 items-center"><span>Unsaved text from an earlier session was found in this browser.</span>
          <button className="btn btn-outline btn-sm" onClick={() => { setF(recovered); setRecovered(null); }} data-testid="button-contrib-restore">Restore it</button>
          <button className="btn btn-ghost btn-sm" onClick={() => { try { localStorage.removeItem(key); } catch { /* ignore */ } setRecovered(null); }} data-testid="button-contrib-discard-recovery">Discard</button></div></Notice></div>
      )}

      <div className="flex gap-1 border-b border-border mb-6" role="group" aria-label="Editor mode">
        <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)} className={`px-4 py-2 text-sm -mb-px border-b-2 ${!preview ? 'border-primary text-primary font-semibold' : 'border-transparent text-muted-foreground'}`} data-testid="tab-contrib-write"><PenLine size={14} className="inline mr-1.5" />Write</button>
        <button type="button" aria-pressed={preview} onClick={() => setPreview(true)} className={`px-4 py-2 text-sm -mb-px border-b-2 ${preview ? 'border-primary text-primary font-semibold' : 'border-transparent text-muted-foreground'}`} data-testid="tab-contrib-preview"><Eye size={14} className="inline mr-1.5" />Preview</button>
      </div>

      {preview ? (
        <article className="max-w-[720px]" data-testid="preview-contribution">
          <p className="kicker mb-3">{f.category || 'Member post'}</p>
          <h1 className="font-display text-4xl md:text-5xl font-semibold leading-[1.05]">{f.title || 'Untitled'}</h1>
          {f.excerpt && <p className="font-serif text-xl text-muted-foreground mt-4">{f.excerpt}</p>}
          <p className="meta mt-4">By {f.byline || me?.name || 'you'} · preview, not published</p>
          {safeUrl(f.image) && <figure className="mt-6"><img src={safeUrl(f.image)} alt={f.imageAlt} className="w-full rounded-md" /></figure>}
          <div className="rule my-6" />
          {f.body.trim() ? <Body text={f.body} dropcap /> : <p className="font-serif italic text-muted-foreground">No body text yet.</p>}
          <AttachmentList items={atts} />
          {lines(f.sourceLinks, /\n/).length > 0 && <div className="mt-8"><p className="kicker mb-2">Sources</p><ul className="text-sm space-y-1">{lines(f.sourceLinks, /\n/).map((s) => <li key={s} className="break-all">{s}</li>)}</ul></div>}
        </article>
      ) : (
        <div className="grid lg:grid-cols-[minmax(0,1fr)_320px] gap-8" data-readonly={ro || undefined}>
          <fieldset disabled={ro} className="contents"><div className="space-y-5">
            <div className="field"><label className="label" htmlFor="c-title">Headline</label><input id="c-title" className="input font-display text-xl" value={f.title} maxLength={240} onChange={(e) => set({ title: e.target.value })} data-testid="input-contrib-title" /></div>
            <div className="field"><label className="label" htmlFor="c-excerpt">Standfirst</label><textarea id="c-excerpt" className="input !min-h-[4.5rem] font-serif" value={f.excerpt} onChange={(e) => set({ excerpt: e.target.value })} data-testid="input-contrib-excerpt" /><p className="hint">One or two sentences that tell readers why this matters.</p></div>
            <div className="field"><label className="label" htmlFor="c-body">Body</label><textarea id="c-body" className="input font-serif text-[1.05rem] !min-h-[22rem]" value={f.body} onChange={(e) => set({ body: e.target.value })} data-testid="input-contrib-body" /><p className="hint">Blank line between paragraphs. Start a line with ## for a subhead, &gt; for a quote, - for a list. {f.body.trim().length} characters.</p></div>
          </div></fieldset>
          <div className="space-y-5"><fieldset disabled={ro} className="contents">
            <div className="field"><label className="label" htmlFor="ct-cat">Section</label><select id="ct-cat" className="input" value={f.category} onChange={(e) => set({ category: e.target.value })} data-testid="select-contrib-category"><option value="">None</option>{(site?.categories ?? []).map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
            {mods.issues && <IssuePicker value={f.issueId} onChange={(v) => set({ issueId: v })} />}
            <div className="field"><label className="label" htmlFor="ct-byline">Byline</label><input id="ct-byline" className="input" value={f.byline} placeholder={me?.name ?? ''} onChange={(e) => set({ byline: e.target.value })} data-testid="input-contrib-byline" /></div>
            <div className="field"><label className="label" htmlFor="ct-tags">Tags</label><input id="ct-tags" className="input" value={f.tags} onChange={(e) => set({ tags: e.target.value })} data-testid="input-contrib-tags" /><p className="hint">Comma separated.</p></div>
            <div className="field"><label className="label" htmlFor="ct-src">Source links</label><textarea id="ct-src" className="input !min-h-[5rem] font-mono text-xs" value={f.sourceLinks} onChange={(e) => set({ sourceLinks: e.target.value })} data-testid="input-contrib-sources" /><p className="hint">One full URL per line.</p></div>
            <ImageField id="ct-image" label="Lead image (optional)" value={f.image} alt={f.imageAlt} onChange={(url) => set({ image: url })} onAlt={(a) => set({ imageAlt: a })} />
            </fieldset>
            <AttachmentsField value={atts} onChange={(v) => set({ attachments: JSON.stringify(v) })} />
          </div>
        </div>
      )}

      <div className="mt-8 space-y-4">
        {msg && <div data-testid="text-contrib-message"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
        {conflict && (
          <div className="panel p-4 border-[hsl(38_80%_50%/.5)]" data-testid="panel-contrib-conflict">
            <p className="text-sm">The saved copy is now version {conflict.version} ({STATUS_LABEL[conflict.status] ?? conflict.status}), updated {ago(conflict.updatedAt)}. Headline there: <span className="font-display">{conflict.title}</span></p>
            <div className="flex flex-wrap gap-2 mt-3">
              {EDITABLE.includes(conflict.status) ? <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => { setCur(conflict); save(conflict.status === 'submitted' ? 'submitted' : 'draft', conflict.version); }} data-testid="button-contrib-keep-mine">Keep my text and save over it</button>
                : <span className="hint">Editors have moved it on, so it can no longer be edited here.</span>}
              <button className="btn btn-ghost btn-sm" onClick={() => { setCur(conflict); saved.current = toForm(conflict); setF(toForm(conflict)); setConflict(null); setMsg({ tone: 'ok', text: 'Loaded the latest saved version. Your earlier text was discarded.' }); try { localStorage.removeItem(key); } catch { /* ignore */ } }} data-testid="button-contrib-load-latest"><RotateCw size={13} />Load latest instead</button>
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-2 items-center">
          <button className="btn btn-outline" disabled={busy || submitted || ro} onClick={() => save('draft')} data-testid="button-contrib-save-draft" title={submitted ? 'Already submitted. Saving keeps it with editors.' : undefined}>{busy ? 'Saving...' : 'Save draft'}</button>
          {submitted ? <button className="btn btn-ink" disabled={busy || !dirty || ro} onClick={() => save('submitted')} data-testid="button-contrib-update-submission">Save revision for editors</button>
            : <button className="btn btn-ink" disabled={busy || ro} onClick={() => save('submitted')} id="button-contrib-submit" data-testid="button-submit-contribution">Submit for review</button>}
          <button className="btn btn-ghost" onClick={close} data-testid="button-contrib-close">Close</button>
        </div>
        {ro && <p className="hint" data-testid="text-contrib-readonly"><Lock size={11} className="inline mr-1" />Read-only preview: fields, saving and submission are disabled. Preview, attachments and reviewer feedback remain visible.</p>}
        <p className="hint max-w-xl"><Lock size={11} className="inline mr-1" />Drafts are private to you. Submitting shares it with editors only. Only editors can publish or schedule; nothing goes public from this page.</p>
      </div>
    </div>
  );
}

function IssuePicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const p = { kind: 'issue' };
  const q = useListRecords(p, { query: { queryKey: getListRecordsQueryKey(p), staleTime: 60_000 } });
  const items = (q.data?.items ?? []).filter((i) => i.status === 'published' || i.id === value);
  return (
    <div className="field"><label className="label" htmlFor="ct-issue">Related issue (optional)</label>
      <select id="ct-issue" className="input" value={value} onChange={(e) => onChange(e.target.value)} disabled={q.isLoading} data-testid="select-contrib-issue">
        <option value="">None</option>
        {value && !items.some((i) => i.id === value) && <option value={value}>Current issue ({value.slice(0, 8)})</option>}
        {items.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}
      </select>
      {q.error ? <p className="hint">Issues could not be loaded; the current link is kept.</p> : null}
    </div>
  );
}
