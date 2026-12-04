import { lazy, Suspense, useEffect, useRef } from 'react';
import { Link, Route, Switch, useLocation, useSearch } from 'wouter';
import { Eye, Lock } from 'lucide-react';
import { Layout, Page, Skeleton, Empty } from '@/components/shell';
import { useMe, PreviewReadonlyContext } from '@/lib/fs';
import { FRAME_BASE, PREVIEW_MSG, frameRoute, isPreviewRoute } from '@/lib/preview-frame';
import { Home, NewsList, Article, CommunityList, Topic, Initiatives, Initiative, Events, EventPage, SearchPage, Person } from '@/pages/public';
import { IssuesList, IssuePage } from '@/components/issues';

/* The actual operational application, rendered against synthetic read-only data.
   Same components as members and staff use; writes are disabled by PreviewReadonlyContext
   and refused by the frame gateway and the server. */
const accountChunk = () => import('@/pages/account');
const Dashboard = lazy(() => accountChunk().then((m) => ({ default: m.Dashboard })));
const Profile = lazy(() => accountChunk().then((m) => ({ default: m.Profile })));
const ContributionsPage = lazy(() => accountChunk().then((m) => ({ default: m.ContributionsPage })));
const MyContentPage = lazy(() => accountChunk().then((m) => ({ default: m.MyContentPage })));
const MyFilesPage = lazy(() => accountChunk().then((m) => ({ default: m.MyFilesPage })));
const MyInsightsPage = lazy(() => accountChunk().then((m) => ({ default: m.MyInsightsPage })));
const Admin = lazy(() => import('@/pages/admin').then((m) => ({ default: m.Admin })));
const EligibilityAdmin = lazy(() => import('@/pages/eligibility-admin').then((m) => ({ default: m.EligibilityAdmin })));
const TownHallPage = lazy(() => import('@/pages/civic-desk').then((m) => ({ default: m.TownHallPage })));
const ParticipationToolsPage = lazy(() => import('@/pages/civic').then((m) => ({ default: m.ParticipationToolsPage })));
const refChunk = () => import('@/pages/reference-drafts');
const TownHallReference = lazy(() => refChunk().then((m) => ({ default: m.TownHallReference })));
const CivicCalendarReference = lazy(() => refChunk().then((m) => ({ default: m.CivicCalendarReference })));
const PreparedDraftsReference = lazy(() => refChunk().then((m) => ({ default: m.PreparedDraftsReference })));
const EligibilityExamplesReference = lazy(() => refChunk().then((m) => ({ default: m.EligibilityExamplesReference })));
const SourceReviewReference = lazy(() => import('@/components/civic-maintenance').then((m) => ({ default: () => <Page><m.CivicMaintenance readOnlyLabel="Current nonpersonal source, directory, policy-draft and owner-review records, shown read-only for private review. Not the synthetic civic desk; nothing here is published or in force." /></Page> })));
const CivicDeskPage = lazy(() => import('@/pages/civic-desk').then((m) => ({ default: m.CivicDeskPage })));

function ClosedInPreview() {
  return <Page narrow><Empty title="Not part of the read-only preview" body="Sign-in, security, enrollment and setup stay with the real account outside this frame. Use the preview map to open another area." /></Page>;
}

function FrameBanner() {
  const { data: me } = useMe();
  const roles = me?.roles ?? [];
  const [loc] = useLocation();
  const isReference = loc.startsWith('/reference/');
  const isSourceReview = loc.startsWith('/reference/source-review');
  return (
    <div className="band" data-readonly="true" data-testid="banner-preview-frame">
      <div className="mx-auto max-w-[1440px] px-4 md:px-8 py-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="kicker inline-flex items-center gap-1.5"><Eye size={12} />Read-only preview</span>
        <span data-testid="text-preview-data-label">{isSourceReview ? 'Current reviewed sources and policy drafts (real, nonpersonal, private review, not published). Every change is refused.' : isReference ? 'Prepared reference drafts (approved, nonpersonal, not published) and fictional examples. Every change is refused.' : 'Synthetic data. Every change is refused.'}</span>
        {me?.authenticated && <span className="meta" data-testid="text-preview-actor">Presenting as {me.name}{roles.length ? ` · ${roles.join(', ')}` : ''} (presentation role, not a real permission)</span>}
        <span className="meta ml-auto inline-flex items-center gap-1"><Lock size={11} />Saving, publishing and moderation are off</span>
      </div>
    </div>
  );
}

