import { useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { Download, FileText, Image as ImageIcon, Lock, Paperclip, RotateCw, Trash2, Upload, X } from 'lucide-react';
import {
  useGetCreatorWorkspace, getGetCreatorWorkspaceQueryKey,
  useGetContentFiles, getGetContentFilesQueryKey,
  useGetProfileHistory, getGetProfileHistoryQueryKey,
  type ContentRecord, type FlexibleData,
} from '@workspace/api-client-react';
import { Skeleton, ErrorState, Empty, Notice, Pager } from '@/components/shell';
import { ConfirmDialog } from '@/components/parts';
import { useAct, useReadonly, errMsg, fmtDate, ago, recordHref, str, setQueryParam } from '@/lib/fs';
import { useToast } from '@/hooks/use-toast';
import {IS_PREVIEW_FRAME} from '@/lib/preview-frame';

/* Shared creator surfaces. Every view accepts `data` + `readOnly` so the development
   preview renders the same components from its snapshot with no API or mutation calls. */

export type Attachment = { url: string; name: string; description: string };
export const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];
export const MAX_BYTES = 5 * 1024 * 1024;
// The extra URL is only a fixed, grant-protected fictional PDF in the isolated
// readonly frame. Operational attachment writes still require owned general media.
const isMedia = (u: string) => /^\/api\/media\/[A-Za-z0-9_-]+$/.test(u) ||
  IS_PREVIEW_FRAME && u === '/api/preview/demo-file.pdf';

export function parseAttachments(v: unknown): Attachment[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((a) => {
    if (!a || typeof a !== 'object') return [];
    const o = a as Record<string, unknown>;
    if (typeof o.url !== 'string' || !isMedia(o.url)) return [];
    return [{ url: o.url, name: typeof o.name === 'string' ? o.name : 'File', description: typeof o.description === 'string' ? o.description : '' }];
  });
}

export type FileUse = { id: string; kind: string; title: string; parent?: string; status: string; current: boolean };
export type ContentFile = { id: string; filename: string; description: string; contentType: string; size: number; status: string; createdAt: string; url: string; owned: boolean; canDelete: boolean; deletionReason?: string | null; usageRestricted?: boolean; uses: FileUse[] };
export type FilePage = { items: ContentFile[]; total: number; page: number; pages: number; supportedTypes?: string[]; maxBytes?: number; privacy?: string };
type Rec = ContentRecord & { parentTitle?: string; excerpt?: string; metrics?: { replies: number; reactions: number; activeVotes: number } | null };
export type CreatorPage = { items: Rec[]; total: number; page: number; pages: number; observedAt?: string; coverage?: string; measurementWindow?: string; views?: null; uniqueReaders?: null; shareActivations?: null; downloads?: null; trackedSince?: null };
export type HistoryPage = { items: Rec[]; total: number; posts?: number; comments?: number; page: number; pages: number; historyVisible?: boolean };

export const fmtSize = (n: number) => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
const KIND: Record<string, string> = { article: 'Story', topic: 'Discussion', comment: 'Comment' };
const ST: Record<string, string> = { draft: 'Draft, private', submitted: 'With editors', review: 'In review', scheduled: 'Scheduled', published: 'Published', unpublished: 'Unpublished', hidden: 'Hidden', locked: 'Locked' };
const stChip = (s: string) => `chip ${s === 'published' ? 'chip-accent' : ['hidden', 'unpublished'].includes(s) ? 'chip-bad' : s === 'draft' ? '' : 'chip-warn'}`;

export function ReadOnlyNote({ children }: { children?: ReactNode }) {
  return <Notice tone="info"><span className="inline-flex gap-2 items-start"><Lock size={14} className="mt-0.5 shrink-0" />{children ?? 'Read-only preview. Editing, uploads, autosave, review and publication are switched off here and no changes are sent.'}</span></Notice>;
}

/* ---------------- upload ---------------- */
export function validateFile(f: File): string {
  if (!ACCEPTED_TYPES.includes(f.type)) return `${f.name}: only PNG, JPEG, WebP or PDF files can be added.`;
  if (f.size > MAX_BYTES) return `${f.name} is ${fmtSize(f.size)}. Files must be 5 MB or smaller.`;
  if (f.size === 0) return `${f.name} is empty.`;
  return '';
}

