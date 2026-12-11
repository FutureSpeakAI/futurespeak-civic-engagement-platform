import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { Menu, Search, X, LogOut, AlertTriangle, RotateCw, ShieldCheck, PenLine } from 'lucide-react';
import { FALLBACK_NAME, authFetch, hexToHsl, useMe, useSite, STAFF, errMsg, here, resetIdentity, clearPendingDrafts, useRestricted, fmtDate, revealDestination, useModules } from '@/lib/fs';
import { useToast } from '@/hooks/use-toast';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { useForwardRouteScroll } from '@/hooks/use-forward-route-scroll';
import { usePrelaunch } from '@/lib/prelaunch';
import { useGetWorkspace, getGetWorkspaceQueryKey } from '@workspace/api-client-react';

export function Mark({ size = 34, className = '' }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" className={className} aria-hidden="true">
      <rect x="1" y="1" width="38" height="38" rx="9" fill="hsl(var(--ink))" />
      <path d="M10 27c0-8 5.5-14 13-14" stroke="hsl(var(--accent))" strokeWidth="3.2" fill="none" strokeLinecap="round" />
      <path d="M15 29c0-5.5 3.8-9.5 9-9.5" stroke="hsl(var(--primary))" strokeWidth="3.2" fill="none" strokeLinecap="round" style={{ filter: 'brightness(1.6)' }} />
      <circle cx="29" cy="13" r="2.6" fill="hsl(var(--paper))" />
    </svg>
  );
}

export function Brand({ compact = false }: { compact?: boolean }) {
  const { data: site } = useSite();
  const name = site?.name || FALLBACK_NAME;
  const runtimeBrand = site?.logo === '/api/brand';
  return (
    <Link href="/" className="brand flex items-center gap-3 md:gap-4 group min-w-0 min-h-[92px] md:min-h-[112px]" data-testid="link-home">
      {site?.logo ? <img src={runtimeBrand ? '/api/brand?variant=header&v=2' : site.logo} alt="" className={runtimeBrand ? 'h-[84px] w-auto max-w-[74px] md:h-[104px] md:max-w-[91px] object-contain shrink-0' : 'h-10 w-auto max-w-[96px] sm:max-w-[150px] object-contain shrink-0'} /> : <Mark className="brand-mark shrink-0" />}
      <span title={name} className={`brand-word min-w-0 font-display font-semibold ${name.length > 18 ? 'truncate' : 'whitespace-nowrap'} ${compact ? 'brand-compact' : 'text-xl'}`}>{name}</span>
    </Link>
  );
}

const NAV_ALL = [
  ['/news', 'News', ''],
  ['/issues', 'Issues', 'issues'],
  ['/community', 'Community', 'community'],
  ['/initiatives', 'Take action', 'organizing'],
  ['/events', 'Events', 'organizing'],
  ['/town-hall', 'Town hall', 'organizing'],
  ['/civic-desk', 'Civic desk', 'organizing'],
  ['/support', 'Support', 'support'],
] as const;
function useNav() {
  const mods = useModules();
  return NAV_ALL.filter(([, , m]) => !m || mods[m]).map(([h, l]) => [h, l] as const);
}

