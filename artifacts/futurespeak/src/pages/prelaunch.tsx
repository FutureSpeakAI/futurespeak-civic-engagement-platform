import { useEffect, useMemo, useState, type ComponentType, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LogOut, ShieldCheck, ExternalLink, Lock, RotateCw } from 'lucide-react';
import type { FlexibleData } from '@workspace/api-client-react';
import { Page, PageHead, Skeleton, ErrorState, Empty, Notice, Body } from '@/components/shell';
import { ConfirmDialog } from '@/components/parts';
import { VerifyEmailNotice } from '@/components/verify-email-notice';
import { useAct, useSite, useMe, errMsg, authFetch, resetIdentity, clearPendingDrafts, fmtDate, ago, FALLBACK_NAME } from '@/lib/fs';
import { usePrelaunch, STATE_COPY, type PolicyPage, type PolicyHistoryEntry } from '@/lib/prelaunch';
import { useToast } from '@/hooks/use-toast';
import { RequirementSummary, LiveRequirements } from '@/pages/eligibility-applicant';
import { useEligibilityPolicy } from '@/lib/eligibility';

function EligibilitySummary() {
  const q = useEligibilityPolicy();
  return <div className="my-8"><RequirementSummary policy={q.data?.policy} /></div>;
}

export const POLICY_ROUTES: [string, string][] = [
  ['about', 'About'], ['independence', 'Independence'], ['editorial-standards', 'Editorial standards'], ['guidelines', 'Community guidelines'],
  ['privacy', 'Privacy'], ['terms', 'Terms'], ['accessibility', 'Accessibility'], ['contact', 'Contact'], ['membership', 'Membership'],
  ['contribute', 'Contribute'], ['support-policy', 'Support policy'],
];

/* ---------------- Landing (closed, non-admin) ---------------- */
export function Landing() {
  const { data: site } = useSite();
  const { info, contextMissing } = usePrelaunch();
  if (contextMissing) return <Holding />;
  const runtimeBrand = site?.logo === '/api/brand';
  return (
    <div className="pl-landing">
      <section className="mx-auto max-w-[1320px] px-4 md:px-8 pt-12 md:pt-20 pb-16 grid grid-cols-1 md:grid-cols-[auto_minmax(0,1fr)] gap-8 md:gap-14 items-center">
        {runtimeBrand && <img src="/api/brand?variant=header&v=2" alt="" className="pl-art h-[160px] md:h-[240px] w-auto object-contain rise" />}
        <div className="rise min-w-0">
          <p className="kicker mb-4" data-testid="text-site-name">{site?.name || FALLBACK_NAME}</p>
          <h1 className="font-display font-semibold pl-head" data-testid="text-landing-tagline">{site?.tagline}</h1>
          <p className="mt-6 font-serif text-xl md:text-2xl max-w-2xl" data-testid="text-purpose">Who made the decision? What does it cost? Where's the public record?</p>
          <p className="mt-4 text-muted-foreground max-w-2xl">We're building FutureSpeak.AI to follow local government, report what we find, and give neighbors a place to compare notes. Schools, city decisions, public money and the people asking for your vote: there's plenty to cover. We intend to keep asking questions after the meeting ends.</p>
          <p className="mt-4 text-muted-foreground max-w-2xl">The site is taking shape for 2027. We haven't set an opening date. Choose email updates, register for future access, choose both, or neither.</p>
          {info.openingYear && <p className="mt-6 inline-flex items-center gap-2 chip chip-accent !text-xs !whitespace-normal max-w-full" data-testid="text-opening">Preparing for {info.openingYear} or later. No fixed date.</p>}
        </div>
      </section>
      {info.independence && (
        <section className="band">
          <div className="mx-auto max-w-[1320px] px-4 md:px-8 py-12 grid md:grid-cols-[200px_1fr] gap-6">
            <p className="kicker">Independence</p>
            <p className="font-serif text-xl md:text-2xl leading-snug max-w-3xl" data-testid="text-independence">{info.independence}</p>
          </div>
        </section>
      )}
      <section className="mx-auto max-w-[1320px] px-4 md:px-8 py-16 grid lg:grid-cols-2 gap-10">
        <NewsletterSignup />
        <div className="panel p-6 md:p-8 flex flex-col gap-4">
          <p className="kicker">Separate choice</p>
          <h2 className="font-display text-3xl">Register for future access</h2>
          <p className="text-muted-foreground">Choose a display name and create an account. A pseudonym is fine. Signing up needs no home address or proof. Membership review later asks for private, redacted evidence under the current eligibility policy; see <Link href="/membership" className="underline">membership</Link>.</p>
          <p className="text-muted-foreground">Your account stays pending while we finish the site and review registrations. Verifying your email doesn't approve membership. Even approved accounts wait until the community opens. Registration doesn't sign you up for email updates.</p>
          <div className="flex flex-wrap gap-2 mt-auto">
            <Link href="/account/register" className="btn btn-ink" data-testid="link-landing-register">Register for future access</Link>
            <Link href="/account/login" className="btn btn-outline" data-testid="link-landing-login">Sign in to check your account</Link>
          </div>
        </div>
      </section>
      <section className="mx-auto max-w-[1320px] px-4 md:px-8 pb-8">
        <p className="kicker mb-4">Read before choosing</p>
        <ul className="pl-index">
          {POLICY_ROUTES.map(([slug, label]) => <li key={slug}><Link href={`/${slug}`} className="link-u" data-testid={`link-policy-${slug}`}>{label}</Link>{!info.pages.some((p) => p.slug === slug) && <span className="hint ml-2" data-testid={`text-policy-pending-${slug}`}>in review</span>}</li>)}
        </ul>
      </section>
    </div>
  );
}

function NewsletterSignup() {
  const { run, pending } = useAct();
  const { info } = usePrelaunch();
  const [email, setEmail] = useState('');
  const [consent, setConsent] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const unavailable = info.newsletterConfirmation === 'unavailable';
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email)) { setMsg({ ok: false, text: 'Enter a valid email address.' }); return; }
    if (!consent) { setMsg({ ok: false, text: 'Check the box to confirm you want email updates.' }); return; }
    try { const r = await run('newsletter', undefined, { email, optIn: true }); setMsg({ ok: r.ok, text: r.message || (r.ok ? 'Your request has been received.' : "We couldn't save your request. Please try again.") }); if (r.ok) { setEmail(''); setConsent(false); } }
    catch (x) { setMsg({ ok: false, text: errMsg(x) || "We couldn't save your request. Please try again." }); }
  }
  return (
    <form onSubmit={submit} className="panel p-6 md:p-8 flex flex-col gap-4" noValidate>
      <p className="kicker">Email updates</p>
      <h2 className="font-display text-3xl">Get email updates</h2>
      <p className="text-muted-foreground">Hear when we're ready to open, what we're publishing, and what's coming up. New subscriptions need confirmation before updates begin. This doesn't create a site account. Unsubscribe whenever you want.</p>
      {unavailable && <Notice tone="warn"><span data-testid="text-newsletter-unavailable">Email confirmation is temporarily unavailable. You can still leave your address, but a new subscription won't start until it is confirmed.</span></Notice>}
      <div className="field"><label className="label" htmlFor="pl-nl">Email address</label>
        <input id="pl-nl" type="email" autoComplete="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="input-landing-newsletter" /></div>
      <label className="flex items-start gap-3 text-sm" htmlFor="pl-nl-consent">
        <input id="pl-nl-consent" type="checkbox" className="mt-1 h-4 w-4" checked={consent} onChange={(e) => setConsent(e.target.checked)} data-testid="checkbox-newsletter-consent" />
        <span>Yes, send me FutureSpeak.AI email updates.</span>
      </label>
      <div aria-live="polite">{msg && <Notice tone={msg.ok ? 'ok' : 'bad'}><span data-testid="text-newsletter-result">{msg.text}</span></Notice>}</div>
      <button className="btn btn-ink self-start" disabled={pending} data-testid="button-landing-newsletter">{pending ? 'Recording...' : 'Get email updates'}</button>
    </form>
  );
}