/** Uploads through the existing action flow. The signed URL lives only in this closure and is never logged or stored. */
export function useContentUpload() {
  const { run } = useAct();
  const qc = useQueryClient();
  return async (file: File, description: string, onProgress: (pct: number) => void): Promise<string> => {
    const r = await run('upload-url', undefined, { name: file.name, size: file.size, contentType: file.type, alt: description });
    const signed = str(r.data, 'uploadURL');
    const objectPath = str(r.data, 'objectPath');
    if (!r.ok || !signed) throw new Error(r.message || 'File storage is not available on this installation.');
    try{
    await new Promise<void>((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('PUT', signed);
      x.setRequestHeader('Content-Type', file.type);
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
      x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new Error(`Upload failed (${x.status}).`)));
      x.onerror = () => reject(new Error('The connection dropped during upload.'));
      x.send(file);
    });
    const c = await run('confirm-upload', undefined, { objectPath });
    if (!c.url) throw new Error(c.message || 'The upload could not be confirmed.');
    await qc.invalidateQueries({ queryKey: ['/api/creator/files'] });
    return c.url;
    }catch(error){
      // A retry gets a fresh authorization. Revoke the failed attempt first,
      // including late writes to its short-lived upload URL.
      const cleanup=await run('content-file-delete',objectPath);
      await qc.invalidateQueries({queryKey:['/api/creator/files']});
      throw new Error(`${errMsg(error)}${cleanup.ok?'':' The incomplete attempt may remain in My files; remove it there before trying again.'}`);
    }
  };
}

type Job = { key: string; file: File; description: string; pct: number; state: 'ready' | 'uploading' | 'done' | 'failed'; error?: string };

function Uploader({ onUploaded, disabled }: { onUploaded?: (a: Attachment) => void; disabled?: boolean }) {
  const upload = useContentUpload();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [errs, setErrs] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const patch = (k: string, p: Partial<Job>) => setJobs((js) => js.map((j) => (j.key === k ? { ...j, ...p } : j)));
  function choose(list: FileList | null) {
    if (!list) return;
    const bad: string[] = []; const add: Job[] = [];
    Array.from(list).forEach((f, i) => { const e = validateFile(f); if (e) bad.push(e); else add.push({ key: `${Date.now()}-${i}-${f.name}`, file: f, description: '', pct: 0, state: 'ready' }); });
    setErrs(bad); setJobs((j) => [...j, ...add]);
  }
  async function start(j: Job) {
    if (j.description.trim().length < 3) { patch(j.key, { error: 'Add a short description first so readers and screen readers know what this is.' }); return; }
    patch(j.key, { state: 'uploading', pct: 0, error: undefined });
    try {
      const url = await upload(j.file, j.description.trim(), (pct) => patch(j.key, { pct }));
      patch(j.key, { state: 'done', pct: 100 });
      onUploaded?.({ url, name: j.file.name, description: j.description.trim() });
    } catch (e) { patch(j.key, { state: 'failed', error: errMsg(e) }); }
  }
  return (
    <div className="panel p-4 space-y-3" data-testid="panel-uploader">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-outline btn-sm" disabled={disabled} title={disabled ? 'Uploads are disabled in the read-only preview' : undefined} onClick={() => input.current?.click()} data-testid="button-choose-files"><Upload size={14} />Choose files</button>
        <input ref={input} type="file" multiple accept={ACCEPTED_TYPES.join(',')} className="sr-only" disabled={disabled} aria-label="Choose files to upload" onChange={(e) => { choose(e.target.files); e.target.value = ''; }} data-testid="input-file-chooser" />
        <span className="hint">PNG, JPEG, WebP or PDF, up to 5 MiB (5,242,880 bytes) each. Files are private to you until used in published work.</span>
        <p className="hint">Images are validated and re-encoded. PDFs are checked for recognized unsafe constructs and downloaded, not embedded. This is not a malware-scanning service. Never upload eligibility evidence or confidential town-hall sources here.</p>
      </div>
      {errs.map((e) => <p key={e} className="err" role="alert">{e}</p>)}
      {jobs.length > 0 && <ul className="space-y-3">{jobs.map((j) => (
        <li key={j.key} className="border border-border rounded-md p-3" data-testid={`row-upload-${j.key}`}>
          <div className="flex flex-wrap justify-between gap-2 items-baseline"><span className="font-medium break-all">{j.file.name}</span><span className="meta">{fmtSize(j.file.size)} · {j.state === 'done' ? 'Uploaded' : j.state === 'failed' ? 'Failed' : j.state === 'uploading' ? `${j.pct}%` : 'Ready'}</span></div>
          {j.state !== 'done' && <div className="field mt-2"><label className="label" htmlFor={`d-${j.key}`}>Description</label><input id={`d-${j.key}`} className="input" maxLength={300} value={j.description} disabled={j.state === 'uploading'} onChange={(e) => patch(j.key, { description: e.target.value })} data-testid="input-upload-description" /></div>}
          {(j.state === 'uploading' || j.state === 'done') && <div className="mt-2 h-1.5 rounded-full bg-muted overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={j.pct} aria-label={`Upload progress for ${j.file.name}`}><div className="h-full bg-primary origin-left transition-transform" style={{ transform: `scaleX(${j.pct / 100})` }} /></div>}
          {j.error && <p className="err mt-2" role="alert">{j.error}</p>}
          <div className="flex gap-2 mt-2">
            {j.state === 'ready' && <button type="button" className="btn btn-ink btn-sm" onClick={() => start(j)} data-testid="button-start-upload">Upload</button>}
            {j.state === 'failed' && <button type="button" className="btn btn-outline btn-sm" onClick={() => start(j)} data-testid="button-retry-upload"><RotateCw size={13} />Retry</button>}
            {j.state !== 'uploading' && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setJobs((x) => x.filter((y) => y.key !== j.key))}>{j.state === 'done' ? 'Dismiss' : 'Remove'}</button>}
          </div>
        </li>))}</ul>}
    </div>
  );
}