function Header() {
  const [loc, nav] = useLocation();
  const { data: me } = useMe();
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();
  useEffect(() => setOpen(false), [loc]);
  useEffect(()=>{if(!open)return;const close=(event:KeyboardEvent)=>{if(event.key==='Escape'){setOpen(false);document.querySelector<HTMLButtonElement>('[data-testid="button-menu"]')?.focus();}};window.addEventListener('keydown',close);return()=>window.removeEventListener('keydown',close);},[open]);
  const gate = usePrelaunch();
  const gated = !gate.fullAccess;
  const staff = !gated && me?.roles?.some((r) => STAFF.includes(r));
  const fullNav = useNav();
  const NAV = gated ? ([['/about', 'About'], ['/membership', 'Membership'], ['/contact', 'Contact']] as const) : fullNav;
  const { data: ws } = useGetWorkspace({ query: { enabled: !!me?.authenticated && !gated, queryKey: getGetWorkspaceQueryKey(), staleTime: 30_000 } });
  const unread = ws?.unreadCount ?? (ws?.notifications ?? []).filter((n) => !n.readAt).length;

  async function signOut() {
    try {
      await authFetch('sign-out', {});
      clearPendingDrafts();
      await resetIdentity(qc);
      nav('/');
      toast({ title: 'Signed out' });
    } catch (e) {
      toast({ title: 'Sign-out failed', description: errMsg(e), variant: 'destructive' });
    }
  }

  return (
    <header className="sticky top-0 z-40 bg-background/92 backdrop-blur border-b border-border">
      <div className="mx-auto max-w-[1320px] px-3 sm:px-4 md:px-8 h-[92px] md:h-[112px] flex items-center gap-2 sm:gap-6">
        <Brand compact />
        <nav aria-label="Primary" className="hidden xl:flex items-center gap-0.5 ml-2 min-w-0 flex-nowrap">
          {NAV.map(([h, l]) => {
            const active = loc === h || loc.startsWith(h + '/');
            return (
              <Link key={h} href={h} data-testid={`link-nav-${l.toLowerCase()}`}
                className={`px-2.5 py-2 text-sm rounded-md whitespace-nowrap shrink-0 transition-colors ${active ? 'text-primary font-semibold' : 'text-foreground/75 hover:text-foreground'}`}
                aria-current={active ? 'page' : undefined}>
                {l}
              </Link>
            );
          })}
        </nav>
        <div className="hdr-actions ml-auto flex items-center gap-2 shrink-0">
          {!gated && <Link href="/search" className="btn btn-ghost btn-sm" aria-label="Search" data-testid="link-search"><Search size={17} /></Link>}
          {me?.authenticated && <Link href="/account" className="btn btn-ghost btn-sm md:hidden" aria-label={unread > 0 ? `Your account, ${unread} unread` : 'Your account'} data-testid="link-account-compact"><span className="grid place-items-center h-7 w-7 rounded-full bg-primary text-primary-foreground text-xs font-semibold">{(me.name || '?').slice(0, 1).toUpperCase()}</span>{unread > 0 && <span className="chip chip-accent">{unread}</span>}</Link>}
          {me?.authenticated ? (
            <div className="hidden md:flex items-center gap-2">
              {!gated && <Link href="/account/contributions?new=1" className="btn btn-ink btn-sm" aria-label="Write" data-testid="link-write"><PenLine size={15} /><span className="whitespace-nowrap">Write</span></Link>}
              {staff && <Link href="/admin" className="btn btn-outline btn-sm" aria-label="Administration" data-testid="link-admin"><ShieldCheck size={15} /><span className="hidden 2xl:inline whitespace-nowrap">Administration</span></Link>}
              <Link href="/account" className="btn btn-ghost btn-sm" data-testid="link-account">
                <span className="grid place-items-center h-7 w-7 rounded-full bg-primary text-primary-foreground text-xs font-semibold">{(me.name || '?').slice(0, 1).toUpperCase()}</span>
                <span className="max-w-[120px] truncate hidden 2xl:inline">{me.name}</span>
                {unread > 0 && <span className="chip chip-accent" data-testid="text-unread-badge" aria-label={`${unread} unread notifications`}>{unread}</span>}
              </Link>
              <button className="btn btn-ghost btn-sm" onClick={signOut} aria-label="Sign out" data-testid="button-signout"><LogOut size={16} /></button>
            </div>
          ) : (<>
            <Link href={`/account/register?returnTo=${encodeURIComponent(here())}`} className="btn btn-ink btn-sm md:hidden" data-testid="link-register-compact">Join</Link>
            <div className="hidden md:flex items-center gap-2">
              <Link href={`/account/login?returnTo=${encodeURIComponent(here())}`} className="btn btn-ghost btn-sm" data-testid="link-login">Sign in</Link>
              <Link href={`/account/register?returnTo=${encodeURIComponent(here())}`} className="btn btn-ink btn-sm" data-testid="link-register">Join</Link>
            </div>
          </>)}
          <button className="btn btn-ghost btn-sm xl:hidden" aria-expanded={open} aria-controls={open ? 'mnav' : undefined} aria-label="Menu" onClick={() => setOpen(!open)} data-testid="button-menu">
            {open ? <X size={18} /> : <Menu size={18} />}
          </button>
        </div>
      </div>
      {open && (
        <nav id="mnav" aria-label="Mobile" className="xl:hidden border-t border-border bg-background px-4 py-4 flex flex-col gap-1 rise">
          {NAV.map(([h, l]) => <Link key={h} href={h} className="py-2.5 font-display text-2xl">{l}</Link>)}
          <div className="rule-thin my-3" />
          {me?.authenticated ? (
            <>
              <Link href="/account" className="py-2 flex gap-2 items-center">Your account{unread > 0 && <span className="chip chip-accent">{unread} unread</span>}</Link>
              {!gated && <>
                <Link href="/account/contributions?new=1" className="py-2" data-testid="link-mobile-write">Write</Link>
                <Link href="/account/contributions" className="py-2" data-testid="link-mobile-contributions">Your contributions</Link>
                <Link href="/account/content" className="py-2" data-testid="link-mobile-content">My content</Link>
                <Link href="/account/files" className="py-2" data-testid="link-mobile-files">My files</Link>
                <Link href="/account/insights" className="py-2" data-testid="link-mobile-insights">My insights</Link>
                <Link href={`/people/${me.id}`} className="py-2" data-testid="link-mobile-profile">My profile</Link>
                <Link href="/account/profile" className="py-2">Edit profile</Link>
              </>}
              {staff && <Link href="/admin" className="py-2" data-testid="link-mobile-admin">Administration</Link>}
              <Link href="/preview" className="py-2 hint" data-testid="link-mobile-preview">Read-only preview</Link>
              <button className="text-left py-2 text-destructive" onClick={signOut}>Sign out</button>
            </>
          ) : (
            <div className="flex gap-2">
              <Link href={`/account/login?returnTo=${encodeURIComponent(here())}`} className="btn btn-outline flex-1">Sign in</Link>
              <Link href={`/account/register?returnTo=${encodeURIComponent(here())}`} className="btn btn-ink flex-1">Join</Link>
            </div>
          )}
        </nav>
      )}
    </header>
  );
}