/* ---------------- Holding ---------------- */
export function Holding() {
  const { data: me } = useMe();
  const { info, contextMissing, refetch } = usePrelaunch();
  if (contextMissing) return <Page narrow><PageHead kicker="Access check unavailable" title="We could not confirm access" lede="The community stays closed until the server answers. Nothing private is shown in the meantime." /><button className="btn btn-outline" onClick={() => refetch()} data-testid="button-gate-retry"><RotateCw size={14} />Try again</button></Page>;
  if (!me?.authenticated) return <Landing />;
  const st = STATE_COPY[info.identityState] ?? STATE_COPY.guest;
  return (
    <Page narrow>
      <PageHead kicker="The community is not open yet" title={st.label} lede={st.body} />
      {info.openingYear && <p className="font-serif text-lg">Preparing to open in {info.openingYear}. Opening is a deliberate decision, not a calendar date.</p>}
      <div className="flex flex-wrap gap-2 mt-8">
        <Link href="/account" className="btn btn-ink" data-testid="link-holding-account">Your account</Link>
        {info.identityState === 'administrator_mfa' && <Link href="/account/security" className="btn btn-outline"><ShieldCheck size={15} />Verify two-factor</Link>}
        <Link href="/about" className="btn btn-ghost">About</Link>
      </div>
    </Page>
  );
}

/* ---------------- Policy pages ---------------- */
export function usePolicy(slug: string): PolicyPage | undefined {
  const { info } = usePrelaunch();
  return info.pages.find((p) => p.slug === slug);
}
export function PolicyRoute({ slug, fallback: Fallback }: { slug: string; fallback?: ComponentType }) {
  const { info, loading, configured, error, refetch } = usePrelaunch();
  const page = info.pages.find((p) => p.slug === slug);
  if (loading) return <Page narrow><div role="status" aria-busy="true" aria-label="Loading page" data-testid="policy-loading"><Skeleton lines={8} /></div></Page>;
  if (!page) {
    // Generic software copy is only for an installation without its own policy pages.
    if (Fallback && !configured && !error) return <Fallback />;
    if (error && !configured) return <Page narrow><ErrorState error={error} onRetry={() => refetch()} /></Page>;
    const label = POLICY_ROUTES.find(([s]) => s === slug)?.[1] ?? 'This page';
    return <Page narrow><PageHead kicker="In review" title={label} lede="This page is being reviewed and is not published yet. It will appear here once it has been approved." /><div data-testid="policy-pending"><Link href="/" className="btn btn-outline">Back to the home page</Link></div></Page>;
  }
  return (
    <Page narrow>
      <PageHead kicker={`Version ${page.version}${page.updatedAt ? ` · updated ${fmtDate(page.updatedAt)}` : ''}`} title={page.title} />
      {page.status && page.status !== 'published' && <div className="mb-6"><Notice tone="warn">Draft ({page.status}). Not yet reconciled for publication.</Notice></div>}
      <p className="meta -mt-6 mb-6" data-testid="text-policy-effective">{page.status === 'published' ? 'Published' : `Status: ${page.status || 'not stated'}`} · {page.effectiveAt ? `effective ${fmtDate(page.effectiveAt)}` : 'effective date not stated'}</p>
      {(slug === 'membership' || slug === 'privacy') && <EligibilitySummary />}
      <Body text={page.body} />
      <PolicyHistory current={page} />
      {slug === 'contact' && <div className="mt-12"><IntakeForm /></div>}
    </Page>
  );
}
function PolicyHistory({ current }: { current: PolicyPage }) {
  const list = (Array.isArray(current.history) ? current.history : []).filter((h): h is PolicyHistoryEntry => !!h && typeof h === 'object' && typeof h.version === 'number').sort((a, b) => b.version - a.version);
  const [open, setOpen] = useState<number | null>(null);
  if (list.length === 0) return <p className="hint mt-10" data-testid="text-policy-no-history">No earlier versions are listed.</p>;
  return (
    <section className="mt-12 rule-thin pt-6" aria-labelledby="policy-history-h" data-testid="section-policy-history">
      <h2 id="policy-history-h" className="font-display text-2xl mb-3">Version history</h2>
      <p className="hint mb-3">Status is shown as recorded. A draft is not approved and is not in effect.</p>
      <ul className="divide-y divide-border border-y border-border">{list.map((h) => (
        <li key={h.version} className="py-3" data-testid={`row-policy-version-${h.version}`}>
          <div className="flex flex-wrap items-center gap-2 justify-between">
            <span><span className="font-medium">Version {h.version}</span>{h.version === current.version && <span className="hint"> (shown above)</span>} <span className="meta">· {h.effectiveAt ? `effective ${fmtDate(h.effectiveAt)}` : 'effective date not stated'}</span></span>
            <span className="flex items-center gap-2">
              <span className={`chip ${h.status === 'published' ? 'chip-accent' : 'chip-warn'}`}>{h.status === 'published' ? 'Published' : h.status === 'draft' ? 'Draft, not approved' : h.status || 'Status not stated'}</span>
              <button type="button" className="btn btn-ghost btn-sm" aria-expanded={open === h.version} aria-controls={`policy-v-${h.version}`} onClick={() => setOpen(open === h.version ? null : h.version)} data-testid={`button-policy-version-${h.version}`}>{open === h.version ? 'Hide text' : 'Read text'}</button>
            </span>
          </div>
          {open === h.version && <div id={`policy-v-${h.version}`} className="mt-3 panel p-4"><p className="font-display text-lg mb-2">{h.title}</p><Body text={h.body || ''} /></div>}
        </li>
      ))}</ul>
    </section>
  );
}
export const policyPage = (slug: string, fallback?: ComponentType) => function P() { return <PolicyRoute slug={slug} fallback={fallback} />; };