/* ---------------- file library ---------------- */
function FileRow({ f, readOnly: snapshotOnly, onPick, imagesOnly, admin }: { f: ContentFile; readOnly?: boolean; onPick?: (a: Attachment) => void; imagesOnly?: boolean; admin?: boolean }) {
  const ro = useReadonly();
  const readOnly = !!snapshotOnly || ro;
  // In the read-only preview only the designated fictional document may be opened; general media URLs are never offered.
  const designated = /\/api\/preview\/demo-file\.pdf(\?|$)/.test(f.url || '');
  const linkOff = !!snapshotOnly || (ro && !designated);
  const { run, pending } = useAct();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [desc, setDesc] = useState(f.description);
  const [del, setDel] = useState(false);
  const isImg = f.contentType.startsWith('image/');
  const pickable = !!onPick && !f.usageRestricted && (!imagesOnly || isImg);
  async function saveDesc() {
    try { const r = await run('content-file-update', f.id, { description: desc.trim() }); if (!r.ok) throw new Error(r.message); await qc.invalidateQueries({ queryKey: ['/api/creator/files'] }); toast({ title: 'Description saved' }); }
    catch (e) { toast({ title: 'Not saved', description: errMsg(e), variant: 'destructive' }); }
  }
  return (
    <li className="py-4 grid sm:grid-cols-[4.5rem_minmax(0,1fr)] gap-4" data-testid={`row-file-${f.id}`}>
      <div className="h-16 w-[4.5rem] rounded border border-border bg-muted/40 grid place-items-center overflow-hidden">
        {isImg && f.url && !linkOff ? <img src={f.url} alt="" className="h-full w-full object-cover" loading="lazy" /> : isImg ? <ImageIcon size={20} className="text-primary" aria-hidden="true" /> : <FileText size={20} className="text-primary" aria-hidden="true" />}
      </div>
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap gap-2 items-baseline justify-between">
          <p className="font-display text-lg break-all">{f.filename}</p>
          <p className="meta">{f.contentType.replace('image/', '').replace('application/', '').toUpperCase()} · {fmtSize(f.size)} · {fmtDate(f.createdAt)}</p>
          {f.status!=='ready'&&<span className="chip chip-warn">{f.status==='pending'?'Incomplete upload — not available':`File ${f.status}`}</span>}
        </div>
        {snapshotOnly ? <p className="font-serif text-muted-foreground">{f.description || 'No description'}</p> : (
          <div className="flex gap-2 items-end">
            <div className="field flex-1"><label className="label sr-only" htmlFor={`fd-${f.id}`}>Description for {f.filename}</label><input id={`fd-${f.id}`} className="input" value={desc} maxLength={300} disabled={!f.owned || readOnly} title={readOnly ? 'Description editing is disabled in the read-only preview' : undefined} onChange={(e) => setDesc(e.target.value)} data-testid={`input-file-description-${f.id}`} /></div>
            {(desc !== f.description || ro) && <button className="btn btn-outline btn-sm" disabled={readOnly || pending || desc.trim().length < 3} onClick={saveDesc} data-testid={`button-save-description-${f.id}`}>Save</button>}
          </div>
        )}
        <div className="text-sm">
          {f.uses.length === 0 ? <p className="hint">Not used in any content yet.</p> : <><p className="hint">Used by</p><ul className="mt-1 space-y-1">{f.uses.map((u) => { const h = recordHref({ kind: u.kind, id: u.id, parent: u.parent }); return <li key={`${u.id}-${u.current}`} className="flex flex-wrap gap-2 items-center">{h !== '#' && u.status === 'published' && !readOnly ? <Link href={h} className="underline">{u.title || 'Untitled'}</Link> : <span>{u.title || 'Untitled'}</span>}<span className={stChip(u.status)}>{ST[u.status] ?? u.status}</span>{!u.current && <span className="chip">revision history</span>}</li>; })}</ul></>}
        </div>
        {f.usageRestricted && <p className="hint">This file is restricted and cannot be attached elsewhere.</p>}
        <div className="flex flex-wrap gap-2">
          {f.url && <a href={linkOff ? undefined : f.url} aria-disabled={linkOff} title={linkOff && ro ? 'Only the designated fictional sample document can be opened in the preview' : undefined} download={f.filename} className={`btn btn-ghost btn-sm ${linkOff ? 'opacity-50 pointer-events-none' : ''}`} data-testid={`link-download-${f.id}`}><Download size={13} />Download</a>}
          {onPick && <button className="btn btn-outline btn-sm" aria-label={`${imagesOnly ? 'Use as image' : 'Attach'} ${f.filename}`} disabled={!pickable || readOnly} title={readOnly ? 'Attaching is disabled in the read-only preview' : !pickable ? (imagesOnly && !isImg ? 'Only images can be a lead image.' : 'This file cannot be reused.') : undefined} onClick={() => onPick({ url: f.url, name: f.filename, description: f.description })} data-testid={`button-use-file-${f.id}`}><Paperclip size={13} />{imagesOnly ? 'Use as image' : 'Attach'}</button>}
          {(f.owned || admin) && ro && <button className="btn btn-ghost btn-sm text-destructive" disabled title="Deletion is disabled in the read-only preview" data-testid={`button-delete-file-${f.id}`}><Trash2 size={13} />Delete</button>}
          {(f.owned || admin) && (f.canDelete && !readOnly ? <button className="btn btn-ghost btn-sm text-destructive" onClick={() => setDel(true)} data-testid={`button-delete-file-${f.id}`}><Trash2 size={13} />Delete</button>
            : <span className="hint inline-flex gap-1 items-center" data-testid={`text-delete-reason-${f.id}`}><Lock size={12} />{ro ? (f.deletionReason ? `${f.deletionReason} Deletion is also disabled in the read-only preview.` : 'Deletion is disabled in the read-only preview.') : snapshotOnly ? 'Deletion disabled in preview' : f.deletionReason || 'In use, so it cannot be deleted.'}</span>)}
        </div>
      </div>
      {!readOnly && <ConfirmDialog open={del} onOpenChange={setDel} title={`Delete ${f.filename}?`} body="Access and the library entry are removed now. Stored bytes are queued for retryable cleanup; provider backups are not certified erased. This cannot be undone." confirmLabel="Delete file"
        onConfirm={async () => { const r = await run('content-file-delete', f.id); if (!r.ok) throw new Error(r.message); await qc.invalidateQueries({ queryKey: ['/api/creator/files'] }); toast({ title: 'File deleted' }); }} />}
    </li>
  );
}