function Footer() {
  const { data: site } = useSite();
  const gate = usePrelaunch();
  const gated = !gate.fullAccess;
  const fullNav = useNav();
  const nav = gated ? [] : fullNav;
  const mods = useModules();
  const name = site?.name || FALLBACK_NAME;
  return (
    <footer className="band mt-24">
      <div className="mx-auto max-w-[1320px] px-4 md:px-8 py-14 grid gap-10 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {site?.logo ? <img src={site.logo === '/api/brand' ? '/api/brand?variant=footer&v=2' : site.logo} alt="" className={site.logo === '/api/brand' ? 'h-[124px] w-auto max-w-[109px] object-contain shrink-0' : 'h-8 w-auto object-contain'} /> : <Mark />}
            <span className="font-display text-xl min-w-0 max-w-full break-words">{name}</span>
          </div>
          <p className="mt-4 font-serif text-lg text-paper/80 max-w-sm">{site?.tagline || 'Read closely. Argue in good faith. Show up.'}</p>
          {gate.info.footerIndependence ? <p className="mt-6 text-sm text-paper/75 max-w-sm" data-testid="text-footer-independence">{gate.info.footerIndependence}</p> : <p className="kicker mt-6">Read / Discuss / Organize</p>}
        </div>
        <div className="flex flex-col gap-2 text-sm">
          <p className="kicker mb-1">Publication</p>
          {nav.filter(([h]) => h !== '/support').map(([h, l]) => <Link key={h} href={h}>{l}</Link>)}
        </div>
        <div className="flex flex-col gap-2 text-sm">
          <p className="kicker mb-1">House rules</p>
          {gate.configured && <><Link href="/about">About</Link><Link href="/independence">Independence</Link><Link href="/editorial-standards">Editorial standards</Link><Link href="/terms">Terms</Link><Link href="/accessibility">Accessibility</Link><Link href="/contact">Contact</Link></>}
          <Link href="/guidelines">Guidelines</Link><Link href="/privacy">Privacy</Link>{!gated && mods.support && <Link href="/support">Support & sponsors</Link>}
          {!gated && mods.distribution && <a href="/api/feed">RSS feed</a>}{!gated && <a href="/api/sitemap">Sitemap</a>}
        </div>
        <div className="flex flex-col gap-2 text-sm">
          <p className="kicker mb-1">Open source</p>
          <a href="/api/source/license" data-testid="link-license">Software license</a>
          {site?.sourceUrl ? <a href={site.sourceUrl} rel="noopener noreferrer" target="_blank" data-testid="link-source">Source code</a> : <><a href="/api/source/download" data-testid="link-source-download">Download corresponding source</a><span className="hint">No repository URL is configured for this installation.</span></>}
          {(site as { contactEmail?: string | null } | undefined)?.contactEmail && <a href={`mailto:${(site as { contactEmail?: string }).contactEmail}`} data-testid="link-contact">Contact: {(site as { contactEmail?: string }).contactEmail}</a>}
          <p className="hint mt-2">Self-hosted community software.</p>
        </div>
      </div>
      <div className="border-t border-paper/10">
        <div className="mx-auto max-w-[1320px] px-4 md:px-8 py-5 meta flex flex-wrap gap-4 justify-between">
          <span>{name}</span>
          {!gated && <span>Event times show the event’s timezone and UTC offset.</span>}
          <span data-testid="text-powered-by">Independent, self-hosted community software.</span>
        </div>
      </div>
    </footer>
  );
}