/* ---------------- Private intake ---------------- */
const INTAKE = [['contact', 'General question'], ['tip', 'Tip'], ['correction', 'Correction'], ['accessibility', 'Accessibility barrier'], ['appeal', 'Appeal']] as const;
function IntakeForm() {
  const { run, pending } = useAct();
  const [f, setF] = useState({ type: 'contact', subject: '', body: '', email: '', website: '' });
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [err, setErr] = useState('');
  const [receipt, setReceipt] = useState<{ token: string; status: string } | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (f.subject.trim().length < 3 || f.body.trim().length < 10) { setErr('Add a subject and at least a sentence of explanation.'); return; }
    if (f.email && !/^\S+@\S+\.\S+$/.test(f.email)) { setErr('That email address does not look valid. It is optional.'); return; }
    setErr('');
    try {
      const r = await run('prelaunch-intake', undefined, { type: f.type, subject: f.subject.trim(), body: f.body.trim(), ...(f.email ? { email: f.email } : {}), website: f.website, idempotencyKey: key });
      if (!r.ok) { setErr(r.message || 'Not recorded. You can retry safely.'); return; }
      setReceipt({ token: String(r.data?.receiptToken ?? ''), status: String(r.data?.status ?? 'received') });
      setF({ type: 'contact', subject: '', body: '', email: '', website: '' }); setKey(crypto.randomUUID());
    } catch (x) { setErr(`${errMsg(x)} Retrying will not create a duplicate.`); }
  }
  return (
    <div className="grid gap-8">
      <section className="panel p-6" aria-labelledby="intake-h">
        <h2 id="intake-h" className="font-display text-2xl">Private intake</h2>
        <p className="hint mt-1 mb-4">Do not include passwords, codes, payment details, home addresses or another person's identifying information. Not an emergency service.</p>
        {receipt ? (
          <div className="space-y-3" data-testid="status-intake-receipt">
            <Notice tone="ok">Recorded by the installation with status "{receipt.status}". This is not confirmation that an editor has read it or that any email was sent.</Notice>
            <p className="text-sm">Keep this receipt to check status:</p>
            <code className="block font-mono text-sm break-all panel p-3" data-testid="text-receipt-token">{receipt.token}</code>
            <button className="btn btn-outline btn-sm" onClick={() => setReceipt(null)}>Send another</button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4" noValidate>
            <div className="field"><label className="label" htmlFor="in-type">Subject type</label>
              <select id="in-type" className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} data-testid="select-intake-type">{INTAKE.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
            <div className="field"><label className="label" htmlFor="in-subj">Subject</label><input id="in-subj" className="input" maxLength={200} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} data-testid="input-intake-subject" /></div>
            <div className="field"><label className="label" htmlFor="in-body">Details</label><textarea id="in-body" className="input" maxLength={8000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} data-testid="input-intake-body" /></div>
            <div className="field"><label className="label" htmlFor="in-email">Reply email (optional)</label><input id="in-email" type="email" className="input" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} data-testid="input-intake-email" /></div>
            <div aria-hidden="true" className="absolute -left-[9999px]"><label htmlFor="in-web">Website</label><input id="in-web" tabIndex={-1} autoComplete="off" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} /></div>
            {err && <Notice tone="bad">{err}</Notice>}
            <button className="btn btn-ink" disabled={pending} data-testid="button-intake-submit">{pending ? 'Recording...' : 'Record submission'}</button>
          </form>
        )}
      </section>
      <IntakeStatus />
    </div>
  );
}
function IntakeStatus() {
  const { run, pending } = useAct();
  const [token, setToken] = useState('');
  const [res, setRes] = useState<{ ok: boolean; data?: FlexibleData; message: string } | null>(null);
  return (
    <section className="panel p-6" aria-labelledby="status-h">
      <h2 id="status-h" className="font-display text-xl">Check a receipt</h2>
      <form className="flex flex-wrap gap-2 mt-3" onSubmit={async (e) => { e.preventDefault(); if (!token.trim()) return; try { const r = await run('prelaunch-intake-status', undefined, { receiptToken: token.trim() }); setRes(r); } catch (x) { setRes({ ok: false, message: errMsg(x) }); } }}>
        <label className="sr-only" htmlFor="rc">Receipt</label>
        <input id="rc" className="input flex-1 min-w-[200px] font-mono" value={token} onChange={(e) => setToken(e.target.value)} data-testid="input-receipt" />
        <button className="btn btn-outline" disabled={pending} data-testid="button-receipt-check">Check</button>
      </form>
      {res && (res.ok ? <div className="mt-3 space-y-2" data-testid="status-receipt"><p><span className="chip chip-accent">{String(res.data?.status ?? 'received')}</span></p>{res.data?.reply ? <p className="font-serif">{String(res.data.reply)}</p> : <p className="hint">No reply recorded.</p>}</div> : <div className="mt-3"><Notice tone="bad">{res.message || 'No matching receipt.'}</Notice></div>)}
    </section>
  );
}

/* ---------------- Account holding ---------------- */
export function AccountHolding() {
  const { data: me, isLoading } = useMe();
  const { info } = usePrelaunch();
  const { run, pending } = useAct();
  const qc = useQueryClient();
  const [, nav] = useLocation();
  const { toast } = useToast();
  const [prefs, setPrefs] = useState({ email: false, recognition: false });
  const [prefsReady, setPrefsReady] = useState(false);
  const serverPrefs = info.preferences;
  useEffect(() => { if (!prefsReady && serverPrefs) { setPrefs({ email: serverPrefs.email === true, recognition: serverPrefs.recognition === true }); setPrefsReady(true); } }, [serverPrefs, prefsReady]);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  useEffect(() => { if (me && !me.authenticated) nav('/account/login?returnTo=/account', { replace: true }); }, [me, nav]);
  if (isLoading || !me) return <Page narrow><Skeleton /></Page>;
  if (!me.authenticated) return null;
  const st = STATE_COPY[info.identityState] ?? STATE_COPY.guest;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try { const r = await run('prelaunch-preferences', undefined, prefs); toast({ title: r.ok ? r.message || 'Preferences saved' : 'Not saved', description: r.ok ? undefined : r.message, variant: r.ok ? undefined : 'destructive' }); }
    catch (x) { toast({ title: 'Not saved', description: errMsg(x), variant: 'destructive' }); }
  };
  async function signOut() {
    try { await authFetch('sign-out', {}); clearPendingDrafts(); await resetIdentity(qc); nav('/'); } catch (x) { toast({ title: 'Sign-out failed', description: errMsg(x), variant: 'destructive' }); }
  }
  return (
    <Page narrow>
      <PageHead kicker={`Signed in as ${me.name ?? ''}`} title="Your account" />
      <VerifyEmailNotice />
      <section className="panel p-6 mb-8" data-testid="status-identity">
        <p className="kicker mb-2">Status</p>
        <h2 className="font-display text-2xl">{st.label}</h2>
        <p className="text-muted-foreground mt-1">{st.body}</p>
        {me.emailVerified === false && <p className="hint mt-3">Email verification and approval are separate. Verify from the security page when mail is available.</p>}
        <div className="mt-4"><LiveRequirements /></div>
      </section>
      <form onSubmit={save} className="panel p-6 mb-8 space-y-4">
        <h2 className="font-display text-xl">Limited preferences</h2>
        <label className="flex gap-3 items-start"><input type="checkbox" className="mt-1" checked={prefs.email} onChange={(e) => setPrefs({ ...prefs, email: e.target.checked })} data-testid="checkbox-pref-email" /><span><strong>Account email</strong><span className="block hint">Service messages about your account and access. Separate from the newsletter.</span></span></label>
        <label className="flex gap-3 items-start"><input type="checkbox" className="mt-1" checked={prefs.recognition} onChange={(e) => setPrefs({ ...prefs, recognition: e.target.checked })} data-testid="checkbox-pref-recognition" /><span><strong>Public recognition</strong><span className="block hint">Optional and revocable. Never tied to payment.</span></span></label>
        {!prefsReady && <p className="hint">Current preferences have not loaded; saving will set exactly what is shown.</p>}
        <button className="btn btn-ink btn-sm" disabled={pending} data-testid="button-save-prefs">Save preferences</button>
      </form>
      <section className="panel p-6 mb-8">
        <h2 className="font-display text-xl">Newsletter</h2>
        {info.newsletterStatus && <p className="meta mt-1" data-testid="text-newsletter-status">Current status: {info.newsletterStatus}</p>}
        <p className="text-muted-foreground mt-1 mb-3">Withdraw email-update permission for your verified address. This does not close your account.</p>
        <button className="btn btn-outline btn-sm" onClick={() => setWithdrawOpen(true)} data-testid="button-newsletter-withdraw">Withdraw newsletter permission</button>
      </section>
      <div className="flex flex-wrap gap-2">
        <Link href="/account/security" className="btn btn-outline"><ShieldCheck size={15} />Security and two-factor</Link>
        <button className="btn btn-ghost" onClick={signOut} data-testid="button-holding-signout"><LogOut size={15} />Sign out</button>
      </div>
      <ConfirmDialog open={withdrawOpen} onOpenChange={setWithdrawOpen} title="Withdraw newsletter permission?" body="Queued and retried newsletter messages to your verified address are suppressed. Your account is unaffected." confirmLabel="Withdraw"
        onConfirm={async () => { const r = await run('prelaunch-newsletter-withdraw'); if (!r.ok) throw new Error(r.message); toast({ title: r.message || 'Permission withdrawn' }); }} />
    </Page>
  );
}