export function FileLibrary({ scope = 'mine', data, readOnly: snapshotOnly, onPick, imagesOnly, compact }: { scope?: 'mine' | 'administration'; data?: FilePage; readOnly?: boolean; onPick?: (a: Attachment) => void; imagesOnly?: boolean; compact?: boolean }) {
  const roCtx = useReadonly();
  const readOnly = !!snapshotOnly || roCtx;
  const [page, setPage] = useState(1);
  const params = { page, scope };
  const q = useGetContentFiles(params, { query: { queryKey: getGetContentFilesQueryKey(params), enabled: !data } });
  const d = (data ?? (q.data as unknown as FilePage | undefined));
  const items = d?.items ?? [];
  return (
    <section className="space-y-4" aria-label={scope === 'administration' ? 'All content files' : 'Your files'} data-testid="section-file-library">
      {readOnly && <ReadOnlyNote />}
      {!snapshotOnly && scope === 'mine' && <Uploader onUploaded={onPick} disabled={roCtx} />}
      {d?.privacy && !compact && <p className="hint">{d.privacy}</p>}
      {!data && q.isLoading ? <Skeleton lines={4} /> : !data && q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} title="Files could not be loaded" /> : items.length === 0 ? (
        <Empty title="No files yet" body="Images and PDFs you upload appear here, with what uses them. Eligibility evidence and town-hall sources are kept separately and never appear here." />
      ) : (
        <>
          <p className="meta">{d?.total ?? items.length} file{(d?.total ?? items.length) === 1 ? '' : 's'}</p>
          <ul className="divide-y divide-border border-y border-border">{items.map((f) => <FileRow key={f.id} f={f} readOnly={snapshotOnly} onPick={onPick} imagesOnly={imagesOnly} admin={scope === 'administration'} />)}</ul>
        </>
      )}
      {d && !data && <Pager page={page} pages={d.pages} onPage={setPage} />}
    </section>
  );
}

