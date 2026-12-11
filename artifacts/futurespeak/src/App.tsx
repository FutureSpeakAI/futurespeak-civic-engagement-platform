import { lazy, Suspense, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import { Link, Route, Switch, useLocation, Router as WouterRouter } from 'wouter';
import {useBrowserLocation,navigate as browserNavigate,type BrowserLocationHook} from 'wouter/use-browser-location';
import { PublicReadingContext } from '@/lib/fs';
import { IS_PREVIEW_FRAME, FRAME_BASE } from '@/lib/preview-frame';
// One canonical browser-history entry belongs to the outer preview URL. The
// embedded operational router replaces its own location instead of creating a
// second joint-frame entry that can be lost or duplicated across refresh.
const previewNavigate:typeof browserNavigate=(to,options)=>browserNavigate(to,{...options,replace:true});
const usePreviewLocation:BrowserLocationHook=(options)=>[useBrowserLocation(options)[0],previewNavigate];
import { Layout, Notice, Page, Skeleton } from '@/components/shell';
import { Home, NewsList, Article, CommunityList, Topic, Initiatives, Initiative, Events, EventPage, SearchPage, Support, Guidelines, Privacy, Unsubscribe, NewsletterConfirm, Person } from '@/pages/public';
// Private areas load on demand so the public front page never downloads them.
// All account routes share one chunk; the editorial desk is a separate chunk.
const accountChunk = () => import('@/pages/account');
const Login = lazy(() => accountChunk().then((m) => ({ default: m.Login })));
const Register = lazy(() => accountChunk().then((m) => ({ default: m.Register })));
const Recover = lazy(() => accountChunk().then((m) => ({ default: m.Recover })));
const Reset = lazy(() => accountChunk().then((m) => ({ default: m.Reset })));
const TwoFactor = lazy(() => accountChunk().then((m) => ({ default: m.TwoFactor })));
const Dashboard = lazy(() => accountChunk().then((m) => ({ default: m.Dashboard })));
const Profile = lazy(() => accountChunk().then((m) => ({ default: m.Profile })));
const Security = lazy(() => accountChunk().then((m) => ({ default: m.Security })));
const Setup = lazy(() => accountChunk().then((m) => ({ default: m.Setup })));
const ContributionsPage = lazy(() => accountChunk().then((m) => ({ default: m.ContributionsPage })));
const MyContentPage = lazy(() => accountChunk().then((m) => ({ default: m.MyContentPage })));
const MyFilesPage = lazy(() => accountChunk().then((m) => ({ default: m.MyFilesPage })));
const MyInsightsPage = lazy(() => accountChunk().then((m) => ({ default: m.MyInsightsPage })));
const Admin = lazy(() => import('@/pages/admin').then((m) => ({ default: m.Admin })));
const EligibilityApplicant = lazy(() => import('@/pages/eligibility-applicant').then((m) => ({ default: m.EligibilityApplicant })));
const EligibilityAdmin = lazy(() => import('@/pages/eligibility-admin').then((m) => ({ default: m.EligibilityAdmin })));
const TownHallPage = lazy(() => import('@/pages/civic-desk').then((m) => ({ default: m.TownHallPage })));
const CivicDeskPage = lazy(() => import('@/pages/civic-desk').then((m) => ({ default: m.CivicDeskPage })));
const DevelopmentPreview = lazy(() => import('@/pages/development-preview'));
const PreviewFrame = lazy(() => import('@/pages/preview-frame'));

function RouteFallback() {
  return <Page narrow><div className="min-h-[60dvh]" role="status" aria-busy="true" aria-label="Loading"><Skeleton lines={5} /></div></Page>;
}
import { IssuesList, IssuePage } from '@/components/issues';
import { usePrelaunch, useGateWatch } from '@/lib/prelaunch';
import { Landing, Holding, AccountHolding, Directory, CivicGuides, PrelaunchAdmin, policyPage } from '@/pages/prelaunch';
import { ParticipationToolsPage } from '@/pages/civic';

const P = { about: policyPage('about'), independence: policyPage('independence'), editorial: policyPage('editorial-standards'), guidelines: policyPage('guidelines', Guidelines), privacy: policyPage('privacy', Privacy), terms: policyPage('terms'), accessibility: policyPage('accessibility'), contact: policyPage('contact'), membership: policyPage('membership'), contribute: policyPage('contribute'), support: policyPage('support-policy') };


const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (n, e) => n < 2 && ![401, 403, 404].includes((e as { status?: number })?.status ?? 0),
      refetchOnWindowFocus: true,
    },
  },
});

const INFO_ROUTES = [
  ['/about', P.about], ['/independence', P.independence], ['/editorial-standards', P.editorial], ['/guidelines', P.guidelines], ['/privacy', P.privacy], ['/terms', P.terms],
  ['/accessibility', P.accessibility], ['/contact', P.contact], ['/membership', P.membership], ['/contribute', P.contribute], ['/support-policy', P.support],
] as const;