/* ---------------- Directory ---------------- */
type Entry = { id: string; office: string; jurisdiction: string; category: string; responsibilities: string; occupant: string; status: string; officialUrl: string; contact: string; serviceUrl: string; meetingUrl: string; sources: string[]; lastVerifiedAt?: string; version: number; sourceSnapshotDate: string; asOf: string; occupancyStatus: string; applicability: string; termEnds: string; history: Record<string, unknown>[] };
const toEntry = (x: Record<string, unknown>): Entry => ({
  id: String(x.id ?? ''), office: String(x.office ?? ''), jurisdiction: String(x.jurisdiction ?? ''), category: String(x.category ?? 'elected'), responsibilities: String(x.responsibilities ?? ''),
  occupant: String(x.occupant ?? ''), status: String(x.status ?? 'provisional'), officialUrl: String(x.officialUrl ?? ''), contact: String(x.contact ?? ''), serviceUrl: String(x.serviceUrl ?? ''),
  meetingUrl: String(x.meetingUrl ?? ''), sources: Array.isArray(x.sources) ? x.sources.map(String) : [], lastVerifiedAt: x.lastVerifiedAt ? String(x.lastVerifiedAt) : undefined, version: Number(x.version ?? 0),
  sourceSnapshotDate: String(x.sourceSnapshotDate ?? ''), asOf: String(x.asOf ?? ''), occupancyStatus: String(x.occupancyStatus ?? ''), applicability: String(x.applicability ?? ''), termEnds: String(x.termEnds ?? ''),
  history: [x.history, x.corrections, x.sourceReviews].flatMap((h) => Array.isArray(h) ? h.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object') : []),
});
const dt = (v: string) => (v && fmtDate(v)) || v;
const CATS: [string, string][] = [['elected', 'Elected offices'], ['appointed', 'Appointed boards and services'], ['court', 'Courts']];
const safeUrl = (u: string) => /^https?:\/\//i.test(u) ? u : '';

function useDirectory() {
  const { run } = useAct();
  return useQuery({ queryKey: ['prelaunch-directory'], queryFn: async () => { const r = await run('prelaunch-directory'); if (!r.ok) throw new Error(r.message || 'Directory unavailable'); return (Array.isArray(r.data?.items) ? r.data.items as Record<string, unknown>[] : []).map(toEntry); }, refetchOnWindowFocus: true });
}

export function Directory() {
  const q = useDirectory();
  const { admin } = usePrelaunch();
  const [cat, setCat] = useState('elected');
  const [term, setTerm] = useState('');
  const [edit, setEdit] = useState<Entry | null>(null);
  const items = useMemo(() => (q.data ?? []).filter((e) => e.category === cat && (!term || `${e.office} ${e.occupant} ${e.jurisdiction}`.toLowerCase().includes(term.toLowerCase()))), [q.data, cat, term]);
  if (edit) return <Page narrow><DirectoryEditor entry={edit} onClose={() => { setEdit(null); q.refetch(); }} /></Page>;
  return (
    <Page>
      <PageHead kicker="Civic directory" title="Who holds which office" lede="Start with the responsibility, not the name. A mailing address does not prove your district; confirm it with the official lookup linked on each office." />
      <div className="flex flex-wrap gap-2 items-end mb-6">
        <div role="group" aria-label="Category" className="flex gap-1 border-b border-border">
          {CATS.map(([v, l]) => <button key={v} aria-pressed={cat === v} onClick={() => setCat(v)} className={`px-4 py-2 text-sm -mb-px border-b-2 ${cat === v ? 'border-primary text-primary font-semibold' : 'border-transparent text-muted-foreground'}`} data-testid={`button-cat-${v}`}>{l}</button>)}
        </div>
        <label className="sr-only" htmlFor="dir-q">Filter</label>
        <input id="dir-q" type="search" className="input !w-auto ml-auto" placeholder="Filter offices" value={term} onChange={(e) => setTerm(e.target.value)} data-testid="input-directory-filter" />
      </div>
      {q.isLoading ? <Skeleton lines={8} /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : items.length === 0 ? <Empty title="No records here yet" body={term ? 'Nothing matches that filter.' : 'Records appear only after they are imported from dated official sources.'} /> : (
        <ul className="pl-dir">
          {items.map((e) => (
            <li key={e.id} className="py-6 grid md:grid-cols-[1.2fr_1fr] gap-4" data-testid={`row-office-${e.id}`}>
              <div>
                <div className="flex flex-wrap gap-2 items-center"><span className={`chip ${e.status === 'verified' ? 'chip-accent' : e.status === 'needs_review' ? 'chip-bad' : 'chip-warn'}`}>{e.status.replace('_', ' ')}</span><span className="meta">{e.jurisdiction}</span></div>
                <h2 className="font-display text-2xl mt-2">{e.office}</h2>
                <p className="font-serif text-lg mt-1">{e.occupant || <span className="italic text-muted-foreground">Occupant not verified</span>}</p>
                {e.responsibilities && <p className="text-muted-foreground mt-2 text-sm">{e.responsibilities}</p>}
                {e.status !== 'verified' && <p className="hint mt-2">{e.status === 'needs_review' ? 'Needs review. Do not rely on this record.' : 'Provisional. Taken from a dated source snapshot; not verified as current.'}</p>}
                <dl className="meta mt-2 grid grid-cols-[auto_1fr] gap-x-3">
                  {e.occupancyStatus && <><dt>Occupancy</dt><dd>{e.occupancyStatus.replace(/_/g, ' ')}</dd></>}
                  {e.asOf && <><dt>As of</dt><dd>{dt(e.asOf)}</dd></>}
                  {e.termEnds && <><dt>Term ends</dt><dd>{dt(e.termEnds)}</dd></>}
                  {e.applicability && <><dt>Applies</dt><dd>{e.applicability}</dd></>}
                  {e.sourceSnapshotDate && <><dt>Source snapshot</dt><dd>{dt(e.sourceSnapshotDate)}</dd></>}
                  <dt>Verified</dt><dd>{e.lastVerifiedAt ? fmtDate(e.lastVerifiedAt) : 'not yet'} · v{e.version}</dd>
                </dl>
                {e.history.length > 0 && <details className="mt-2 text-sm"><summary className="cursor-pointer text-primary">Review and correction history ({e.history.length})</summary><ul className="mt-1 space-y-1">{e.history.map((h, i) => <li key={i} className="meta">{dt(String(h.at ?? h.createdAt ?? h.reviewedAt ?? ''))} · {String(h.type ?? h.action ?? 'review')}{h.note || h.summary ? ` · ${String(h.note ?? h.summary)}` : ''}{h.actorName ? ` · ${String(h.actorName)}` : ''}</li>)}</ul></details>}
              </div>
              <div className="text-sm space-y-1.5">
                {[[e.officialUrl, e.category === 'court' ? 'Court office, records and procedures' : 'Official office page'], [e.serviceUrl, 'Constituent services'], [e.meetingUrl, 'Meetings and agendas']].map(([u, l]) => safeUrl(u) ? <a key={l} href={u} target="_blank" rel="noopener noreferrer" className="flex gap-1.5 items-center underline"><ExternalLink size={13} />{l}</a> : null)}
                {e.contact && <p className="text-muted-foreground">{e.contact}</p>}
                {e.sources.length > 0 && <details><summary className="cursor-pointer text-primary">{e.sources.length} source{e.sources.length > 1 ? 's' : ''}</summary><ul className="mt-1 space-y-1">{e.sources.map((s) => <li key={s}>{safeUrl(s) ? <a href={s} target="_blank" rel="noopener noreferrer" className="underline break-all">{s}</a> : s}</li>)}</ul></details>}
                {admin && <button className="btn btn-outline btn-sm mt-2" onClick={() => setEdit(e)} data-testid={`button-edit-office-${e.id}`}>Edit record</button>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

function DirectoryEditor({ entry, onClose }: { entry: Entry; onClose: () => void }) {
  const { run, pending } = useAct();
  const { toast } = useToast();
  const [f, setF] = useState({ ...entry, sourcesText: entry.sources.join('\n'), verifiedNow: false });
  const [err, setErr] = useState('');
  const tf = (k: keyof Entry, label: string, area = false) => (
    <div className="field"><label className="label" htmlFor={`de-${k}`}>{label}</label>
      {area ? <textarea id={`de-${k}`} className="input" value={String(f[k] ?? '')} onChange={(e) => setF({ ...f, [k]: e.target.value })} /> : <input id={`de-${k}`} className="input" value={String(f[k] ?? '')} onChange={(e) => setF({ ...f, [k]: e.target.value })} data-testid={`input-dir-${k}`} />}</div>
  );
  async function save(e: FormEvent) {
    e.preventDefault();
    const sources = f.sourcesText.split('\n').map((s) => s.trim()).filter(Boolean);
    if (f.status === 'verified' && !sources.length) { setErr('A verified record needs at least one authoritative source.'); return; }
    try {
      const r = await run('prelaunch-directory-save', entry.id, { office: f.office, jurisdiction: f.jurisdiction, category: f.category, responsibilities: f.responsibilities, occupant: f.occupant, status: f.status, officialUrl: f.officialUrl, contact: f.contact, serviceUrl: f.serviceUrl, meetingUrl: f.meetingUrl, sources, occupancyStatus: f.occupancyStatus, applicability: f.applicability, asOf: f.asOf, termEnds: f.termEnds, sourceSnapshotDate: f.sourceSnapshotDate, ...(f.verifiedNow ? { lastVerifiedAt: new Date().toISOString() } : {}), version: entry.version });
      if (!r.ok) { setErr(r.message || 'Not saved'); return; }
      toast({ title: r.message || 'Record saved' }); onClose();
    } catch (x) { setErr(errMsg(x)); }
  }
  return (
    <form onSubmit={save} className="space-y-4">
      <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Back to directory</button>
      <h1 className="font-display text-3xl">Edit office record</h1>
      {tf('office', 'Office')}{tf('jurisdiction', 'Jurisdiction / district')}
      <div className="grid sm:grid-cols-2 gap-4">
        <div className="field"><label className="label" htmlFor="de-cat">Category</label><select id="de-cat" className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
        <div className="field"><label className="label" htmlFor="de-st">Status</label><select id="de-st" className="input" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="provisional">provisional</option><option value="verified">verified</option><option value="needs_review">needs review</option></select></div>
      </div>
      {tf('occupant', 'Occupant or vacancy (current service only)')}
      <div className="grid sm:grid-cols-2 gap-4">{tf('occupancyStatus', 'Occupancy status (e.g. serving, vacant, unknown)')}{tf('applicability', 'Applicability (district/coverage note)')}{tf('asOf', 'As of (YYYY-MM-DD)')}{tf('termEnds', 'Term ends (YYYY-MM-DD, blank if unknown)')}{tf('sourceSnapshotDate', 'Source snapshot date (YYYY-MM-DD)')}</div>{tf('responsibilities', 'Responsibilities', true)}
      {tf('officialUrl', 'Official office URL')}{tf('contact', 'Public office contact')}{tf('serviceUrl', 'Constituent service URL')}{tf('meetingUrl', 'Meeting / agenda URL')}
      <div className="field"><label className="label" htmlFor="de-src">Sources (one URL per line)</label><textarea id="de-src" className="input" value={f.sourcesText} onChange={(e) => setF({ ...f, sourcesText: e.target.value })} /></div>
      <label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={f.verifiedNow} onChange={(e) => setF({ ...f, verifiedNow: e.target.checked })} />I rechecked the primary sources just now (sets last verified)</label>
      {err && <Notice tone="bad">{err}</Notice>}
      <button className="btn btn-ink" disabled={pending} data-testid="button-dir-save">{pending ? 'Saving...' : 'Save record'}</button>
    </form>
  );
}

/* ---------------- Civic guides ---------------- */
export function CivicGuides() {
  const { info, loading, error, refetch, admin } = usePrelaunch();
  const guides = info.pages.filter((p) => p.slug.startsWith('civic') || (p.slug.includes('guide') && p.slug !== 'guidelines') || p.slug.startsWith('source-research-') || ['electronic-town-hall', 'elections-2027', 'elections-2028'].includes(p.slug));
  const [open, setOpen] = useState('');
  const cur = guides.find((g) => g.slug === open);
  return (
    <Page narrow>
      <PageHead kicker={admin ? "Private editorial preview" : "Civic guides"} title="How local institutions work" lede={admin ? "Research drafts are visible only to an administrator whose current session passed two-factor verification. They are not a certified ballot or a public announcement." : "Practical, sourced explainers. Starting points, not legal advice."} />
      {loading ? <div role="status" aria-busy="true"><Skeleton lines={6} /></div> : error ? <ErrorState error={error} onRetry={() => refetch()} /> : cur ? <><button className="btn btn-ghost btn-sm mb-4" onClick={() => setOpen('')}>All guides</button><h2 className="font-display text-3xl mb-6">{cur.title}</h2>{cur.status !== 'published' && <div className="mb-5"><Notice tone="warn">Private draft. Sources, date labels, jurisdiction and privacy still require review before publication.</Notice></div>}<Body text={cur.body} /></> : guides.length === 0 ? <Empty title="No guides published yet" /> : (
        <ul className="pl-dir">{guides.map((g) => <li key={g.slug} className="py-5"><button className="text-left" onClick={() => setOpen(g.slug)} data-testid={`button-guide-${g.slug}`}><span className="font-display text-2xl hover:text-primary">{g.title}</span><span className="block meta mt-1">v{g.version}{g.updatedAt ? ` · ${fmtDate(g.updatedAt)}` : ''}{g.status !== 'published' ? ' · private draft' : ''}</span></button></li>)}</ul>
      )}
    </Page>
  );
}

/* ---------------- Admin readiness ---------------- */
type Row = Record<string, unknown>;
const rows = (d: FlexibleData | undefined, k: string): Row[] => Array.isArray(d?.[k]) ? (d![k] as Row[]) : [];
const READY_TONE: Record<string, string> = { passed: 'chip-accent', verified: 'chip-accent', failing: 'chip-bad', blocked: 'chip-bad', not_tested: 'chip-warn' };

export function PrelaunchAdmin() {
  const { admin, isOwner, info, loading } = usePrelaunch();
  const { data: me } = useMe();
  const { run } = useAct();
  const q = useQuery({ queryKey: ['prelaunch-admin'], enabled: admin, queryFn: async () => { const r = await run('prelaunch-admin'); if (!r.ok) throw new Error(r.message || 'Unavailable'); return r.data ?? {}; }, refetchInterval: 20_000 });
  if (loading || !me) return <Page><Skeleton /></Page>;
  if (!admin) return <Page narrow><Empty title="Administrators with verified two-factor only" body="This session does not have current administrator authorization with two-factor proof."><Link href="/account/security" className="btn btn-outline btn-sm mt-2">Verify this session</Link></Empty></Page>;
  const d = q.data;
  return (
    <Page>
      <PageHead kicker="Prelaunch operations" title="Readiness and access" lede="Evidence, not optimism. Anything without recorded evidence is not tested.">
        <button className="btn btn-outline btn-sm" onClick={() => q.refetch()} data-testid="button-admin-refresh"><RotateCw size={14} />Refresh</button>
      </PageHead>
      {q.isLoading ? <Skeleton lines={10} /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <div className="space-y-12">
          <AccessControl closed={info.closed} isOwner={isOwner} version={(d?.launch as Row | undefined)?.version} />
          <Runtime d={d} />
          <Section title="Readiness">
            {rows(d, 'readiness').length === 0 ? <p className="hint">No readiness items reported by the server.</p> : (
              <div className="panel overflow-x-auto"><table className="w-full text-sm"><thead><tr className="text-left border-b border-border"><th className="p-3">Item</th><th className="p-3">Status</th><th className="p-3 hidden md:table-cell">Evidence</th><th className="p-3">Next action</th></tr></thead>
                <tbody>{rows(d, 'readiness').map((r) => { const st = String(r.status ?? 'not_tested'); return (
                  <tr key={String(r.id)} className="border-b border-border last:border-0 align-top" data-testid={`row-ready-${String(r.id)}`}><td className="p-3 font-medium">{String(r.title ?? r.id)}</td><td className="p-3"><span className={`chip ${READY_TONE[st] ?? 'chip-warn'}`}>{st.replace('_', ' ')}</span></td><td className="p-3 hidden md:table-cell meta">{r.evidenceAt ? `${fmtDate(String(r.evidenceAt), 'MMM d, yyyy HH:mm')}` : 'none'}{r.testedVersion ? ` · ${String(r.testedVersion).slice(0, 12)}` : ''}</td><td className="p-3">{String(r.nextAction ?? '')}</td></tr>); })}</tbody></table></div>
            )}
          </Section>
          <Members items={rows(d, 'members')} />
          <Section title="Newsletter consent">
            <div className="grid grid-cols-3 gap-3 max-w-lg">{['pending', 'confirmed', 'withdrawn'].map((k) => <div key={k} className="panel p-4"><p className="kicker">{k}</p><p className="font-display text-3xl" data-testid={`text-nl-${k}`}>{String((d?.newsletter as Row | undefined)?.[k] ?? 0)}</p></div>)}</div>
          </Section>
          <Policies items={rows(d, 'policies')} />
          <Intake items={rows(d, 'intake')} />
          <Section title="Directory"><p className="text-sm">{Array.isArray((d?.directory as Row | undefined)?.items) ? `${((d?.directory as Row).items as unknown[]).length} records` : String((d?.directory as Row | undefined)?.count ?? '')} <Link href="/directory" className="underline">Open and edit the directory</Link></p></Section>
          <Section title="Town hall and election research">
            {rows(d, 'research').length === 0 ? <p className="hint">No reviewed civic research packet is installed in this runtime.</p> : rows(d, 'research').map((item) => {
              const packet = item.data && typeof item.data === 'object' ? item.data as Row : {};
              const cycles = Array.isArray(packet.electionRows) ? packet.electionRows as Row[] : [];
              return <div key={String(item.id)} className="panel p-5 space-y-3" data-testid="panel-private-townhall-research">
                <div className="flex flex-wrap items-center gap-2"><span className="chip chip-warn">{String(item.status ?? 'private draft').replaceAll('_', ' ')}</span><span className="meta">v{String(item.version ?? packet.version ?? '?')} · checked {String(packet.checkedAt ?? 'not recorded')}</span></div>
                <p className="text-sm">Official participation is {String((packet.privacy as Row | undefined)?.officialParticipation ?? 'not established')}. No outbound messages were sent. Questions and attachments stay private until reviewed and approved.</p>
                <ul className="text-sm space-y-2">{cycles.map((cycle) => <li key={String(cycle.year)}><strong>{String(cycle.year)} tracker:</strong> {cycle.seats === null ? 'coverage remains under research' : `${String(cycle.seats)} identified seats`}; {String(cycle.certainty).replaceAll('_', ' ')}; candidates {String(cycle.candidateFilings ?? 'not verified')}{Array.isArray(cycle.deadlineConflict) ? `; filing-date conflict: ${(cycle.deadlineConflict as unknown[]).join(' vs ')}` : ''}{Array.isArray(cycle.unresolved) ? `; unresolved: ${(cycle.unresolved as unknown[]).join(', ')}` : ''}.</li>)}</ul>
                <p className="text-sm"><Link href="/civic-guides" className="underline" data-testid="link-private-civic-preview">Review town hall and election drafts</Link>. Nothing here is a verified test or a public ballot.</p>
              </div>;
            })}
          </Section>
          <Section title="Audit">
            {rows(d, 'audit').length === 0 ? <p className="hint">No audit events.</p> : <ul className="divide-y divide-border text-sm">{rows(d, 'audit').slice(0, 40).map((a, i) => <li key={String(a.id ?? i)} className="py-2 flex flex-wrap justify-between gap-2"><span>{String(a.action ?? a.type ?? '')} <span className="meta">{String(a.actorName ?? a.actor ?? '')}</span></span><span className="meta">{ago(String(a.createdAt ?? a.at ?? ''))}</span></li>)}</ul>}
          </Section>
        </div>
      )}
    </Page>
  );
}
function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section><h2 className="font-display text-2xl rule pt-3 mb-4">{title}</h2>{children}</section>;
}

function AccessControl({ closed, isOwner, version }: { closed: boolean; isOwner: boolean; version: unknown }) {
  const hasVersion = typeof version === 'number';
  const { run } = useAct();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const phrase = closed ? 'OPEN COMMUNITY' : 'RECLOSE COMMUNITY';
  return (
    <section className={`panel p-6 ${closed ? '' : 'border-accent'}`}>
      <div className="flex flex-wrap gap-4 justify-between items-center">
        <div><p className="kicker">Community access</p><p className="font-display text-3xl flex gap-2 items-center" data-testid="text-access-state">{closed && <Lock size={22} />}{closed ? 'Closed' : 'Open'}</p><p className="hint mt-1">No date opens the site automatically. Both actions are audited and apply to existing sessions.</p></div>
        {isOwner && !hasVersion ? <p className="hint max-w-xs">Access version unavailable. Refresh before changing access.</p> : isOwner ? <button className={`btn ${closed ? 'btn-ink' : 'btn-danger'}`} onClick={() => setOpen(true)} data-testid="button-access-toggle">{closed ? 'Open the community' : 'Reclose the community'}</button> : <p className="hint max-w-xs">Only the owner, with two-factor verified in this session, can open or reclose.</p>}
      </div>
      <ConfirmDialog open={open} onOpenChange={setOpen} typed={phrase} confirmLabel={closed ? 'Open' : 'Reclose'} title={closed ? 'Open the community?' : 'Reclose the community?'} body={closed ? 'Approved members gain access immediately. Check readiness first.' : 'Every non-administrator session returns to the holding state.'}
        onConfirm={async () => { const r = await run('prelaunch-access', undefined, { state: closed ? 'open' : 'closed', version: version as number, confirmation: phrase }); if (!r.ok) throw new Error(r.message); await qc.invalidateQueries(); toast({ title: r.message || 'Access updated' }); }} />
    </section>
  );
}

function Members({ items }: { items: Row[] }) {
  const { run, pending } = useAct();
  const qc = useQueryClient();
  const { toast } = useToast();
  const set = async (id: string, approval: string) => { try { const r = await run('prelaunch-membership', id, { approval }); toast({ title: r.ok ? r.message || `Marked ${approval}` : 'Not updated', description: r.ok ? undefined : r.message, variant: r.ok ? undefined : 'destructive' }); qc.invalidateQueries({ queryKey: ['prelaunch-admin'] }); } catch (x) { toast({ title: 'Not updated', description: errMsg(x), variant: 'destructive' }); } };
  const [picked, setPicked] = useState<string[]>([]);
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<{ ok: boolean; text: string } | null>(null);
  const toggle = (id: string) => { setBulkResult(null); setPicked((p) => p.includes(id) ? p.filter((x) => x !== id) : p.length >= 50 ? p : [...p, id]); };
  async function bulkApprove() {
    if (bulkBusy || picked.length === 0 || picked.length > 50) return;
    setBulkBusy(true); setBulkResult(null);
    try {
      const r = await run('prelaunch-membership-bulk', undefined, { ids: picked });
      if (!r.ok) { setBulkResult({ ok: false, text: `${r.message || 'The batch was rejected.'} No accounts were changed.` }); return; }
      setBulkResult({ ok: true, text: `${r.message || `${picked.length} approved.`} The community stays closed; approved members still wait for opening.` });
      setPicked([]); setConfirmBulk(false);
      await qc.invalidateQueries({ queryKey: ['prelaunch-admin'] });
    } catch (x) { setBulkResult({ ok: false, text: `${errMsg(x)} No accounts were changed.` }); }
    finally { setBulkBusy(false); }
  }
  return (
    <Section title="Membership requests">
      <p className="hint mb-3">Approval requires current-policy eligibility accepted in the <Link href="/admin/eligibility" className="underline" data-testid="link-admin-eligibility">eligibility review workspace</Link>.</p>
      <div className="panel p-3 mb-3 flex flex-wrap items-center gap-3" aria-label="Bulk approval">
        <span className="meta" data-testid="text-bulk-count">{picked.length} selected (max 50)</span>
        {picked.length > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setPicked([]); setConfirmBulk(false); }} data-testid="button-bulk-clear">Clear selection</button>}
        {!confirmBulk ? <button type="button" className="btn btn-outline btn-sm" disabled={picked.length === 0 || bulkBusy} onClick={() => setConfirmBulk(true)} data-testid="button-bulk-approve">Approve selected…</button>
          : <span className="flex flex-wrap items-center gap-2"><span className="text-sm">Approve {picked.length} account{picked.length === 1 ? '' : 's'}? Every one must have a verified email and accepted participation and residency, or the whole batch is rejected.</span><button type="button" className="btn btn-ink btn-sm" disabled={bulkBusy} onClick={bulkApprove} data-testid="button-bulk-confirm">{bulkBusy ? 'Approving…' : 'Confirm approval'}</button><button type="button" className="btn btn-ghost btn-sm" disabled={bulkBusy} onClick={() => setConfirmBulk(false)}>Cancel</button></span>}
        <p className="hint w-full">Approval does not open the community. Each member is audited individually.</p>
        <div className="w-full" aria-live="polite">{bulkResult && <Notice tone={bulkResult.ok ? 'ok' : 'bad'}>{bulkResult.text}</Notice>}</div>
      </div>
      {items.length === 0 ? <p className="hint">No registrations yet.</p> : <ul className="divide-y divide-border">{items.map((m) => { const id = String(m.id); const a = String(m.approval ?? 'pending'); return (
        <li key={id} className="py-3 flex flex-wrap gap-3 justify-between items-center" data-testid={`row-member-${id}`}>
          <div className="flex items-start gap-3"><input type="checkbox" className="mt-1.5 h-4 w-4" checked={picked.includes(id)} disabled={a === 'approved' || (!picked.includes(id) && picked.length >= 50)} onChange={() => toggle(id)} aria-label={`Select ${String(m.name ?? 'member')} for bulk approval`} data-testid={`checkbox-member-${id}`} /><div><p className="font-medium">{String(m.name ?? '')}</p><p className="meta">{m.emailVerified ? 'email verified' : 'email not verified'} · <span>{a}</span></p></div></div>
          <div className="flex gap-1">{(['approved', 'pending', 'denied'] as const).map((s) => <button key={s} className={`btn btn-sm ${a === s ? 'btn-on' : 'btn-ghost'}`} disabled={pending || a === s} onClick={() => set(id, s)} data-testid={`button-member-${s}-${id}`}>{s === 'approved' ? 'Approve' : s === 'pending' ? 'Pending' : 'Deny'}</button>)}</div>
        </li>); })}</ul>}
    </Section>
  );
}

function Policies({ items }: { items: Row[] }) {
  const { run, pending } = useAct();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [ed, setEd] = useState<{ slug: string; title: string; body: string; version: number; status?: string } | null>(null);
  return (
    <Section title="Policies and pages">
      {ed ? (
        <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); try { const r = await run('prelaunch-policy-save', ed.slug, { title: ed.title, body: ed.body, version: ed.version, status: ed.status || 'draft' }); if (!r.ok) throw new Error(r.message); toast({ title: r.message || 'Saved' }); setEd(null); qc.invalidateQueries(); } catch (x) { toast({ title: 'Not saved', description: errMsg(x), variant: 'destructive' }); } }}>
          <p className="meta">/{ed.slug} · v{ed.version}</p>
          <div className="field"><label className="label" htmlFor="pe-status">Publication status</label><select id="pe-status" className="input" value={ed.status || 'draft'} onChange={e=>setEd({...ed,status:e.target.value})}><option value="draft">Private editable draft</option><option value="published">Approved information page</option></select><p className="meta">Publishing civic material does not bypass a closed community. Check factual and policy accuracy before approving.</p></div>
          <div className="field"><label className="label" htmlFor="pe-t">Title</label><input id="pe-t" className="input" value={ed.title} onChange={(e) => setEd({ ...ed, title: e.target.value })} /></div>
          <div className="field"><label className="label" htmlFor="pe-b">Body (markdown)</label><textarea id="pe-b" className="input font-mono text-sm min-h-[360px]" value={ed.body} onChange={(e) => setEd({ ...ed, body: e.target.value })} /></div>
          <div className="flex gap-2"><button className="btn btn-ink btn-sm" disabled={pending} data-testid="button-policy-save">Save</button><button type="button" className="btn btn-ghost btn-sm" onClick={() => setEd(null)}>Cancel</button></div>
        </form>
      ) : items.length === 0 ? <p className="hint">No policy documents imported.</p> : (
        <ul className="divide-y divide-border">{items.map((p) => <li key={String(p.slug)} className="py-2 flex justify-between gap-2 items-center"><span><span className="font-medium">{String(p.title)}</span> <span className="meta">/{String(p.slug)} · v{String(p.version ?? 0)} · {String(p.status ?? '')}</span></span><button className="btn btn-outline btn-sm" onClick={() => setEd({ slug: String(p.slug), title: String(p.title ?? ''), body: String(p.body ?? ''), version: Number(p.version ?? 0), status: p.status === 'published' ? 'published' : 'draft' })} data-testid={`button-policy-edit-${String(p.slug)}`}>Edit</button></li>)}</ul>
      )}
    </Section>
  );
}

function Intake({ items }: { items: Row[] }) {
  const { run, pending } = useAct();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [sel, setSel] = useState<{ id: string; status: string; reply: string; version: number } | null>(null);
  return (
    <Section title="Private intake">
      {items.length === 0 ? <p className="hint">No submissions recorded.</p> : <ul className="divide-y divide-border">{items.map((r) => { const id = String(r.id); return (
        <li key={id} className="py-3" data-testid={`row-intake-${id}`}>
          <div className="flex flex-wrap justify-between gap-2"><p><span className="chip mr-2">{String(r.type ?? '')}</span><span className="font-medium">{String(r.subject ?? '')}</span></p><span className="meta">{String(r.status ?? '')} · {ago(String(r.createdAt ?? ''))}</span></div>
          <p className="font-serif text-muted-foreground mt-1 whitespace-pre-wrap">{String(r.body ?? '')}</p>
          {sel?.id === id ? (
            <form className="mt-3 space-y-2" onSubmit={async (e) => { e.preventDefault(); try { const x = await run('prelaunch-intake-update', id, { status: sel.status, reply: sel.reply, version: sel.version }); if (!x.ok) throw new Error(x.message); toast({ title: x.message || 'Updated' }); setSel(null); qc.invalidateQueries({ queryKey: ['prelaunch-admin'] }); } catch (y) { toast({ title: 'Not updated', description: errMsg(y), variant: 'destructive' }); } }}>
              <select className="input !w-auto" aria-label="Status" value={sel.status} onChange={(e) => setSel({ ...sel, status: e.target.value })}><option value="received">received</option><option value="reviewing">reviewing</option><option value="resolved">resolved</option></select>
              <textarea className="input" aria-label="Reply visible to submitter" value={sel.reply} onChange={(e) => setSel({ ...sel, reply: e.target.value })} />
              <div className="flex gap-2"><button className="btn btn-ink btn-sm" disabled={pending}>Save</button><button type="button" className="btn btn-ghost btn-sm" onClick={() => setSel(null)}>Cancel</button></div>
            </form>
          ) : <button className="btn btn-ghost btn-sm mt-2" onClick={() => setSel({ id, status: String(r.status ?? 'received'), reply: String(r.reply ?? ''), version: Number(r.version ?? 0) })} data-testid={`button-intake-edit-${id}`}>Update status</button>}
        </li>); })}</ul>}
    </Section>
  );
}

function Runtime({ d }: { d: FlexibleData | undefined }) {
  const w = (d?.worker ?? (d?.runtime as Row | undefined)?.worker) as Row | undefined;
  const rt = d?.runtime as Row | undefined;
  const env = rt?.environment ? String(rt.environment) : '';
  const db = rt?.database as Row | string | undefined;
  const dbText = typeof db === 'string' ? db : db ? String(db.scope ?? db.name ?? '') : '';
  const at = (v: unknown) => v ? `${fmtDate(String(v), 'MMM d, yyyy HH:mm')} (${ago(String(v))})` : 'none recorded';
  return (
    <Section title="Runtime evidence">
      <div className="flex flex-wrap gap-2 mb-3"><span className={`chip ${env === 'production' ? 'chip-ink' : 'chip-warn'}`} data-testid="text-runtime-env">{env ? (env === 'production' ? 'Production runtime' : `Local / ${env} runtime`) : 'Runtime environment not reported'}</span>{dbText && <span className="chip max-w-full shrink !whitespace-normal [overflow-wrap:anywhere]" data-testid="text-runtime-db">Database scope: {dbText}</span>}</div>
      <dl className="grid sm:grid-cols-3 gap-3 text-sm">
        <div className="panel p-4"><dt className="kicker">Worker last tick</dt><dd className="mt-1" data-testid="text-worker-tick">{at(w?.lastTickAt)}</dd></div>
        <div className="panel p-4"><dt className="kicker">Last success</dt><dd className="mt-1" data-testid="text-worker-success">{at(w?.lastSuccessAt)}</dd></div>
        <div className="panel p-4"><dt className="kicker">Arrangement</dt><dd className="mt-1" data-testid="text-worker-arrangement">{w?.arrangement ? String(w.arrangement) : 'not reported'}</dd></div>
      </dl>
      <p className="hint mt-2">Evidence from this runtime only. Local results do not verify the production deployment.</p>
    </Section>
  );
}