/* ---------------- attachments (editor + article) ---------------- */
export function AttachmentList({ items }: { items: Attachment[] }) {
  if (!items.length) return null;
  return (
    <section className="mt-10 panel p-5" aria-labelledby="att-h" data-testid="section-attachments">
      <h2 id="att-h" className="kicker mb-3">Attachments</h2>
      <ul className="space-y-3">{items.map((a) => (
        <li key={a.url} className="flex gap-3 items-start">
          <Paperclip size={15} className="mt-1 text-primary shrink-0" aria-hidden="true" />
          <div className="min-w-0"><a href={a.url} target="_blank" rel="noopener noreferrer" className="underline text-primary break-all">{a.name}</a>{a.description && <p className="text-sm text-muted-foreground">{a.description}</p>}</div>
        </li>))}</ul>
    </section>
  );
}

export function AttachmentsField({ value, onChange, readOnly: off }: { value: Attachment[]; onChange: (v: Attachment[]) => void; readOnly?: boolean }) {
  const roCtx = useReadonly();
  const readOnly = !!off || roCtx;
  const [open, setOpen] = useState(false);
  const add = (a: Attachment) => { if (!value.some((x) => x.url === a.url)) onChange([...value, a]); };
  return (
    <div className="field" data-testid="field-attachments">
      <span className="label">Attachments (optional)</span>
      {value.length === 0 ? <p className="hint">No files attached.</p> : <ul className="space-y-2">{value.map((a, i) => (
        <li key={a.url} className="border border-border rounded-md p-2 text-sm">
          <div className="flex justify-between gap-2"><span className="font-medium break-all">{a.name}</span>{!off && <button type="button" className="btn btn-ghost btn-sm !min-h-0 !p-1" disabled={readOnly} title={readOnly ? 'Removing attachments is disabled in the read-only preview' : undefined} aria-label={`Remove ${a.name}`} onClick={() => onChange(value.filter((x) => x.url !== a.url))}><X size={13} /></button>}</div>
          <label className="sr-only" htmlFor={`att-${i}`}>Description for {a.name}</label>
          <input id={`att-${i}`} className="input !min-h-0 !py-1 text-sm mt-1" value={a.description} disabled={readOnly} onChange={(e) => onChange(value.map((x) => x.url === a.url ? { ...x, description: e.target.value } : x))} />
        </li>))}</ul>}
      {roCtx && value.length > 0 && <ul className="text-sm space-y-1">{value.map((a) => /\/api\/preview\/demo-file\.pdf(\?|$)/.test(a.url) ? <li key={`open-${a.url}`}><a href={a.url} target="_blank" rel="noopener noreferrer" className="underline text-primary break-all" data-testid="link-attachment-open">Open {a.name} (fictional sample document)</a></li> : null)}</ul>}
      {!off && <button type="button" className="btn btn-outline btn-sm self-start" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="button-toggle-library"><Paperclip size={13} />{open ? 'Close library' : roCtx ? 'Browse library (read-only)' : 'Attach file(s)'}</button>}
      {roCtx && <p className="hint">Attaching, removing and describing files are disabled in the read-only preview.</p>}
      {open && !off && <div className="mt-2"><FileLibrary compact onPick={(a) => add(a)} /></div>}
      <p className="hint">Attachments are saved with the story. Documents stay attachments and cannot become the lead image.</p>
    </div>
  );
}

