import { useEffect, useMemo, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import { FRAME_BASE, PREVIEW_MSG, isPreviewRoute } from '@/lib/preview-frame';

/* Outer half of the read-only preview: a section map plus an isolated frame that runs the actual
   application against synthetic data. The selected virtual route lives in this page's URL
   (?route=...), so deep links, refresh and back all land on the same record. */
const GROUPS: { label: string; items: { label: string; route: string }[] }[] = [
  { label: 'Member', items: [
    { label: 'My profile', route: '/people/preview-author' },
    { label: 'Edit profile and settings', route: '/account/profile' },
    { label: 'My content', route: '/account/content' },
    { label: 'Authoring', route: '/account/contributions?resume=preview-draft' },
    { label: 'My files', route: '/account/files' },
    { label: 'My insights', route: '/account/insights' },
    { label: 'Prepare privately', route: '/participate' },
    { label: 'Account overview', route: '/account' },
  ] },
  { label: 'Publication', items: [
    { label: 'Front page', route: '/' },
    { label: 'News', route: '/news' },
    { label: 'Community', route: '/community' },
    { label: 'Sample topic', route: '/community/preview-topic' },
    { label: 'Town hall', route: '/town-hall' },
    { label: 'Civic directory and calendar', route: '/civic-desk' },
  ] },
  { label: 'Reference drafts', items: [
    { label: 'Town hall reference', route: '/reference/town-hall' },
    { label: 'Civic calendar reference', route: '/reference/civic-calendar' },
    { label: 'Prepared drafts', route: '/reference/drafts' },
    { label: 'Eligibility examples', route: '/reference/eligibility-examples' },
    { label: 'Reviewed sources and policies', route: '/reference/source-review' },
  ] },
  { label: 'Administration', items: [
    { label: 'Administration', route: '/admin' },
    { label: 'Publishing', route: '/admin/publishing' },
    { label: 'Community and appeals', route: '/admin/community' },
    { label: 'People', route: '/admin/people' },
    { label: 'Eligibility review', route: '/admin/eligibility' },
    { label: 'Organizing', route: '/admin/organizing' },
    { label: 'Civic review', route: '/admin/civic' },
    { label: 'Money', route: '/admin/money' },
    { label: 'Advertising', route: '/admin/advertising' },
    { label: 'Social, newsletter and email feedback', route: '/admin/social' },
    { label: 'Files', route: '/admin/files' },
    { label: 'Audit and jobs', route: '/admin/system' },
    { label: 'Settings', route: '/admin/settings' },
  ] },
];
const DEFAULT = '/account/content';
const safe = (r: string | null) => (isPreviewRoute(r) ? r : DEFAULT);
const SAMPLE_STATES = [['', 'Populated'], ['empty', 'Empty'], ['error', 'Error']] as const;
const pathOf = (r: string) => r.split(/[?#]/)[0];

export function PreviewWorkspace() {
  const initial = useMemo(() => safe(new URLSearchParams(window.location.search).get('route')), []);
  const [route, setRoute] = useState(initial);
  const lastRoute=useRef(initial);
  const frame = useRef<HTMLIFrameElement>(null);
  const sampleState = useMemo(() => { const v = new URLSearchParams(window.location.search).get('sampleState'); return v === 'empty' || v === 'error' ? v : ''; }, []);
  const setSample = (v: string) => { const sp = new URLSearchParams(window.location.search); if (v) sp.set('sampleState', v); else sp.delete('sampleState'); sp.set('route', route); window.location.search = sp.toString(); };
  // src is fixed at mount; later navigation happens inside the frame so its history stays intact.
  const src = useMemo(() => `${FRAME_BASE}${initial}`, [initial]);

  // Ready handshake: the frame accepts navigation only after its listener is installed. Until then (and
  // across child reloads) the latest requested route is held and delivered on ready. While a request is
  // outstanding, route reports without its acknowledgement are stale and ignored.
  const ready = useRef(false);
  const pending = useRef<{ route: string; id: number } | null>(null);
  const seq = useRef(0);
  const dispatch = () => {
    const p = pending.current, w = frame.current?.contentWindow;
    if (p && ready.current && w) w.postMessage({ type: PREVIEW_MSG, navigate: p.route, id: p.id }, window.location.origin);
  };
  // Record the selected route in the outer URL/history (push when it changes, otherwise nothing).
  const record = (next: string) => {
    setRoute(next);
    const sp = new URLSearchParams(window.location.search);
    if (sp.get('route') !== next) {
      sp.set('route', next);
      const method = next === lastRoute.current ? 'replaceState' : 'pushState';
      window.history[method](window.history.state, '', `${window.location.pathname}?${sp}`);
    }
    lastRoute.current = next;
  };
  const request = (r: string) => {
    pending.current = { route: r, id: ++seq.current };
    record(r); // immediate, so refresh/Back while the frame loads keep the selection
    dispatch();
  };
  const requestRef = useRef(request);
  requestRef.current = request;
  const recordRef = useRef(record);
  recordRef.current = record;

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.source !== frame.current?.contentWindow) return;
      const d = e.data as { type?: string; route?: string; ready?: boolean; ack?: number };
      if (d?.type !== PREVIEW_MSG) return;
      if (d.ready === false) { ready.current = false; return; }
      if (d.ready === true) {
        ready.current = true;
        if (pending.current) { dispatch(); return; }
      }
      if (typeof d.route !== 'string') return;
      if (pending.current) {
        if (d.ack !== pending.current.id || d.route !== pending.current.route) return;
        pending.current = null;
      }
      recordRef.current(safe(d.route));
    };
    const onBack = () => {
      const next = safe(new URLSearchParams(window.location.search).get('route'));
      lastRoute.current = next;
      requestRef.current(next); // URL already holds next, so record() adds no entry
    };
    window.addEventListener('message', onMsg);
    window.addEventListener('popstate', onBack);
    // Parent listener is installed: ask an already-running frame to repeat its ready signal.
    frame.current?.contentWindow?.postMessage({ type: PREVIEW_MSG, requestReady: true }, window.location.origin);
    return () => { window.removeEventListener('message', onMsg); window.removeEventListener('popstate', onBack); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const go = (r: string) => request(r);
  const active = (r: string) => (r.includes('?') ? route === r : pathOf(route) === r);

  return (
    <div className="grid lg:grid-cols-[230px_minmax(0,1fr)] gap-6" data-readonly="true">
      <aside className="min-w-0">
        <p className="kicker mb-3">Preview map</p>
        <nav aria-label="Preview sections" className="space-y-5">
          {GROUPS.map((g) => (
            <div key={g.label}>
              <p className="meta mb-1.5">{g.label}</p>
              <ul className="flex flex-wrap lg:flex-col gap-1">
                {g.items.map((i) => (
                  <li key={i.route}><button type="button" onClick={() => go(i.route)} aria-current={active(i.route) ? 'page' : undefined}
                    className={`px-3 py-1.5 rounded-md text-sm text-left w-full ${active(i.route) ? 'bg-ink text-paper' : 'hover:bg-muted'}`}
                    data-testid={`link-preview-${i.label.toLowerCase().replace(/[^a-z]+/g, '-')}`}>{i.label}</button></li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <fieldset className="mt-6">
          <legend className="meta mb-1.5">Sample state</legend>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Sample state">
            {SAMPLE_STATES.map(([v, l]) => <button key={v} type="button" aria-pressed={sampleState === v} onClick={() => setSample(v)} className={`px-3 py-1.5 rounded-md text-sm ${sampleState === v ? 'bg-ink text-paper' : 'hover:bg-muted'}`} data-testid={`button-sample-${l.toLowerCase()}`}>{l}</button>)}
          </div>
          <p className="hint mt-1">Empty and error show how the real screens handle those states. No write ever succeeds.</p>
        </fieldset>
        <p className="hint mt-6">Roles shown inside the frame are presentation roles for synthetic records. Your account stays an ordinary member with a time-limited preview grant.</p>
      </aside>
      <section className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 mb-2">
          <span className="chip chip-warn"><Eye size={11} />Read-only</span>
          <span className="chip">{pathOf(route) === '/reference/source-review' ? 'Current private review data' : 'Synthetic data'}</span>{sampleState && <span className="chip chip-warn">{sampleState === 'empty' ? 'Empty sample' : 'Error sample'}</span>}
          <button type="button" onClick={() => go('/reference/source-review')} aria-current={active('/reference/source-review') ? 'page' : undefined} className={`btn btn-sm ${active('/reference/source-review') ? 'btn-ink' : 'btn-outline'}`} data-testid="button-preview-source-review">Reviewed sources and policies</button>
          <code className="meta break-all" data-testid="text-preview-route">{route}</code>
        </div>
        <iframe ref={frame} src={src} title="Read-only preview of the FutureSpeak.AI application"
          className="w-full h-[78dvh] min-h-[560px] rounded-md border border-border bg-background" data-testid="frame-preview" />
      </section>
    </div>
  );
}
