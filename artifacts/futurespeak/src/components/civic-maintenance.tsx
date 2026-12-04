import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RotateCw, ArrowLeft, Lock, ExternalLink } from 'lucide-react';
import { Link, useSearch } from 'wouter';
import { Empty, ErrorState, Skeleton } from '@/components/shell';
import { fmtDate, hasRole, mfaState, useAct, useMe, useReadonly } from '@/lib/fs';

/* Private review of civic sources, directory rows, policy drafts and owner-review items.
   Read-only by design: nothing here publishes, activates or edits. The same component is used on
   /civic-desk (MFA organizer/administrator) and in the read-only preview at /reference/source-review. */

type Flex = Record<string, unknown>;
type Review = { method?: string; evidenceReviewedAt?: string | null; evidenceReviewedDate?: string; fetchedAt?: string | null; fetchStatus?: string; limitations?: string; nextAction?: string; coverage?: string; bodyIds?: string[] };
type MSource = { id: string; label?: string; url?: string; status?: string; checkedAt?: string | null; version?: number; error?: string | null; review?: Review | null; history?: Flex[] };
type MEvent = { id: string; title?: string; sourceId?: string; data?: Flex; startsAt?: string | null; dateOnly?: string | null };
type DirEntry = { id: string; data?: Flex; status?: string; version?: number };
type Policy = { slug: string; title?: string; body?: string; status?: string; version?: number };
type OwnerItem = { key: string; proposedValue?: unknown; missingValue?: unknown; screen?: string; releaseDependency?: string; status?: string };
export type Maintenance = { sources?: MSource[]; events?: MEvent[]; directory?: DirEntry[]; policies?: Policy[]; ownerReview?: { items?: OwnerItem[]; reviewedAt?: string | null } };

const TABS = [['sources', 'Sources'], ['directory', 'Directory'], ['policies', 'Policy drafts'], ['owner', 'Owner review']] as const;
type Tab = typeof TABS[number][0];
const s = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');
const when = (v?: string | null) => (v ? fmtDate(v, 'MMM d, yyyy h:mm a') || v : '');
const show = (v: unknown): string => v == null || v === '' ? 'Not recorded' : typeof v === 'object' ? JSON.stringify(v) : s(v);
const qp = (k: string) => new URLSearchParams(window.location.search).get(k);

function failedOf(x: MSource) { return x.status === 'failed' || !!x.error || /fail|error/i.test(x.review?.fetchStatus ?? ''); }
function statusChip(x: MSource) {
  if (failedOf(x)) return <span className="chip chip-bad">Check failed</span>;
  if (x.review && !x.review.fetchedAt && (x.status === 'ok' || x.status === 'ok-empty')) return <span className="chip chip-accent">Reviewed import</span>;
  if (x.status === 'ok') return <span className="chip chip-accent">Checked</span>;
  if (x.status === 'ok-empty') return <span className="chip">Checked, nothing listed</span>;
  return <span className="chip chip-warn">{x.status || 'Status unknown'}</span>;
}

/** Link to the existing writable control for this kind of record. Never shown in the read-only preview. */
function EditEntry({ what }: { what: 'source' | 'directory' | 'policy' }) {
  const ro = useReadonly();
  const { data: me } = useMe();
  if (ro) return null;
  const admin = hasRole(me?.roles) && mfaState(me).verified;
  const t = what === 'source' ? { href: '/civic-desk#imp-h', label: 'Open Record a source check', where: 'the Record a source check form further down this page' }
    : what === 'directory' ? { href: '/directory', label: 'Open the civic directory', where: 'the civic directory; choose the category tab, find this office and use its edit control' }
    : { href: '/admin/prelaunch', label: 'Open Prelaunch operations', where: 'the Policies and pages section of Prelaunch operations' };
  return <div className="rounded-md border border-border p-3 text-sm" data-testid={`edit-entry-${what}`}>
    {admin ? <><p className="hint mb-2">Changes are made in {t.where}. Your selection here stays in this page's address, so Back returns to it.</p>
      {what === 'source' ? <a href="#imp-h" className="btn btn-outline btn-sm" data-testid="link-edit-source"><ExternalLink size={13} />{t.label}</a> : <Link href={t.href} className="btn btn-outline btn-sm" data-testid={`link-edit-${what}`}><ExternalLink size={13} />{t.label}</Link>}</>
      : <p className="hint">Read-only for your role. Only owners and administrators with two-factor confirmed this session can change {what === 'policy' ? 'policy drafts' : what === 'source' ? 'source checks' : 'directory records'}.</p>}
  </div>;
}