/* ---------------- my content ---------------- */
const KINDS = [['', 'All'], ['article', 'Stories'], ['topic', 'Discussions'], ['comment', 'Comments']] as const;
const STATUSES = ['', 'draft', 'submitted', 'review', 'scheduled', 'published', 'unpublished', 'hidden'];

function contentHref(r: Rec): { href: string; label: string } | null {
  if (r.kind === 'article' && ['draft', 'submitted'].includes(r.status)) return { href: `/account/contributions?resume=${encodeURIComponent(r.id)}`, label: 'Reopen draft' };
  if(r.kind==='article'&&r.status!=='published')return {href:`/account/contributions?resume=${encodeURIComponent(r.id)}`,label:'Read submission'};
  if (r.status !== 'published' && r.status !== 'locked') return null;
  const h = recordHref(r);
  return h === '#' ? null : { href: h, label: 'View original' };
}

export function ContentInventory({ data, readOnly }: { data?: CreatorPage; readOnly?: boolean }) {
  const ro = useReadonly();
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const params = { page, ...(kind ? { kind } : {}), ...(status ? { status } : {}) };
  const q = useGetCreatorWorkspace(params, { query: { queryKey: getGetCreatorWorkspaceQueryKey(params), enabled: !data } });
  const d = data ?? (q.data as unknown as CreatorPage | undefined);
  const items = (d?.items ?? []).filter((r) => (!data || ((!kind || r.kind === kind) && (!status || r.status === status))));
  return (
    <section data-testid="section-my-content">
      {readOnly && <div className="mb-4"><ReadOnlyNote /></div>}
      <div className="flex flex-wrap gap-3 items-end mb-5">
        <div role="group" aria-label="Content type" className="flex gap-1 border-b border-border overflow-x-auto">
          {KINDS.map(([k, l]) => <button key={k} aria-pressed={kind === k} onClick={() => { setKind(k); setPage(1); }} className={`px-4 py-2 text-sm -mb-px border-b-2 whitespace-nowrap ${kind === k ? 'border-primary text-primary font-semibold' : 'border-transparent text-muted-foreground'}`} data-testid={`tab-content-${k || 'all'}`}>{l}</button>)}
        </div>
        <label className="sr-only" htmlFor="mc-status">Status</label>
        <select id="mc-status" className="input !w-auto ml-auto" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} data-testid="select-content-status">
          {STATUSES.map((s) => <option key={s} value={s}>{s ? ST[s] ?? s : 'All statuses'}</option>)}
        </select>
        {readOnly || ro ? <button type="button" className="btn btn-ink btn-sm" disabled title="Disabled in the read-only preview" data-testid="link-content-new">Write a story</button> : <Link href="/account/contributions?new=1" className="btn btn-ink btn-sm" data-testid="link-content-new">Write a story</Link>}
      </div>
      {!data && q.isLoading ? <Skeleton lines={5} /> : !data && q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} title="Your content could not be loaded" /> : items.length === 0 ? (
        <Empty title={kind || status ? 'Nothing matches these filters' : 'You have not written anything yet'} body="Stories, discussions you started and your comments all collect here." />
      ) : (
        <ul className="divide-y divide-border border-y border-border">{items.map((r) => {
          const go = contentHref(r);
          return (
            <li key={`${r.kind}-${r.id}`} className="py-4 flex flex-wrap justify-between gap-3 items-start" data-testid={`row-content-${r.id}`}>
              <div className="min-w-0 flex-1">
                <p className="meta mb-1">{KIND[r.kind] ?? r.kind}{r.parentTitle ? ` · on ${r.parentTitle}` : ''}</p>
                <p className="font-display text-xl leading-snug">{r.title || (r.body || '').slice(0, 120) || '(untitled)'}</p>
                {str(r.data as FlexibleData, 'reviewFeedback') && <p className="text-sm mt-2 border-l-2 border-accent pl-3" data-testid={`text-content-feedback-${r.id}`}><span className="kicker block">Editor feedback, private to you</span>{str(r.data as FlexibleData, 'reviewFeedback')}</p>}
                <p className="meta mt-1">Updated <time dateTime={r.updatedAt}>{fmtDate(r.updatedAt, 'MMM d, yyyy h:mm a')}</time>{r.kind === 'article' ? ` · v${r.version}` : ''}</p>
              </div>
              <div className="flex gap-2 items-center flex-wrap justify-end">
                <span className={stChip(r.status)}>{ST[r.status] ?? r.status}</span>
                {go && (readOnly ? <button className="btn btn-outline btn-sm" disabled title="Read-only preview">{go.label}</button> : <Link href={go.href} className="btn btn-outline btn-sm" data-testid={`link-content-open-${r.id}`}>{go.label}</Link>)}
              </div>
            </li>
          );
        })}</ul>
      )}
      {d && !data && <Pager page={page} pages={d.pages} onPage={setPage} />}
    </section>
  );
}