function RestrictionBanner() {
  const r = useRestricted();
  if (!r.restricted) return null;
  return (
    <div className="bg-destructive/10 border-b border-destructive/40 text-sm" role="status">
      <div className="mx-auto max-w-[1320px] px-4 md:px-8 py-2 flex flex-wrap gap-2 items-center">
        <AlertTriangle size={15} />
        <span>Your account is {r.status === 'banned' ? 'suspended' : `in a timeout${r.until ? ` until ${fmtDate(r.until, 'MMM d, h:mm a')}` : ''}`}. You can read, review notices, appeal, export or delete your account.</span>
        {r.reason && <span className="hint">Reason: {r.reason}</span>}
        <Link href="/account#notices" className="underline font-medium">Notices and appeals</Link>
      </div>
    </div>
  );
}

function SetupBanner() {
  const { data: site } = useSite();
  const { data: me } = useMe();
  const [loc] = useLocation();
  if (!site?.setupRequired) return null;
  const operatorView = !!me?.authenticated && (loc === '/setup' || (loc.startsWith('/admin') && (me.roles ?? []).some((r) => STAFF.includes(r))));
  if (!operatorView) return null;
  return (
    <div className="bg-accent/15 border-b border-accent/40 text-sm" role="status">
      <div className="mx-auto max-w-[1320px] px-4 md:px-8 py-2 flex flex-wrap gap-2 items-center">
        <AlertTriangle size={15} />
        <span>This installation has not finished setup.</span>
        {site.setupEnabled ? <Link href="/setup" className="underline font-medium">Continue setup</Link> : <span className="hint">Setup is disabled until the operator configures a setup secret.</span>}
      </div>
    </div>
  );
}

/** Scroll to the URL hash after client navigation and after async content renders. */
function useHashScroll() {
  useEffect(() => {
    let timer: number | undefined;
    const go = () => {
      window.clearInterval(timer);
      const id = decodeURIComponent(window.location.hash.slice(1));
      if (!id) return;
      let tries = 0;
      const attempt = () => {
        const el = document.getElementById(id);
        if (el) {
          window.clearInterval(timer);
          revealDestination(el);
          return true;
        }
        if (++tries > 40) window.clearInterval(timer);
        return false;
      };
      if (!attempt()) timer = window.setInterval(attempt, 100);
    };
    const later = () => window.setTimeout(go, 0);
    go();
    window.addEventListener('hashchange', go);
    window.addEventListener('popstate', later);
    window.addEventListener('pushState', later);
    window.addEventListener('replaceState', later);
    return () => { window.clearInterval(timer); window.removeEventListener('hashchange', go); window.removeEventListener('popstate', later); window.removeEventListener('pushState', later); window.removeEventListener('replaceState', later); };
  }, []);
}