function DL({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="grid sm:grid-cols-[11rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">{rows.map(([k, v]) => <div key={k} className="contents"><dt className="meta pt-0.5">{k}</dt><dd className="min-w-0">{v}</dd></div>)}</dl>;
}

function SourceDetail({ x, events }: { x: MSource; events: MEvent[] }) {
  const r = x.review ?? null;
  const linked = events.filter((e) => e.sourceId === x.id || s(e.data?.sourceId) === x.id);
  return (
    <div className="space-y-5" data-testid={`detail-source-${x.id}`}>
      <div className="flex flex-wrap gap-2">{statusChip(x)}{x.version != null && <span className="chip">v{x.version}</span>}{!r && <span className="chip chip-warn">No source review recorded</span>}</div>
      <h3 className="font-display text-2xl">{x.label || x.id}</h3>
      {x.url && <a className="text-primary underline break-all text-sm" href={x.url} target="_blank" rel="noopener noreferrer">{x.url}</a>}
      <DL rows={[
        ['Last check recorded', when(x.checkedAt) || 'Never checked'],
        ['Recorded source fetch', <span key="f">{r?.fetchedAt ? when(r.fetchedAt) : 'None recorded'}<span className="hint block">Operator-reported if any; this is not proof of automatic fetching.</span></span>],
        ['Fetch status', r?.fetchStatus || 'Not recorded'],
        ['Review method', r?.method || 'Not recorded'],
        ['Evidence reviewed', when(r?.evidenceReviewedAt) || (r?.evidenceReviewedDate ? `${r.evidenceReviewedDate} (day only, time not recorded)` : 'Not recorded')],
        ['Coverage', r?.coverage || 'Not recorded'],
        ['Bodies covered', r?.bodyIds?.length ? r.bodyIds.join(', ') : 'None listed'],
      ]} />
      {r && !r.fetchedAt && <p className="hint">This source was recorded through a reviewed manual import. It does not show that a working automatic feed exists.</p>}
      <EditEntry what="source" />
      {(failedOf(x) || x.error) && <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3" role="note"><p className="kicker !text-destructive mb-1">Failure</p><p className="text-sm">{x.error || r?.fetchStatus || 'The last check failed; no detail was recorded.'}</p></div>}
      <div className="border-l-2 border-accent pl-4"><p className="kicker mb-1">Next action</p><p className="text-sm">{r?.nextAction || 'No next action recorded.'}</p></div>
      <div><p className="kicker mb-1">Limitations</p><p className="text-sm font-serif whitespace-pre-wrap">{r?.limitations || 'None recorded. That does not mean there are none.'}</p></div>
      <div><p className="kicker mb-2">Occurrences from this source ({linked.length})</p>
        {linked.length === 0 ? <p className="hint">No occurrences are linked to this source.</p> : <ul className="space-y-1.5 text-sm">{linked.map((e) => {
          const d = e.data ?? {}; const day = e.dateOnly || s(d.dateOnly); const st = e.startsAt || s(d.startsAt);
          return <li key={e.id} className="flex flex-wrap gap-2 items-baseline"><span>{e.title || s(d.title) || e.id}</span>
            <span className="meta">{st ? when(st) : day ? `${day} · time unknown` : 'date unknown'}</span>
            {s(d.agendaState) && <span className={`chip ${d.agendaState === 'published' ? 'chip-accent' : 'chip-warn'}`}>agenda {s(d.agendaState)}</span>}
            {d.reviewRequired === true && <span className="chip chip-warn">review required</span>}</li>;
        })}</ul>}
      </div>
      {!!x.history?.length && <details><summary className="cursor-pointer text-sm font-medium">Check history ({x.history.length})</summary>
        <ol className="mt-2 space-y-1">{x.history.map((h, i) => <li key={i} className="meta">{when(s(h.at) || s(h.checkedAt)) || 'Time unknown'} · {s(h.status) || s(h.action) || 'check'}{s(h.version) ? ` · v${s(h.version)}` : ''}{s(h.error) ? ` · ${s(h.error)}` : ''}</li>)}</ol>
      </details>}
    </div>
  );
}

const DIR_STRUCT = ['review', 'termStatus', 'vacancyStatus', 'termEnd', 'termEndYear', 'elections', 'role'];
const list = (v: unknown): string[] => Array.isArray(v) ? v.map(show) : v == null || v === '' ? [] : [show(v)];
function DirDetail({ x }: { x: DirEntry }) {
  const dd = x.data ?? {};
  const rv = (dd.review && typeof dd.review === 'object' ? dd.review : {}) as Flex;
  const elections = Array.isArray(dd.elections) ? dd.elections as unknown[] : [];
  const entries = Object.entries(dd).filter(([k]) => !DIR_STRUCT.includes(k));
  return (
    <div className="space-y-4" data-testid={`detail-directory-${x.id}`}>
      <div className="flex flex-wrap gap-2"><span className="chip">{x.status || 'status unknown'}</span>{x.version != null && <span className="chip">v{x.version}</span>}</div>
      <h3 className="font-display text-2xl">{s(x.data?.office) || s(x.data?.name) || s(x.data?.title) || x.id}</h3>
      <p className="meta">Row {x.id}. Every field below is shown exactly as stored; missing values stay missing.</p>
      <p className="hint">This record stays provisional. A checked field was verified on its own; that does not certify the whole row.</p>
      <EditEntry what="directory" />
      <div><p className="kicker mb-2">Role and term</p><DL rows={[['Role', show(dd.role)], ['Term status', show(dd.termStatus)], ['Vacancy status', show(dd.vacancyStatus)], ['Term ends', dd.termEnd ? show(dd.termEnd) : dd.termEndYear ? `${show(dd.termEndYear)} (year only)` : 'Not recorded']]} /></div>
      <div><p className="kicker mb-2">Elections ({elections.length})</p>{elections.length === 0 ? <p className="hint">None recorded.</p> : <ul className="space-y-1 text-sm">{elections.map((e, i) => <li key={i} className="break-words">{e && typeof e === 'object' ? Object.entries(e as Flex).map(([k, v]) => `${k}: ${show(v)}`).join(' · ') : show(e)}</li>)}</ul>}</div>
      <div><p className="kicker mb-2">Field review</p><DL rows={[['Checked fields', list(rv.checkedFields).join(', ') || 'None'], ['Unresolved', list(rv.unresolved).length ? <ul className="list-disc pl-5">{list(rv.unresolved).map((u, i) => <li key={i}>{u}</li>)}</ul> : 'None listed'], ['Next action', show(rv.nextAction)]]} /></div>
      <p className="kicker">Other stored fields</p>
      {entries.length === 0 ? <p className="hint">This row has no fields.</p> : <DL rows={entries.map(([k, v]) => [k, typeof v === 'string' && /^https:\/\//.test(v) ? <a className="text-primary underline break-all" href={v} target="_blank" rel="noopener noreferrer">{v}</a> : <span className="break-words">{show(v)}</span>])} />}
    </div>
  );
}

function PolicyDetail({ x }: { x: Policy }) {
  return (
    <article className="space-y-3" data-testid={`detail-policy-${x.slug}`}>
      <div className="flex flex-wrap gap-2"><span className="chip chip-warn">{x.status || 'draft'}</span>{x.version != null && <span className="chip">v{x.version}</span>}<span className="chip"><Lock size={10} />Not active</span></div>
      <h3 className="font-display text-2xl">{x.title || x.slug}</h3>
      <p className="meta">{x.slug}</p>
      <p className="hint">A draft for owner review. It is not published or in force, and it cannot be activated here.</p>
      <EditEntry what="policy" />
      <div className="reading !text-base whitespace-pre-wrap">{x.body || 'No text yet.'}</div>
    </article>
  );
}

function OwnerDetail({ x }: { x: OwnerItem }) {
  return (
    <div className="space-y-4" data-testid={`detail-owner-${x.key}`}>
      <div className="flex flex-wrap gap-2"><span className={`chip ${x.status === 'decided' || x.status === 'approved' ? 'chip-accent' : 'chip-warn'}`}>{x.status || 'open'}</span></div>
      <h3 className="font-display text-2xl break-words">{x.key}</h3>
      <DL rows={[['Proposed value', show(x.proposedValue)], ['Still missing', show(x.missingValue)], ['Shown on screen', x.screen || 'Not recorded'], ['Release depends on it', x.releaseDependency || 'Not recorded']]} />
      <p className="hint">Only the owner decides this item. Nothing on this page records a decision.</p>
    </div>
  );
}

export function CivicMaintenance({ readOnlyLabel }: { readOnlyLabel?: string }) {
  const search = useSearch();
  const { run } = useAct();
  const q = useQuery<Maintenance>({
    queryKey: ['action-desk', 'civic-maintenance-read'], staleTime: 30_000, retry: 1,
    queryFn: async () => { const r = await run('civic-maintenance-read', undefined, {}); if (!r.ok) throw new Error(r.message || 'Source review could not be loaded.'); return (r.data ?? {}) as Maintenance; },
  });
  const initialTab = (TABS.some(([t]) => t === qp('review')) ? qp('review') : 'sources') as Tab;
  const [tab, setTabS] = useState<Tab>(initialTab);
  const [sel, setSelS] = useState<string | null>(qp('item'));
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const detailRef = useRef<HTMLDivElement>(null);
  // Selection lives in the query string (pushState) so refresh and Back return to the same record.
  const push = (t: Tab, item: string | null) => {
    const sp = new URLSearchParams(window.location.search); sp.set('review', t); if (item) sp.set('item', item); else sp.delete('item');
    window.history.pushState(window.history.state, '', `${window.location.pathname}?${sp}${window.location.hash}`);
  };
  const setTab = (t: Tab) => { setTabS(t); setSelS(null); setStatus(''); push(t, null); };
  const select = (id: string | null) => { setSelS(id); push(tab, id); };
  useEffect(() => {
    // Preview navigation can replace history without a native popstate. Use the
    // router's location subscription so URL, selected tab and detail agree.
    const params = new URLSearchParams(search), t = params.get('review');
    setTabS((TABS.some(([x]) => x === t) ? t : 'sources') as Tab);
    setSelS(params.get('item'));
  }, [search]);
  useEffect(() => { if (sel && q.data) detailRef.current?.focus({ preventScroll: false }); }, [sel, q.data]);

  const d = q.data;
  const rows = useMemo(() => {
    const t = text.trim().toLowerCase(); const m = (...xs: unknown[]) => !t || xs.some((x) => show(x).toLowerCase().includes(t));
    if (!d) return [] as { id: string; title: string; sub: string; st: string }[];
    if (tab === 'sources') return (d.sources ?? []).filter((x) => m(x.label, x.url, x.id, x.review?.coverage, x.review?.nextAction) && (!status || (status === 'failed' ? failedOf(x) : status === 'unreviewed' ? !x.review : !failedOf(x) && x.status === status)))
      .map((x) => ({ id: x.id, title: x.label || x.url || x.id, sub: x.checkedAt ? `checked ${when(x.checkedAt)}` : 'never checked', st: failedOf(x) ? 'failed' : x.status || 'unknown' }));
    if (tab === 'directory') return (d.directory ?? []).filter((x) => m(x.id, x.data) && (!status || x.status === status))
      .map((x) => ({ id: x.id, title: s(x.data?.office) || s(x.data?.name) || s(x.data?.title) || x.id, sub: s(x.data?.jurisdiction) || x.id, st: x.status || 'unknown' }));
    if (tab === 'policies') return (d.policies ?? []).filter((x) => m(x.slug, x.title, x.body) && (!status || x.status === status))
      .map((x) => ({ id: x.slug, title: x.title || x.slug, sub: x.slug, st: x.status || 'draft' }));
    return (d.ownerReview?.items ?? []).filter((x) => m(x.key, x.screen, x.releaseDependency, x.proposedValue) && (!status || x.status === status))
      .map((x) => ({ id: x.key, title: x.key, sub: x.screen || '', st: x.status || 'open' }));
  }, [d, tab, text, status]);
  const statusOpts = useMemo(() => {
    if (!d) return [] as string[];
    const base = tab === 'sources' ? ['failed', 'unreviewed', ...(d.sources ?? []).map((x) => x.status ?? '')] : tab === 'directory' ? (d.directory ?? []).map((x) => x.status ?? '') : tab === 'policies' ? (d.policies ?? []).map((x) => x.status ?? '') : (d.ownerReview?.items ?? []).map((x) => x.status ?? '');
    return [...new Set(base.filter(Boolean))];
  }, [d, tab]);

  const detail = (() => {
    if (!d || !sel) return null;
    if (tab === 'sources') { const x = d.sources?.find((y) => y.id === sel); return x && <SourceDetail x={x} events={d.events ?? []} />; }
    if (tab === 'directory') { const x = d.directory?.find((y) => y.id === sel); return x && <DirDetail x={x} />; }
    if (tab === 'policies') { const x = d.policies?.find((y) => y.slug === sel); return x && <PolicyDetail x={x} />; }
    const x = d.ownerReview?.items?.find((y) => y.key === sel); return x && <OwnerDetail x={x} />;
  })();
  const count = (t: Tab) => !d ? 0 : t === 'sources' ? d.sources?.length ?? 0 : t === 'directory' ? d.directory?.length ?? 0 : t === 'policies' ? d.policies?.length ?? 0 : d.ownerReview?.items?.length ?? 0;
  const failing = (d?.sources ?? []).filter(failedOf).length;

  return (
    <section aria-labelledby="mnt-h" className="space-y-4" data-testid="section-civic-maintenance">
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto"><p className="kicker">Private review</p><h2 id="mnt-h" className="font-display text-2xl">Sources, directory and policy drafts</h2>
          <p className="hint mt-1 max-w-2xl">{readOnlyLabel || 'Visible to verified organizers and administrators only. Reading this records nothing and publishes nothing.'}{d?.ownerReview?.reviewedAt ? ` Owner review last recorded ${when(d.ownerReview.reviewedAt)}.` : ''}</p></div>
        <button type="button" className="btn btn-outline btn-sm" onClick={() => void q.refetch()} disabled={q.isFetching} data-testid="button-maintenance-refresh"><RotateCw size={14} />{q.isFetching ? 'Refreshing…' : 'Refresh'}</button>
      </div>
      {q.isLoading ? <Skeleton lines={6} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} title="Source review could not be loaded" /> : d && <>
        {failing > 0 && <p className="text-sm" role="status"><span className="chip chip-bad mr-2">{failing}</span>source{failing === 1 ? '' : 's'} failed the last recorded check.</p>}
        <div role="tablist" aria-label="Review area" className="flex flex-wrap gap-1 border-b border-border">
          {TABS.map(([t, l]) => <button key={t} role="tab" type="button" aria-selected={tab === t} aria-controls="mnt-panel" id={`mnt-tab-${t}`} onClick={() => setTab(t)}
            onKeyDown={(e) => { const i = TABS.findIndex(([x]) => x === t); const n = e.key === 'ArrowRight' ? (i + 1) % TABS.length : e.key === 'ArrowLeft' ? (i + TABS.length - 1) % TABS.length : -1; if (n >= 0) { e.preventDefault(); setTab(TABS[n][0]); document.getElementById(`mnt-tab-${TABS[n][0]}`)?.focus(); } }}
            tabIndex={tab === t ? 0 : -1} className={`px-3 py-2 text-sm -mb-px border-b-2 ${tab === t ? 'border-primary font-medium' : 'border-transparent hover:bg-muted'}`} data-testid={`tab-maintenance-${t}`}>{l} <span className="meta">{count(t)}</span></button>)}
        </div>
        <div id="mnt-panel" role="tabpanel" aria-labelledby={`mnt-tab-${tab}`} className="grid gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          <div className={`space-y-3 min-w-0 ${sel ? 'hidden lg:block' : ''}`}>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
              <div className="field"><label className="label" htmlFor="mnt-q">Search</label><input id="mnt-q" type="search" className="input" value={text} onChange={(e) => setText(e.target.value)} data-testid="input-maintenance-search" /></div>
              <div className="field"><label className="label" htmlFor="mnt-st">Status</label><select id="mnt-st" className="input" value={status} onChange={(e) => setStatus(e.target.value)} data-testid="select-maintenance-status"><option value="">All</option>{statusOpts.map((o) => <option key={o} value={o}>{o === 'unreviewed' ? 'No review recorded' : o}</option>)}</select></div>
            </div>
            <p className="meta" aria-live="polite">{rows.length} shown</p>
            {rows.length === 0 ? <Empty title="Nothing matches" body={count(tab) ? 'Clear the search or status filter.' : 'No records of this kind are on file yet.'} /> :
              <ul className="divide-y divide-border border-y border-border max-h-[60dvh] overflow-auto">{rows.map((r) => <li key={r.id}>
                <button type="button" onClick={() => select(r.id)} aria-current={sel === r.id ? 'true' : undefined} className={`w-full text-left px-3 py-2.5 ${sel === r.id ? 'bg-accent/10 border-l-2 border-accent' : 'hover:bg-muted'}`} data-testid={`row-maintenance-${tab}-${r.id}`}>
                  <span className="flex items-center gap-2"><span className="font-medium text-sm flex-1 min-w-0 break-words">{r.title}</span><span className={`chip ${r.st === 'failed' ? 'chip-bad' : ''}`}>{r.st}</span></span>
                  {r.sub && <span className="meta block">{r.sub}</span>}
                </button></li>)}</ul>}
          </div>
          <div ref={detailRef} tabIndex={-1} className={`panel p-5 md:p-6 min-w-0 outline-none ${sel ? '' : 'hidden lg:block'}`} aria-live="polite">
            {sel && <button type="button" className="btn btn-ghost btn-sm mb-3 lg:hidden" onClick={() => select(null)} data-testid="button-maintenance-back"><ArrowLeft size={14} />Back to list</button>}
            {!sel ? <p className="hint">Choose a record to see its details.</p> : detail || <Empty title="Record not found" body="It may have been removed or renamed since this link was made." />}
          </div>
        </div>
      </>}
    </section>
  );
}