/* ---------------- insights ---------------- */
const UNAVAILABLE: [keyof CreatorPage, string][] = [['views', 'Views'], ['uniqueReaders', 'Unique readers'], ['shareActivations', 'Share activations'], ['downloads', 'Downloads']];

export function InsightsView({ data, readOnly, scope }: { data?: CreatorPage; readOnly?: boolean; scope?: 'administration' }) {
  const roCtx = useReadonly();
  const [page, setPage] = useState(1);
  const params = { page, status: 'published', ...(scope ? { scope } : {}) };
  const q = useGetCreatorWorkspace(params, { query: { queryKey: getGetCreatorWorkspaceQueryKey(params), enabled: !data } });
  const d = data ?? (q.data as unknown as CreatorPage | undefined);
  const items = (d?.items ?? []).filter((r) => r.status === 'published' && (readOnly || roCtx || !r.demonstration));
  return (
    <section className="space-y-6" data-testid="section-insights">
      {(readOnly || roCtx) && <ReadOnlyNote>Synthetic example data for the preview. These are not real readers or counts.</ReadOnlyNote>}
      <div className="grid md:grid-cols-[minmax(0,1fr)_300px] gap-6">
        <div className="panel p-5">
          <p className="kicker mb-2">What these numbers mean</p>
          <p className="font-serif text-lg">Current counts of replies, reactions and active votes on {scope ? 'published work you are permitted to see across the site' : 'your published work'}, taken from this site's own records. They are a snapshot, not a history.</p>
          <p className="hint mt-2">Replies count currently visible stored responses; reactions count stored helpful reactions; active votes count currently effective eligible votes. Removed responses, reversed or held votes are not lifetime activity. Share-button activations, off-site reach and document reading are not measured.</p>
          {d && <dl className="mt-4 grid sm:grid-cols-3 gap-3 text-sm">
            <div><dt className="hint">Observed</dt><dd className="font-medium" data-testid="text-observed-at">{d.observedAt ? fmtDate(d.observedAt, 'MMM d, yyyy h:mm a') : 'Not stated'}</dd></div>
            <div><dt className="hint">Coverage</dt><dd className="font-medium">{d.coverage || 'Not stated'}</dd></div>
            <div><dt className="hint">Window</dt><dd className="font-medium">{d.measurementWindow || 'Current state'}</dd></div>
          </dl>}
        </div>
        <div className="panel p-5">
          <p className="kicker mb-2">Not measured</p>
          <ul className="space-y-1 text-sm">{UNAVAILABLE.map(([k, l]) => <li key={k} className="flex justify-between gap-2"><span>{l}</span><span className="chip">{d && d[k] != null ? String(d[k]) : 'Unavailable'}</span></li>)}</ul>
          <p className="hint mt-3">This site does not track readers, so these cannot be shown.{d?.trackedSince ? '' : ' No tracking start date exists.'}</p>
        </div>
      </div>
      {!data && q.isLoading ? <Skeleton lines={5} /> : !data && q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} title="Insights could not be loaded" /> : items.length === 0 ? (
        <Empty title="No published work to measure" body="Counts appear once a story, discussion or comment of yours is published. Drafts and demonstration content are not counted." />
      ) : (
        <div className="panel overflow-x-auto" role="region" aria-label="Per-content counts" tabIndex={0}>
          <table className="w-full text-sm">
            <thead><tr className="text-left border-b border-border"><th scope="col" className="p-3">Content</th><th scope="col" className="p-3 text-right">Replies</th><th scope="col" className="p-3 text-right">Reactions</th><th scope="col" className="p-3 text-right">Active votes</th></tr></thead>
            <tbody>{items.map((r) => { const h = recordHref(r); const m = r.metrics; return (
              <tr key={r.id} className="border-b border-border/70" data-testid={`row-insight-${r.id}`}>
                <td className="p-3"><span className="meta block">{KIND[r.kind] ?? r.kind}</span>{h !== '#' && !readOnly ? <Link href={h} className="font-display text-base hover:text-primary">{r.title || (r.body || '').slice(0, 80)}</Link> : <span className="font-display text-base">{r.title || (r.body || '').slice(0, 80)}</span>}</td>
                {m ? [m.replies, m.reactions, m.activeVotes].map((n, i) => <td key={i} className={`p-3 text-right tabular-nums font-display text-lg ${n === 0 ? 'text-muted-foreground' : ''}`}>{n === 0 ? '0' : n}</td>)
                  : <td colSpan={3} className="p-3 text-right hint">Not measured for this item</td>}
              </tr>); })}</tbody>
          </table>
        </div>
      )}
      {d && !data && <Pager page={page} pages={d.pages} onPage={setPage} />}
    </section>
  );
}