/** Report the virtual route to the parent page and accept navigation requests from it. */
function useParentSync() {
  const [loc, navigate] = useLocation();
  const search = useSearch();
  // Outstanding parent request; acknowledged only once the committed route actually matches it.
  const awaiting = useRef<{ id: number; route: string } | null>(null);
  useEffect(() => {
    if (window.parent === window) return;
    const route = frameRoute();
    const a = awaiting.current;
    const ack = a && a.route === route ? a.id : undefined;
    if (ack !== undefined) awaiting.current = null;
    window.parent.postMessage({ type: PREVIEW_MSG, route, ...(ack !== undefined ? { ack } : {}) }, window.location.origin);
  }, [loc, search]);
  useEffect(() => {
    const hasParent = window.parent !== window;
    const sendReady = () => { if (hasParent) window.parent.postMessage({ type: PREVIEW_MSG, ready: true, route: frameRoute() }, window.location.origin); };
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.source !== window.parent) return;
      const d = e.data as { type?: string; navigate?: string; id?: number; requestReady?: boolean };
      if (d?.type !== PREVIEW_MSG) return;
      if (d.requestReady === true) { sendReady(); return; }
      if (!isPreviewRoute(d.navigate) || typeof d.id !== 'number') return;
      if (frameRoute() === d.navigate) {
        awaiting.current = null;
        window.parent.postMessage({ type: PREVIEW_MSG, route: d.navigate, ack: d.id }, window.location.origin);
        return;
      }
      awaiting.current = { id: d.id, route: d.navigate };
      navigate(d.navigate);
    };
    window.addEventListener('message', onMsg);
    // Listener is installed: the parent may now deliver (queued) navigation.
    sendReady();
    const onHide = () => { if (hasParent) window.parent.postMessage({ type: PREVIEW_MSG, ready: false }, window.location.origin); };
    window.addEventListener('pagehide', onHide);
    return () => { window.removeEventListener('message', onMsg); window.removeEventListener('pagehide', onHide); };
  }, [navigate]);
  // Plain same-origin anchors outside the frame are kept inside it, so the preview account never lands on normal routes.
  useEffect(() => {
    const base = FRAME_BASE.slice(0, FRAME_BASE.length - '/preview/frame'.length);
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.('a');
      if (!a || !a.getAttribute('href') || a.target === '_blank' || a.hasAttribute('download')) return;
      const u = new URL(a.href, window.location.href);
      if (u.origin !== window.location.origin || u.pathname.startsWith(FRAME_BASE)) return;
      if (u.pathname.startsWith(`${base}/api/preview/demo-file.pdf`)) return;
      e.preventDefault();
      const path = base && u.pathname.startsWith(base) ? u.pathname.slice(base.length) : u.pathname;
      navigate((path || '/') + u.search + u.hash);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [navigate]);
}

export default function PreviewFrame() {
  useParentSync();
  return (
    <PreviewReadonlyContext.Provider value={true}>
      <div data-readonly="true" className="contents">
        <FrameBanner />
        <Layout>
          <Suspense fallback={<Page narrow><Skeleton lines={5} /></Page>}>
            <Switch>
              <Route path="/" component={Home} />
              <Route path="/news" component={NewsList} />
              <Route path="/news/:id" component={Article} />
              <Route path="/issues" component={IssuesList} />
              <Route path="/issues/:id" component={IssuePage} />
              <Route path="/community" component={CommunityList} />
              <Route path="/community/:id" component={Topic} />
              <Route path="/initiatives" component={Initiatives} />
              <Route path="/initiatives/:id" component={Initiative} />
              <Route path="/events" component={Events} />
              <Route path="/events/:id" component={EventPage} />
              <Route path="/search" component={SearchPage} />
              <Route path="/people/:id" component={Person} />
              <Route path="/town-hall" component={TownHallPage} />
              <Route path="/civic-desk" component={CivicDeskPage} />
              <Route path="/participate" component={ParticipationToolsPage} />
              <Route path="/reference/town-hall" component={TownHallReference} />
              <Route path="/reference/civic-calendar" component={CivicCalendarReference} />
              <Route path="/reference/source-review" component={SourceReviewReference} />
              <Route path="/reference/drafts" component={PreparedDraftsReference} />
              <Route path="/reference/eligibility-examples" component={EligibilityExamplesReference} />
              <Route path="/account/contributions" component={ContributionsPage} />
              <Route path="/account/content" component={MyContentPage} />
              <Route path="/account/files" component={MyFilesPage} />
              <Route path="/account/insights" component={MyInsightsPage} />
              <Route path="/account/profile" component={Profile} />
              <Route path="/account" component={Dashboard} />
              <Route path="/admin/eligibility" component={EligibilityAdmin} />
              <Route path="/admin" component={Admin} />
              <Route path="/admin/:area" component={Admin} />
              <Route component={ClosedInPreview} />
            </Switch>
          </Suspense>
          <p className="sr-only"><Link href="/account">Preview home</Link></p>
        </Layout>
      </div>
    </PreviewReadonlyContext.Provider>
  );
}