export function Layout({ children }: { children: ReactNode }) {
  useHashScroll();
  useForwardRouteScroll();
  const { data: site } = useSite();
  useDocumentTitle(site?.name || FALLBACK_NAME);
  useEffect(() => {
    const root = document.documentElement;
    const p = hexToHsl(site?.primary);
    const a = hexToHsl(site?.accent);
    if (p) root.style.setProperty('--primary', p);
    if (a) root.style.setProperty('--accent', a);
  }, [site?.primary, site?.accent, site?.name]);
  return (
    <div className="min-h-[100dvh] flex flex-col">
      <a href="#main" onClick={() => document.getElementById("main")?.focus({ preventScroll: true })} className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 btn btn-ink">Skip to content</a>
      <SetupBanner />
      <RestrictionBanner />
      <Header />
      <main id="main" tabIndex={-1} className="flex-1">{children}</main>
      <Footer />
    </div>
  );
}

export function Page({ children, narrow = false, className = '' }: { children: ReactNode; narrow?: boolean; className?: string }) {
  return <div className={`mx-auto ${narrow ? 'max-w-[760px]' : 'max-w-[1320px]'} px-4 md:px-8 py-10 md:py-14 ${className}`}>{children}</div>;
}

export function PageHead({ kicker, title, lede, children }: { kicker?: string; title: string; lede?: string; children?: ReactNode }) {
  return (
    <div className="mb-10 rise">
      {kicker && <p className="kicker mb-3">{kicker}</p>}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="font-display text-4xl md:text-6xl font-semibold leading-[1.02] max-w-3xl">{title}</h1>
        {children}
      </div>
      {lede && <p className="mt-4 font-serif text-xl text-muted-foreground max-w-2xl">{lede}</p>}
      <div className="rule mt-8" />
    </div>
  );
}

export function Skeleton({ lines = 4 }: { lines?: number }) {
  return (
    <div className="space-y-3" role="status" aria-busy="true" aria-label="Loading">
      <div className="skel h-8 w-2/3" />
      {Array.from({ length: lines }).map((_, i) => <div key={i} className="skel h-4" style={{ width: `${92 - i * 9}%` }} />)}
    </div>
  );
}

export function ErrorState({ error, onRetry, title = 'This could not be loaded' }: { error: unknown; onRetry?: () => void; title?: string }) {
  return (
    <div role="alert" className="panel p-6 border-destructive/40 flex flex-col gap-3 items-start">
      <p className="kicker !text-destructive">Error</p>
      <h2 className="font-display text-2xl">{title}</h2>
      <p className="text-muted-foreground">{errMsg(error)}</p>
      {onRetry && <button className="btn btn-outline btn-sm" onClick={onRetry} data-testid="button-retry"><RotateCw size={14} />Try again</button>}
    </div>
  );
}

export function Empty({ title, body, children }: { title: string; body?: string; children?: ReactNode }) {
  return (
    <div className="relative overflow-hidden panel p-8 md:p-12 text-center flex flex-col items-center gap-3">
      <svg width="90" height="44" viewBox="0 0 90 44" aria-hidden="true" className="opacity-80">
        <path d="M4 40c0-20 14-34 34-34" stroke="hsl(var(--accent))" strokeWidth="3" fill="none" strokeLinecap="round" />
        <path d="M24 40c0-12 8-20 20-20" stroke="hsl(var(--primary))" strokeWidth="3" fill="none" strokeLinecap="round" />
        <circle cx="62" cy="8" r="4" fill="hsl(var(--ink))" />
      </svg>
      <h2 className="font-display text-2xl">{title}</h2>
      {body && <p className="text-muted-foreground max-w-md">{body}</p>}
      {children}
    </div>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'bad' | 'ok'; children: ReactNode }) {
  const cls = tone === 'bad' ? 'border-destructive/50 bg-destructive/8' : tone === 'warn' ? 'border-[hsl(38_80%_50%/.5)] bg-[hsl(38_80%_50%/.1)]' : tone === 'ok' ? 'border-accent/50 bg-accent/10' : 'border-primary/30 bg-primary/5';
  return <div role={tone === 'bad' ? 'alert' : 'status'} className={`border rounded-md px-4 py-3 text-sm ${cls}`}>{children}</div>;
}

export function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  if (pages <= 1) return null;
  return (
    <nav aria-label="Pagination" className="flex items-center gap-3 justify-center mt-10">
      <button className="btn btn-outline btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)} data-testid="button-prev">Previous</button>
      <span className="meta">Page {page} of {pages}</span>
      <button className="btn btn-outline btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)} data-testid="button-next">Next</button>
    </nav>
  );
}