/** Closed mode permits public information, account lifecycle and guarded installation bootstrap. */
function ClosedRoutes() {
  return (
    <Switch>
      <Route path="/preview" component={DevelopmentPreview} />
      <Route path="/" component={Landing} />
      {INFO_ROUTES.map(([path, C]) => <Route key={path} path={path} component={C} />)}
      <Route path="/account/login" component={Login} />
      <Route path="/account/register" component={Register} />
      <Route path="/account/recover" component={Recover} />
      <Route path="/account/reset" component={Reset} />
      <Route path="/account/two-factor" component={TwoFactor} />
      <Route path="/account/security" component={Security} />
       <Route path="/setup" component={Setup} />
      <Route path="/account/eligibility" component={EligibilityApplicant} />
      <Route path="/admin/eligibility" component={EligibilityAdmin} />
      <Route path="/account" component={AccountHolding} />
      <Route path="/unsubscribe" component={Unsubscribe} />
      <Route path="/newsletter/confirm" component={NewsletterConfirm} />
      <Route component={Holding} />
    </Switch>
  );
}

/** Open community, pending/unverified member: existing public pages only, read-only. Account/admin stay in the holding flow. */
function PublicReadingRoutes() {
  return (
    <PublicReadingContext.Provider value={true}>
      <div className="mx-auto max-w-[1320px] px-4 md:px-8 pt-4">
        <Notice><span data-testid="notice-public-reading">Your membership is pending, so you can read public pages only. Posting, voting and member tools open once your account is approved. <Link href="/account" className="underline">Check your status</Link></span></Notice>
      </div>
      <Switch>
        <Route path="/preview" component={DevelopmentPreview} />
        <Route path="/" component={Home} />
        {INFO_ROUTES.map(([path, C]) => <Route key={path} path={path} component={C} />)}
        <Route path="/directory" component={Directory} />
        <Route path="/civic-guides" component={CivicGuides} />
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
        <Route path="/people/:id" component={Person} />
        <Route path="/search" component={SearchPage} />
        <Route component={ClosedRoutes} />
      </Switch>
    </PublicReadingContext.Provider>
  );
}

function Router() {
  const gate = usePrelaunch();
  useGateWatch(gate.fullAccess, gate.loading);
  return (
    <Layout>
      <RoutedErrorBoundary>
        <Suspense fallback={<RouteFallback />}>
        {gate.loading ? <RouteFallback /> : gate.publicReading ? <PublicReadingRoutes /> : !gate.fullAccess ? <ClosedRoutes /> : (
        <Switch>
          <Route path="/preview" component={DevelopmentPreview} />
          {INFO_ROUTES.filter(([p]) => p !== '/guidelines' && p !== '/privacy').map(([path, C]) => <Route key={path} path={path} component={C} />)}
          <Route path="/directory" component={Directory} />
          <Route path="/civic-guides" component={CivicGuides} />
          <Route path="/admin/prelaunch" component={PrelaunchAdmin} />
          <Route path="/admin/eligibility" component={EligibilityAdmin} />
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
          <Route path="/participate" component={ParticipationToolsPage} />
          <Route path="/town-hall" component={TownHallPage} />
          <Route path="/civic-desk" component={CivicDeskPage} />
          <Route path="/search" component={SearchPage} />
          <Route path="/support" component={Support} />
          <Route path="/account/login" component={Login} />
          <Route path="/account/register" component={Register} />
          <Route path="/account/recover" component={Recover} />
          <Route path="/account/reset" component={Reset} />
          <Route path="/account/two-factor" component={TwoFactor} />
          <Route path="/account/contributions" component={ContributionsPage} />
          <Route path="/account/content" component={MyContentPage} />
          <Route path="/account/files" component={MyFilesPage} />
          <Route path="/account/insights" component={MyInsightsPage} />
          <Route path="/account/profile" component={Profile} />
          <Route path="/account/security" component={Security} />
          <Route path="/account/eligibility" component={EligibilityApplicant} />
          <Route path="/account" component={Dashboard} />
          <Route path="/people/:id" component={Person} />
          <Route path="/setup" component={Setup} />
          <Route path="/guidelines" component={P.guidelines} />
          <Route path="/privacy" component={P.privacy} />
          <Route path="/unsubscribe" component={Unsubscribe} />
          <Route path="/newsletter/confirm" component={NewsletterConfirm} />
          <Route path="/admin" component={Admin} />
          <Route path="/admin/:area" component={Admin} />
          <Route component={NotFound} />
        </Switch>
        )}
        </Suspense>
      </RoutedErrorBoundary>
    </Layout>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {IS_PREVIEW_FRAME ? (
          <WouterRouter base={FRAME_BASE} hook={usePreviewLocation}>
            <RoutedErrorBoundary><Suspense fallback={<RouteFallback />}><PreviewFrame /></Suspense></RoutedErrorBoundary>
          </WouterRouter>
        ) : (
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
            <Router />
          </WouterRouter>
        )}
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