/* ---------------- profile history ---------------- */
const HTABS = [['overview', 'Overview'], ['posts', 'Posts'], ['comments', 'Comments']] as const;
export function ProfileHistory({ profileId, data, readOnly }: { profileId: string; data?: HistoryPage; readOnly?: boolean }) {
  const [kind, updateKind] = useState<'overview' | 'posts' | 'comments'>(()=>{const k=new URLSearchParams(window.location.search).get('history');return k==='posts'||k==='comments'?k:'overview';});
  const [page, updatePage] = useState(()=>Math.max(1,Math.min(100000,Number(new URLSearchParams(window.location.search).get('historyPage'))||1)));
  const setKind=(k:'overview'|'posts'|'comments')=>{updateKind(k);setQueryParam('history',k);};
  const setPage=(p:number)=>{updatePage(p);setQueryParam('historyPage',String(p));};
  const params = { profileId, kind, page };
  const q = useGetProfileHistory(params, { query: { queryKey: getGetProfileHistoryQueryKey(params), enabled: !data && !!profileId } });
  const d = data ?? (q.data as unknown as HistoryPage | undefined);
  const items = (d?.items ?? []).filter((r) => !data || kind === 'overview' || (kind === 'comments' ? r.kind === 'comment' : r.kind !== 'comment'));
  return (
    <section className="mt-10" aria-labelledby="hist-h" data-testid="section-profile-history">
      <h2 id="hist-h" className="sr-only">Contribution history</h2>
      <div role="group" aria-label="Profile sections" className="flex gap-1 border-b border-border mb-5 overflow-x-auto">
        {HTABS.map(([k, l]) => <button key={k} aria-pressed={kind === k} onClick={() => { setKind(k); setPage(1); }} className={`px-4 py-2 text-sm -mb-px border-b-2 whitespace-nowrap ${kind === k ? 'border-primary text-primary font-semibold' : 'border-transparent text-muted-foreground'}`} data-testid={`tab-profile-${k}`}>{l}{k === 'posts' && typeof d?.posts === 'number' ? ` (${d.posts})` : k === 'comments' && typeof d?.comments === 'number' ? ` (${d.comments})` : ''}</button>)}
      </div>
      {!data && q.isLoading ? <Skeleton lines={4} /> : !data && q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} title="History could not be loaded" /> : d && d.historyVisible === false ? (
        <p className="font-serif italic text-muted-foreground" data-testid="text-history-private">This member has not chosen to show their contribution history.</p>
      ) : items.length === 0 ? <p className="font-serif italic text-muted-foreground">Nothing published here yet.</p> : (
        <ul className="divide-y divide-border">{items.map((r) => { const h = recordHref(r); const title = r.kind === 'comment' ? `Comment on ${r.parentTitle || 'a discussion'}` : r.title; return (
          <li key={`${r.kind}-${r.id}`} className="py-4" data-testid={`row-history-${r.id}`}>
            <p className="meta">{KIND[r.kind] ?? r.kind} · <time dateTime={r.createdAt}>{fmtDate(r.createdAt, 'MMM d, yyyy')}</time> · {ago(r.createdAt)}</p>
            {h !== '#' && !readOnly ? <Link href={h} className="font-display text-lg hover:text-primary">{title}</Link> : <p className="font-display text-lg">{title}</p>}
            {(r.excerpt || str(r.data as FlexibleData, 'excerpt')) && <p className="font-serif text-muted-foreground line-clamp-2 mt-1">{r.excerpt || str(r.data as FlexibleData, 'excerpt')}</p>}
          </li>); })}</ul>
      )}
      {d && !data && <Pager page={page} pages={d.pages} onPage={setPage} />}
    </section>
  );
}