export function SignInPrompt({ text = 'Sign in to continue.' }: { text?: string }) {
  return (
    <div className="panel p-6 flex flex-wrap items-center justify-between gap-4">
      <p className="font-serif text-lg">{text}</p>
      <div className="flex gap-2">
        <Link href={`/account/login?returnTo=${encodeURIComponent(here())}`} className="btn btn-outline">Sign in</Link>
        <Link href={`/account/register?returnTo=${encodeURIComponent(here())}`} className="btn btn-ink">Create account</Link>
      </div>
    </div>
  );
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', mdash: '\u2014', ndash: '\u2013', hellip: '\u2026', rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c' };
/** Decodes HTML entities to plain text (rendered as React text, never as HTML). */
export function decodeEntities(t: string): string {
  return t.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m; }
    return ENT[e.toLowerCase()] ?? m;
  });
}
function inlineLinks(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /\[([^\]]+)\]\((https:\/\/[^)\s]+)\)|(https:\/\/[^\s<]+)/g;
  let start = 0, match: RegExpExecArray | null, index = 0;
  while ((match = pattern.exec(text))) {
    if (match.index > start) out.push(text.slice(start, match.index));
    const raw = match[2] ?? match[3];
    const url = raw.replace(/[.,;:!?]+$/, '');
    const label = match[1] ?? url;
    out.push(<a key={`${key}-link-${index++}`} href={url} target="_blank" rel="noopener noreferrer" className="underline text-primary">{label}</a>);
    if (url.length < raw.length) out.push(raw.slice(url.length));
    start = pattern.lastIndex;
  }
  if (start < text.length) out.push(text.slice(start));
  return out.length ? out : [text];
}
export function Body({ text, dropcap = false }: { text: string; dropcap?: boolean }) {
  const blocks = decodeEntities(text.replace(/\r\n/g, '\n')).split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  return (
    <div className={`reading ${dropcap ? 'dropcap' : ''}`}>
      {blocks.map((b, i) => {
        const lines = b.split('\n');
        if (lines.length > 1 && lines.every((line) => /^\|.*\|$/.test(line.trim()))) {
          const rows = lines.map((line) => line.trim().slice(1, -1).split('|').map((cell) => cell.trim()));
          const dataRows = rows.filter((row) => !row.every((cell) => /^:?-{3,}:?$/.test(cell)));
          const [header, ...body] = dataRows;
          return <div key={i} className="overflow-x-auto my-5" role="region" aria-label="Source table" tabIndex={0}><table className="w-full border-collapse text-sm"><thead><tr>{header.map((cell, j) => <th key={j} scope="col" className="border-b border-border p-2 text-left align-top">{inlineLinks(cell, `${i}-h-${j}`)}</th>)}</tr></thead><tbody>{body.map((row, r) => <tr key={r} className="border-b border-border/70">{row.map((cell, c) => <td key={c} className="p-2 align-top">{inlineLinks(cell, `${i}-${r}-${c}`)}</td>)}</tr>)}</tbody></table></div>;
        }
        if (b.startsWith('### ')) return <h3 key={i}>{b.slice(4)}</h3>;
        if (b.startsWith('## ')) return <h2 key={i}>{inlineLinks(b.slice(3), `${i}-h2`)}</h2>;
        if (b.startsWith('# ')) return <h2 key={i}>{inlineLinks(b.slice(2), `${i}-h1`)}</h2>;
        if (/^>/.test(b)) return <blockquote key={i}>{b.replace(/^> ?/gm, '').split('\n').map((l, j, a) => <span key={j}>{inlineLinks(l, `${i}-q-${j}`)}{j < a.length - 1 && <br />}</span>)}</blockquote>;
        if (/^[-*] /.test(b)) return <ul key={i}>{b.split('\n').map((l, j) => <li key={j}>{inlineLinks(l.replace(/^[-*] /, ''), `${i}-li-${j}`)}</li>)}</ul>;
        return <p key={i}>{b.split('\n').map((l, j, a) => <span key={j}>{inlineLinks(l, `${i}-p-${j}`)}{j < a.length - 1 && <br />}</span>)}</p>;
      })}
    </div>
  );
}
