import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, KeyRound, Download, Trash2, Monitor, Bookmark, Bell } from 'lucide-react';
import { useCreateRecord, useListRecords, getListRecordsQueryKey, getGetWorkspaceQueryKey, type ContentRecord } from '@workspace/api-client-react';
import { Page, PageHead, Skeleton, ErrorState, Empty, Notice, Mark } from '@/components/shell';
import { ImageField, ConfirmDialog, useWorkspace, Toggle } from '@/components/parts';
import { LinkedAccounts } from '@/components/linked-accounts';
import { mfaState, useReadonly, errStatus, resetIdentity, clearPendingDrafts, PASSWORD_MIN, useRestricted, authFetch, errMsg, qp, safeReturn, useMe, useSite, useAct, useCapitalLabel, str, fmtDate, ago, integration, downloadFile, recordHref, FALLBACK_NAME } from '@/lib/fs';
import { useToast } from '@/hooks/use-toast';
import { ContributionsDesk, listLocalRecoveries, recoveryHref, type LocalRecovery } from '@/components/contributions';
import { ContentInventory, FileLibrary, InsightsView } from '@/components/creator';
import { usePrelaunch } from '@/lib/prelaunch';
import { VerifyEmailNotice } from '@/components/verify-email-notice';
import { LiveRequirements } from '@/pages/eligibility-applicant';
import { PoliticalCapitalSummaryView, type PoliticalCapitalEntry } from '@/components/civic-views';
import { ReadonlyFields } from '@/components/readonly';

function AuthFrame({ title, lede, children }: { title: string; lede?: string; children: ReactNode }) {
  const { data: site } = useSite();
  return (
    <div className="min-h-[80dvh] grid lg:grid-cols-[1fr_1.1fr]">
      <div className="band hidden lg:flex flex-col justify-between p-12 relative overflow-hidden">
        <svg viewBox="0 0 400 400" className="absolute -right-24 -bottom-24 w-[520px] opacity-40" aria-hidden="true">
          {Array.from({ length: 7 }).map((_, i) => <path key={i} d={`M${40 + i * 30} 400c0-${150 - i * 12} ${100 - i * 8}-${240 - i * 20} ${250 - i * 22}-${240 - i * 20}`} stroke={i % 2 ? 'hsl(var(--accent))' : 'hsl(var(--primary))'} strokeWidth="2" fill="none" />)}
        </svg>
        <Mark size={44} />
        <div className="relative">
          <p className="kicker mb-4">Read / Discuss / Organize</p>
          <p className="font-display text-5xl leading-[1.05] max-w-md">{site?.tagline || 'Read closely. Argue in good faith. Show up.'}</p>
          <p className="meta mt-6">{site?.name || FALLBACK_NAME}</p>
        </div>
      </div>
      <div className="flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-[420px] rise">
          <h1 className="font-display text-4xl font-semibold">{title}</h1>
          {lede && <p className="font-serif text-lg text-muted-foreground mt-2">{lede}</p>}
          <div className="mt-8">{children}</div>
        </div>
      </div>
    </div>
  );
}

function F({ id, label, type = 'text', value, onChange, error, autoComplete, hint }: { id: string; label: string; type?: string; value: string; onChange: (v: string) => void; error?: string; autoComplete?: string; hint?: string }) {
  return (
    <div className="field">
      <label className="label" htmlFor={id}>{label}</label>
      <input id={id} type={type} className="input" value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} aria-describedby={error ? `${id}-e` : undefined} autoComplete={autoComplete} data-testid={`input-${id}`} />
      {hint && !error && <p className="hint">{hint}</p>}
      {error && <p id={`${id}-e`} className="err" role="alert">{error}</p>}
    </div>
  );
}

function Social({ returnTo }: { returnTo: string }) {
  const { data: site } = useSite();
  const [err, setErr] = useState('');
  if (!site?.providers?.length) return null;
  return (
    <div className="mt-6">
      <div className="flex items-center gap-3 my-4"><div className="rule-thin flex-1" /><span className="meta">or</span><div className="rule-thin flex-1" /></div>
      <div className="grid gap-2">
        {site.providers.map((p) => (
          <button key={p} className="btn btn-outline capitalize" data-testid={`button-social-${p}`} onClick={async () => {
            try { const r = await authFetch<{ url?: string }>('sign-in/social', { provider: p, callbackURL: window.location.origin + returnTo }); if (r.url) window.location.href = r.url; }
            catch (e) { setErr(errMsg(e)); }
          }}>Continue with {p}</button>
        ))}
      </div>
      {err && <p className="err mt-2">{err}</p>}
    </div>
  );
}

export function Login() {
  const returnTo = safeReturn(qp('returnTo'));
  const [, nav] = useLocation();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const { info } = usePrelaunch();
  const [f, setF] = useState({ email: '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (me?.authenticated) nav(returnTo, { replace: true }); }, [me?.authenticated, nav, returnTo]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!f.email || !f.password) { setErr('Email and password are required.'); return; }
    setBusy(true); setErr('');
    try {
      const r = await authFetch<{ twoFactorRedirect?: boolean }>('sign-in/email', f);
      if (r?.twoFactorRedirect) { nav(`/account/two-factor?returnTo=${encodeURIComponent(returnTo)}`); return; }
      await resetIdentity(qc);
      nav(returnTo);
    } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
  }
  return (
    <AuthFrame title="Sign in" lede="Pick up where you left off. Any draft you started is waiting.">
      {qp('registered') === '1' && <div className="mb-6 space-y-2" data-testid="status-registered">
        <Notice tone="info">We received your request. Registration doesn't grant site access or subscribe you to email updates.</Notice>
        <Notice tone={info.newsletterConfirmation === 'available' ? 'info' : 'warn'}>{info.newsletterConfirmation === 'available' ? "Email verification is available. Check your inbox; this page can't confirm delivery." : "Email verification is unavailable right now. You can sign in to check an existing account; the community remains closed."}</Notice>
      </div>}
      <form onSubmit={submit} className="space-y-4" noValidate>
        <F id="email" label="Email" type="email" autoComplete="email" value={f.email} onChange={(v) => setF({ ...f, email: v })} />
        <F id="password" label="Password" type="password" autoComplete="current-password" value={f.password} onChange={(v) => setF({ ...f, password: v })} />
        {err && <Notice tone="bad">{err}</Notice>}
        <button className="btn btn-ink w-full h-11" disabled={busy} data-testid="button-login">{busy ? 'Signing in...' : 'Sign in'}</button>
      </form>
      <Social returnTo={returnTo} />
      <div className="mt-6 flex justify-between text-sm">
        <Link href="/account/recover" className="underline">Forgot password</Link>
        <Link href={`/account/register?returnTo=${encodeURIComponent(returnTo)}`} className="underline font-medium">Create an account</Link>
      </div>
    </AuthFrame>
  );
}

export function Register() {
  const { closed } = usePrelaunch();
  const returnTo = safeReturn(qp('returnTo'));
  const [, nav] = useLocation();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', email: '', password: '' });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const er: Record<string, string> = {};
    if (f.name.trim().length < 2) er.name = 'Enter the name you want shown with your posts.';
    if (!/^\S+@\S+\.\S+$/.test(f.email)) er.email = 'Enter a valid email address.';
    if (f.password.length < PASSWORD_MIN) er.password = `Use at least ${PASSWORD_MIN} characters.`;
    setErrs(er);
    if (Object.keys(er).length) return;
    setBusy(true);
    try {
      await authFetch('sign-up/email', { name: f.name.trim(), email: f.email, password: f.password });
      await resetIdentity(qc);
      nav(`/account/login?registered=1&returnTo=${encodeURIComponent(returnTo)}`);
    } catch (x) { setErrs({ form: errMsg(x) }); } finally { setBusy(false); }
  }
  return (
    <AuthFrame title={closed ? "Register for future access" : "Join the conversation"} lede={closed ? "Choose a display name and create an account. A pseudonym is fine; signing up needs no home address or proof. Membership review follows the operator's current published policy." : "One account to read, reply, RSVP and pitch in."}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <F id="name" label="Display name" autoComplete="name" value={f.name} onChange={(v) => setF({ ...f, name: v })} error={errs.name} />
        <F id="email" label="Email" type="email" autoComplete="email" value={f.email} onChange={(v) => setF({ ...f, email: v })} error={errs.email} />
        <F id="password" label="Password" type="password" autoComplete="new-password" value={f.password} onChange={(v) => setF({ ...f, password: v })} error={errs.password} hint={`At least ${PASSWORD_MIN} characters. A passphrase works well.`} />
        {errs.form && <Notice tone="bad">{errs.form}</Notice>}
        <button className="btn btn-ink w-full h-11" disabled={busy} data-testid="button-register">{busy ? 'Creating account...' : 'Create account'}</button>
        <p className="hint">Registration doesn't subscribe you to email updates. Verifying your email doesn't approve membership or open the community. By continuing you agree to the <Link href="/guidelines" className="underline">guidelines</Link> and <Link href="/privacy" className="underline">privacy notice</Link>.</p>
      </form>
      <Social returnTo={returnTo} />
      <div className="mt-8"><LiveRequirements /></div>
      <p className="mt-6 text-sm">Already a member? <Link href={`/account/login?returnTo=${encodeURIComponent(returnTo)}`} className="underline font-medium">Sign in</Link></p>
    </AuthFrame>
  );
}

export function Recover() {
  const { info } = usePrelaunch();
  const [email, setEmail] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <AuthFrame title="Recover access" lede="We'll email a reset link if an account exists.">
      {info.newsletterConfirmation !== 'available' ? (
        <Notice tone="warn">Email recovery is unavailable right now. Please try again later.</Notice>
      ) : msg?.ok ? <Notice tone="ok">{msg.text}</Notice> : (
        <form className="space-y-4" onSubmit={async (e) => {
          e.preventDefault();
          if (!/^\S+@\S+\.\S+$/.test(email)) { setMsg({ ok: false, text: 'Enter a valid email address.' }); return; }
          setBusy(true);
          try { await authFetch('request-password-reset', { email, redirectTo: window.location.origin + '/account/reset' }); setMsg({ ok: true, text: 'If that address has an account, a password-reset email was requested. Delivery has not been confirmed. Check your inbox, or retry later.' }); }
          catch (x) { setMsg({ ok: false, text: errMsg(x) }); } finally { setBusy(false); }
        }}>
          <F id="email" label="Email" type="email" value={email} onChange={setEmail} />
          {msg && !msg.ok && <Notice tone="bad">{msg.text}</Notice>}
          <button className="btn btn-ink w-full" disabled={busy} data-testid="button-recover">{busy ? 'Sending...' : 'Send reset link'}</button>
        </form>
      )}
      <p className="mt-6 text-sm"><Link href="/account/login" className="underline">Back to sign in</Link></p>
    </AuthFrame>
  );
}

export function Reset() {
  const token = qp('token') ?? '';
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <AuthFrame title="Choose a new password">
      {!token ? <Notice tone="bad">This reset link is missing its token or has expired. <Link href="/account/recover" className="underline">Request a new one.</Link></Notice> : msg?.ok ? (
        <div className="space-y-4"><Notice tone="ok">{msg.text}</Notice><Link href="/account/login" className="btn btn-ink">Sign in</Link></div>
      ) : (
        <form className="space-y-4" onSubmit={async (e) => {
          e.preventDefault();
          if (pw.length < PASSWORD_MIN) { setMsg({ ok: false, text: `Use at least ${PASSWORD_MIN} characters.` }); return; }
          if (pw !== pw2) { setMsg({ ok: false, text: 'Passwords do not match.' }); return; }
          setBusy(true);
          try { await authFetch('reset-password', { newPassword: pw, token }); setMsg({ ok: true, text: 'Password updated. Sign in with your new password.' }); }
          catch (x) { setMsg({ ok: false, text: errMsg(x) }); } finally { setBusy(false); }
        }}>
          <F id="pw" label="New password" type="password" autoComplete="new-password" value={pw} onChange={setPw} />
          <F id="pw2" label="Confirm password" type="password" autoComplete="new-password" value={pw2} onChange={setPw2} />
          {msg && <Notice tone="bad">{msg.text}</Notice>}
          <button className="btn btn-ink w-full" disabled={busy} data-testid="button-reset">{busy ? 'Saving...' : 'Set password'}</button>
        </form>
      )}
    </AuthFrame>
  );
}

export function TwoFactor() {
  const returnTo = safeReturn(qp('returnTo'));
  const [, nav] = useLocation();
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [backup, setBackup] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <AuthFrame title="Two-step check" lede={backup ? 'Enter one of your saved backup codes.' : 'Enter the 6-digit code from your authenticator app.'}>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault();
        if (!code.trim()) { setErr('Enter a code.'); return; }
        setBusy(true); setErr('');
        try { await authFetch(backup ? 'two-factor/verify-backup-code' : 'two-factor/verify-totp', { code: code.trim() }); await resetIdentity(qc); nav(returnTo); }
        catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
      }}>
        <div className="field">
          <label className="label" htmlFor="code">{backup ? 'Backup code' : 'Authentication code'}</label>
          <input id="code" className="input font-mono text-2xl tracking-[0.4em] text-center" inputMode={backup ? 'text' : 'numeric'} autoComplete="one-time-code" maxLength={backup ? 24 : 6} value={code} onChange={(e) => setCode(e.target.value)} autoFocus aria-invalid={!!err} data-testid="input-2fa-code" />
        </div>
        {err && <Notice tone="bad">{err}</Notice>}
        <button className="btn btn-ink w-full" disabled={busy} data-testid="button-verify-2fa">{busy ? 'Verifying...' : 'Verify'}</button>
      </form>
      <button className="btn btn-ghost btn-sm mt-4" onClick={() => { setBackup(!backup); setCode(''); setErr(''); }}>{backup ? 'Use authenticator app instead' : 'Use a backup code'}</button>
    </AuthFrame>
  );
}

/* ----------------------- signed-in area ----------------------- */
function RequireAuth({ children }: { children: ReactNode }) {
  const { data: me, isLoading, error, refetch } = useMe();
  const [, nav] = useLocation();
  useEffect(() => {
    if (me && !me.authenticated) nav(`/account/login?returnTo=${encodeURIComponent(window.location.pathname)}`, { replace: true });
  }, [me, nav]);
  if (isLoading) return <Page narrow><Skeleton /></Page>;
  if (error) return <Page narrow><ErrorState error={error} onRetry={() => refetch()} /></Page>;
  if (!me?.authenticated) return null;
  return <>{children}</>;
}

const ACCOUNT_TABS = [['/account', 'Overview'], ['/account/contributions', 'Write'], ['/account/content', 'My content'], ['/account/files', 'My files'], ['/account/insights', 'My insights'], ['/account/profile', 'Edit profile'], ['/account/security', 'Security']] as const;
function AccountShell({ children, title }: { children: ReactNode; title: string }) {
  const [loc] = useLocation();
  const { data: me } = useMe();
  return (
    <RequireAuth>
      <Page>
        <PageHead kicker={me?.name ? `Signed in as ${me.name}` : 'Account'} title={title} />
        <nav aria-label="Account" className="flex gap-1 -mt-6 mb-10 border-b border-border overflow-x-auto">
          {me?.id && <Link href={`/people/${me.id}`} className="px-4 py-2.5 text-sm whitespace-nowrap -mb-px border-b-2 border-transparent text-muted-foreground hover:text-foreground order-last" data-testid="link-account-public-profile">My profile</Link>}
          <Link href="/preview" className="px-4 py-2.5 text-sm whitespace-nowrap -mb-px border-b-2 border-transparent text-muted-foreground hover:text-foreground order-last" data-testid="link-account-preview">Read-only preview</Link>
          {ACCOUNT_TABS.map(([h, l]) => <Link key={h} href={h} data-testid={`link-account-tab-${l.toLowerCase().replace(/ /g, '-')}`} aria-current={loc === h ? 'page' : undefined} className={`px-4 py-2.5 text-sm whitespace-nowrap -mb-px border-b-2 ${loc === h ? 'border-primary text-primary font-semibold' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>{l}</Link>)}
        </nav>
        {me && me.emailVerified === false && <VerifyEmailNotice />}
        {children}
      </Page>
    </RequireAuth>
  );
}

function CommitmentRow({ c }: { c: Record<string, unknown> }) {
  const { run, pending } = useAct();
  const { toast } = useToast();
  const data = (c.data && typeof c.data === 'object' ? c.data : c) as Record<string, unknown>;
  const href = recordHref({ kind: String(c.kind), id: String(c.recordId), data: data as never, parent: typeof c.parent === 'string' ? c.parent : undefined });
  const st = String(c.status ?? '');
  const [cc, setCc] = useState(false);
  const go = async (a: string, v?: Record<string, unknown>) => { try { const r = await run(a, String(c.recordId), v, 'task'); toast({ title: r.message || 'Updated' }); } catch (e) { toast({ title: 'Could not update', description: errMsg(e), variant: 'destructive' }); } };
  return (
    <li className="py-3 flex flex-wrap justify-between gap-3 items-center">
      <div>{href !== '#' ? <Link href={href} className="font-display text-lg hover:text-primary">{String(c.title ?? 'Commitment')}</Link> : <span className="font-display text-lg">{String(c.title ?? 'Commitment')}</span>}
        <span className="block meta">{String(c.kind)}{href === '#' ? ' · no public page' : ''}</span></div>
      <div className="flex gap-2 items-center">
        <span className={`chip ${st === 'event_cancelled' || st === 'cancelled' ? 'chip-bad' : st === 'assigned' || st === 'waitlisted' || st === 'submitted' ? 'chip-warn' : 'chip-accent'}`}>{st === 'event_cancelled' ? 'event cancelled' : st.replace(/_/g, ' ')}</span>
        {c.kind === 'task' && st === 'assigned' && <><label className="flex gap-1 items-center text-xs"><input type="checkbox" checked={cc} onChange={(e) => setCc(e.target.checked)} />Email OK</label><button className="btn btn-ink btn-sm" disabled={pending} onClick={() => go('claim-task', { consent: cc })}>Accept</button><button className="btn btn-outline btn-sm" disabled={pending} onClick={() => go('release-task')}>Decline</button></>}
        {c.kind === 'task' && (st === 'claimed' || st === 'submitted') && <button className="btn btn-ghost btn-sm" disabled={pending} onClick={() => go('release-task')}>Release</button>}
      </div>
    </li>
  );
}

const NOTE_TYPE: Record<string, string> = { issues: 'Issue update', replies: 'Reply or follow update', events: 'Event update', tasks: 'Task update', 'political-capital': 'Private account notice' };
function Inbox({ items, unreadCount }: { items: Record<string, unknown>[]; unreadCount?: number }) {
  const capLabel = useCapitalLabel();
  const { run, pending } = useAct();
  const { toast } = useToast();
  const unread = typeof unreadCount === 'number' ? unreadCount : items.filter((n) => !n.readAt).length;
  const readAll = async () => { try { const r = await run('read-all-notifications'); toast({ title: r.ok ? (r.message || 'Inbox marked read') : 'Not updated', description: r.ok ? undefined : r.message, variant: r.ok ? undefined : 'destructive' }); } catch (e) { toast({ title: 'Not updated', description: errMsg(e), variant: 'destructive' }); } };
  const read = async (id: string) => { try { const r = await run('read-notification', id); if (!r.ok) toast({ title: 'Not updated', description: r.message, variant: 'destructive' }); } catch (e) { toast({ title: 'Not updated', description: errMsg(e), variant: 'destructive' }); } };
  return (
    <section aria-labelledby="inbox-h">
      <div className="flex justify-between items-baseline rule pt-3 mb-3"><h2 id="inbox-h" className="font-display text-2xl">Inbox</h2><span className="flex gap-3 items-center"><span className="meta" aria-live="polite" data-testid="text-unread-count">{unread} unread</span>{unread > 0 && <button className="btn btn-ghost btn-sm" disabled={pending} onClick={readAll} data-testid="button-read-all">Mark all read</button>}</span></div>
       {items.length === 0 ? <p className="font-serif italic text-muted-foreground">No notifications. Replies, event changes, task updates, and private {capLabel} updates appear here.</p> : (
        <ul className="divide-y divide-border">{items.map((n) => {
          const id = String(n.id); const destination = recordHref({ id: String(n.recordId), kind: String(n.kind),parent:n.parent?String(n.parent):undefined, data: (n.data ?? {}) as never });const href=n.type==="replies"&&destination!=="#"?`${destination}#discussion`:destination;
          return (
            <li key={id} className={`py-3 flex flex-wrap justify-between gap-3 items-center ${n.readAt ? 'opacity-70' : ''}`}>
              <div>
                <p className="meta">{NOTE_TYPE[String(n.type)] ?? 'Update'} · {ago(String(n.createdAt))}{!n.readAt && <span className="chip chip-accent ml-2">new</span>}</p>
                {href !== '#' ? <Link href={href} onClick={() => { if (!n.readAt) read(id); }} className="font-display text-lg hover:text-primary">{String(n.title || 'View')}</Link> : <span className="font-display text-lg">{String(n.title || 'Update')}</span>}
              </div>
              {!n.readAt && <button className="btn btn-ghost btn-sm" disabled={pending} onClick={() => read(id)} data-testid={`button-read-${id}`}>Mark read</button>}
            </li>
          );
        })}</ul>
      )}
    </section>
  );
}

const RECOGNITION_EVENTS = new Set(['helpful-answer', 'accepted-source', 'volunteer-confirmed']);
const KIND_NAME: Record<string, string> = { article: 'Story', topic: 'Discussion', issue: 'Issue', initiative: 'Initiative', event: 'Event', comment: 'Comment' };

function Drafts({ drafts }: { drafts: Record<string, unknown>[] }) {
  const { run, pending } = useAct();
  const qc = useQueryClient();
  const { toast } = useToast();
  if (drafts.length === 0) return null;
  return (
    <section aria-labelledby="drafts-h">
      <div className="flex justify-between items-baseline rule pt-3 mb-3"><h2 id="drafts-h" className="font-display text-2xl">Unfinished drafts</h2><span className="meta">private to you</span></div>
      <ul className="divide-y divide-border">{drafts.map((d) => {
        const key = String(d.key); const rid = String(d.recordId ?? ''); const kind = String(d.kind ?? 'comment');
        const href = kind === 'article' ? `/news/${rid}` : rid ? `/community/${rid}#discussion` : '#';
        return (
          <li key={key} className="py-3 flex flex-wrap justify-between gap-3 items-start" data-testid={`row-draft-${key}`}>
            <div className="min-w-0 flex-1">
              <p className="meta">{kind === 'comment' ? 'Reply draft' : 'Article draft'} · saved {ago(String(d.updatedAt ?? ''))}</p>
              {d.title ? <p className="font-display text-lg">{String(d.title)}</p> : null}
              <p className="font-serif text-muted-foreground line-clamp-2">{String(d.body ?? '')}</p>
            </div>
            <div className="flex gap-2">
              {href !== '#' && <Link href={href} className="btn btn-outline btn-sm" data-testid={`link-resume-draft-${key}`}>Resume</Link>}
              <button className="btn btn-ghost btn-sm" disabled={pending} data-testid={`button-delete-draft-${key}`} onClick={async () => { try { const r = await run('delete-draft', key, { version: typeof d.version === 'number' ? d.version : undefined }); toast({ title: r.ok ? 'Draft deleted' : 'Not deleted', description: r.ok ? undefined : r.message, variant: r.ok ? undefined : 'destructive' }); } catch (e) { qc.invalidateQueries({ queryKey: getGetWorkspaceQueryKey() }); toast({ title: 'Not deleted', description: errStatus(e) === 409 ? 'This draft was updated in another window, so it was kept. The list has been refreshed; check the newer text before deleting.' : errMsg(e), variant: 'destructive' }); } }}>Delete</button>
            </div>
          </li>
        );
      })}</ul>
      <p className="hint mt-2">Reply drafts restore automatically when you return to the discussion. They are deleted once the reply posts.</p>
    </section>
  );
}

function Followed({ items }: { items: ContentRecord[] }) {
  const issues = items.filter((r) => r.kind === 'issue');
  const threads = items.filter((r) => r.kind !== 'issue');
  return (
    <section aria-labelledby="follow-h">
      <h2 id="follow-h" className="font-display text-2xl rule pt-3 mb-3">Following</h2>
      {items.length === 0 ? <p className="font-serif italic text-muted-foreground">Follow an issue or a discussion to get its updates in your inbox. <Link href="/issues" className="underline">Browse issues.</Link></p> : (
        <div className="space-y-6">
          {[['Issues', issues], ['Discussions and stories', threads]].map(([label, list]) => (list as ContentRecord[]).length > 0 && (
            <div key={label as string}>
              <p className="kicker mb-1">{label as string}</p>
              <ul className="divide-y divide-border">{(list as ContentRecord[]).map((r) => (
                <li key={r.id} className="py-3 flex flex-wrap justify-between gap-3 items-center" data-testid={`row-followed-${r.id}`}>
                  <div className="min-w-0"><Link href={`${recordHref(r)}${r.kind === 'topic' ? '#discussion' : ''}`} className="font-display text-lg hover:text-primary">{r.title}</Link><span className="block meta">{KIND_NAME[r.kind] ?? r.kind} · updated {ago(r.updatedAt)}{typeof r.replyCount === 'number' ? ` · ${r.replyCount} responses` : ''}</span></div>
                  <Toggle id={r.id} action="follow" label="Follow" onLabel="Unfollow" icon={Bell} kind={r.kind} />
                </li>
              ))}</ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function OwnershipOffers({ offers }: { offers: Record<string, unknown>[] }) {
  const { run } = useAct();
  const qc = useQueryClient();
  const [, nav] = useLocation();
  const { toast } = useToast();
  const [accept, setAccept] = useState('');
  const [decline, setDecline] = useState('');
  const [cancel, setCancel] = useState('');
  const { data: me } = useMe();
  const live = offers.filter((o) => !o.expiresAt || new Date(String(o.expiresAt)).getTime() > Date.now());
  if (live.length === 0) return null;
  const m = mfaState(me);
  return (
    <section aria-labelledby="own-h" className="panel p-5 border-primary/40">
      <h2 id="own-h" className="font-display text-2xl mb-3">Site ownership</h2>
      <ul className="space-y-4">{live.map((o) => {
        const id = String(o.id); const incoming = o.direction === 'incoming';
        return (
          <li key={id}>
            <p>{incoming ? <><strong>{String(o.fromName ?? 'The owner')}</strong> offered you ownership of this site.</> : 'You offered ownership to another member.'} <span className="meta">Expires {fmtDate(String(o.expiresAt ?? ''), 'MMM d, h:mm a')}</span></p>
            {incoming ? (
              <>
                <p className="hint mt-1">Accepting makes you owner. The current owner becomes an administrator. You must have verified two-factor in this session.</p>
                {!m.verified && <p className="text-sm mt-1"><Link href="/account/security" className="underline">Verify two-factor for this session</Link> before accepting.</p>}
                <div className="flex gap-2 mt-2"><button className="btn btn-ink btn-sm" disabled={!m.verified} onClick={() => setAccept(id)} data-testid={`button-accept-ownership-${id}`}>Accept</button><button className="btn btn-outline btn-sm" onClick={() => setDecline(id)}>Decline</button></div>
              </>
            ) : <button className="btn btn-outline btn-sm mt-2" onClick={() => setCancel(id)} data-testid={`button-cancel-ownership-${id}`}>Cancel offer</button>}
          </li>
        );
      })}</ul>
      <ConfirmDialog open={!!accept} onOpenChange={(o) => { if (!o) setAccept(''); }} title="Accept site ownership?" body="You become the owner with full control. The current owner becomes an administrator. This is logged." typed="ACCEPT OWNERSHIP" confirmLabel="Accept ownership"
        onConfirm={async () => { const r = await run('accept-ownership', accept, { confirmation: 'ACCEPT OWNERSHIP' }); if (!r.ok) throw new Error(r.message); await resetIdentity(qc); toast({ title: r.message || 'You are now the owner' }); nav('/admin'); }} />
      <ConfirmDialog open={!!decline} onOpenChange={(o) => { if (!o) setDecline(''); }} title="Decline ownership?" body="The offer is withdrawn. The owner can send a new one later." confirmLabel="Decline"
        onConfirm={async () => { const r = await run('cancel-ownership', decline); if (!r.ok) throw new Error(r.message); toast({ title: r.message || 'Declined' }); }} />
      <ConfirmDialog open={!!cancel} onOpenChange={(o) => { if (!o) setCancel(''); }} title="Cancel ownership offer?" body="The recipient will no longer be able to accept." confirmLabel="Cancel offer"
        onConfirm={async () => { const r = await run('cancel-ownership', cancel); if (!r.ok) throw new Error(r.message); toast({ title: r.message || 'Offer cancelled' }); }} />
    </section>
  );
}

function SafetyList({ interactions }: { interactions: Record<string, unknown>[] }) {
  const { run, pending } = useAct();
  const { toast } = useToast();
  const rows = interactions.filter((i) => i.type === 'mute' || i.type === 'block');
  return (
    <section className="panel p-5">
      <h2 className="kicker mb-3">Muted and blocked</h2>
      {rows.length === 0 ? <p className="hint">Nothing muted or blocked. Use Mute thread or Block on any discussion.</p> : (
        <ul className="space-y-2">{rows.map((i) => {
          const id = String(i.recordId); const t = String(i.type);
          return <li key={t + id} className="flex justify-between gap-2 items-center text-sm"><span><span className="chip mr-2">{t === 'mute' ? 'muted thread' : 'blocked'}</span>{t === 'block' ? <Link href={`/people/${id}`} className="underline">{String(i.title ?? i.name ?? 'Member')}</Link> : <Link href={`/community/${id}`} className="underline">{String(i.title ?? 'Thread')}</Link>}</span>
            <button className="btn btn-ghost btn-sm" disabled={pending} onClick={async () => { try { const r = await run(t, id, { enabled: false }); toast({ title: r.message || 'Removed' }); } catch (e) { toast({ title: 'Failed', description: errMsg(e), variant: 'destructive' }); } }}>{t === 'mute' ? 'Unmute' : 'Unblock'}</button></li>;
        })}</ul>
      )}
    </section>
  );
}

function Contributions() {
  const { data: me } = useMe();
  const [local, setLocal] = useState<LocalRecovery[]>([]);
  useEffect(() => { setLocal(me?.authenticated ? listLocalRecoveries(me.id) : []); }, [me?.authenticated, me?.id]);
  return (
    <section aria-labelledby="contrib-sum-h" data-testid="section-contributions-summary">
      <div className="flex flex-wrap justify-between items-baseline gap-3 rule pt-3 mb-3">
        <h2 id="contrib-sum-h" className="font-display text-2xl">Contributions</h2>
        <Link href="/account/contributions?new=1" className="btn btn-outline btn-sm" data-testid="button-new-contribution">New contribution</Link>
      </div>
      {local.length > 0 && (
        <ul className="divide-y divide-border mb-3" data-testid="list-contrib-local">
          {local.map((r) => (
            <li key={r.id} className="py-3 flex flex-wrap justify-between gap-3 items-center" data-testid={`row-contrib-local-${r.id}`}>
              <div className="min-w-0">
                <p className="meta"><span className="chip chip-warn mr-2">Unsaved on this browser</span>{r.id === 'new' ? 'New story, never saved' : 'Changes not yet saved'}{r.savedAt ? ` · typed ${ago(r.savedAt)}` : ''}</p>
                <p className="font-display text-lg mt-1">{r.title || '(untitled)'}</p>
              </div>
              <Link href={recoveryHref(r.id)} className="btn btn-outline btn-sm" data-testid={`link-contrib-local-resume-${r.id}`}>Resume</Link>
            </li>
          ))}
        </ul>
      )}
      {local.length > 0 && <p className="hint mb-2">These copies exist only in this browser and have not been saved to your account. Resume to review and save them.</p>}
      <p className="font-serif text-muted-foreground">Pitch a story or write an explainer. Drafts stay private; editors review submissions before anything is published. <Link href="/account/contributions" className="underline" data-testid="link-contributions-desk">Open your contributions</Link></p>
    </section>
  );
}

export function MyContentPage() {
  return <AccountShell title="My content"><ContentInventory /></AccountShell>;
}
export function MyFilesPage() {
  return <AccountShell title="My files"><FileLibrary scope="mine" /></AccountShell>;
}
export function MyInsightsPage() {
  return <AccountShell title="My insights"><InsightsView /></AccountShell>;
}

export function ContributionsPage() {
  return <AccountShell title="Contributions"><ContributionsDesk /></AccountShell>;
}

export function Dashboard() {
  const { data: me } = useMe();
  const { data: siteInfo } = useSite();
  const ws = useWorkspace(!!me?.authenticated);
  const counts = ws.data?.counts ?? {};
  const { run: runPoliticalCapital } = useAct();
  const capitalQueries = useQueryClient();
  const { toast: capitalToast } = useToast();
  const rewardLabel = (siteInfo as unknown as { politicalCapitalLabel?: string } | undefined)?.politicalCapitalLabel || 'Political capital';
  const hiddenKey = me?.id ? `futurespeak:hidden-political-capital:${me.id}` : '';
  const [capitalHidden, setCapitalHidden] = useState(false);
  useEffect(() => {
    if (!hiddenKey) return;
    try { setCapitalHidden(window.localStorage.getItem(hiddenKey) === '1'); } catch { setCapitalHidden(false); }
  }, [hiddenKey]);
  const capital = (ws.data as unknown as { politicalCapital?: {
    total: number;
    entries: PoliticalCapitalEntry[];
    contributions: import('@/components/political-capital-view').PoliticalCapitalContribution[];
    appeals: import('@/components/political-capital-view').PoliticalCapitalAppeal[];
    badges: string[];
    badgeProgress: { name: string; earned: number; required: number }[];
    civicAllowance: { weeklyCap: number; earned: number; remaining: number; timezone: string; weekStart?: string };
    voteHistory?: import('@/components/political-capital-view').PoliticalCapitalVote[];
  } | null } | undefined)?.politicalCapital;
  return (
    <AccountShell title="Your desk">
      <div className="mb-8 flex flex-wrap gap-3 items-center"><Link href="/account/eligibility" className="btn btn-outline btn-sm" data-testid="link-dashboard-eligibility">Eligibility evidence</Link><span className="hint">Private, voluntary membership review status.</span></div>
      {ws.isLoading ? <Skeleton lines={6} /> : ws.error ? <ErrorState error={ws.error} onRetry={() => ws.refetch()} /> : ws.data && (
        <div className="grid lg:grid-cols-[1.4fr_1fr] gap-12">
          <div className="space-y-12">
            {Object.keys(counts).length > 0 && (
              <dl className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-border border border-border rounded-md overflow-hidden">
                {Object.entries(counts).map(([k, v]) => <div key={k} className="bg-card p-4"><dt className="meta capitalize">{k.replace(/([A-Z])/g, ' $1')}</dt><dd className="font-display text-3xl mt-1">{String(v)}</dd></div>)}
              </dl>
            )}
            <OwnershipOffers offers={((ws.data as unknown as { ownershipOffers?: Record<string, unknown>[] }).ownershipOffers) ?? []} />
            <Inbox items={((ws.data as unknown as { notifications?: Record<string, unknown>[] }).notifications) ?? []} unreadCount={ws.data.unreadCount} />
            <Drafts drafts={ws.data.drafts ?? []} />
            {capital && (capitalHidden
              ? <button type="button" className="btn btn-outline" onClick={() => { setCapitalHidden(false); try { window.localStorage.removeItem(hiddenKey); } catch { /* browser storage may be disabled */ } }}>Show {rewardLabel}</button>
              : <PoliticalCapitalSummaryView
                  total={capital.total}
                  entries={capital.entries}
                  contributions={capital.contributions}
                  appeals={capital.appeals}
                  badges={capital.badges}
                  badgeProgress={capital.badgeProgress}
                  civicAllowance={capital.civicAllowance}
                  publicAggregate={me?.profile?.publicPoliticalCapital === true && !!me?.profile?.politicalCapitalVisibilityConsentAt
                    ? { enabled: true, total: capital.total, label: 'Only the total is shown publicly; origins and history remain private.' }
                    : null}
                  onRetry={() => ws.refetch()}
                  onHide={() => { setCapitalHidden(true); try { window.localStorage.setItem(hiddenKey, '1'); } catch { /* browser storage may be disabled */ } }}
                  voteHistory={window.location.pathname.startsWith('/preview') ? null : (capital.voteHistory ?? [])}
                  onWithdrawVote={async (vote) => {
                    const result = await runPoliticalCapital('upvote', vote.id, { enabled: false });
                    if (!result.ok) throw new Error(result.message || 'Your upvote could not be removed.');
                    await capitalQueries.invalidateQueries({ queryKey: getGetWorkspaceQueryKey() });
                    return result.message || 'Your upvote was removed.';
                  }}
                  onAppeal={async (entry, reason) => {
                    const result = await runPoliticalCapital('appeal-political-capital', entry.id, { reason, ...('origin' in entry ? { ledgerId: entry.id } : { contributionId: entry.id }) });
                    if (!result.ok) throw new Error(result.message || 'The review request could not be saved.');
                    capitalToast({ title: result.message || 'Review request saved privately.' });
                    await capitalQueries.invalidateQueries({ queryKey: getGetWorkspaceQueryKey() });
                  }}
                />)}
            <Link href="/participate" className="btn btn-outline w-fit">Open private participation tools</Link>
            <Followed items={ws.data.followed ?? []} />
            <Notices />
            <section>
              <h2 className="font-display text-2xl rule pt-3 mb-3">Commitments</h2>
              {ws.data.commitments.length === 0 ? <p className="font-serif italic text-muted-foreground">No RSVPs or tasks yet. <Link href="/events" className="underline">Find an event.</Link></p> : (
                <ul className="divide-y divide-border">{ws.data.commitments.map((c, i) => (
                  <CommitmentRow key={i} c={c} />
                ))}</ul>
              )}
            </section>
            <Contributions />
            <section>
              <h2 className="font-display text-2xl rule pt-3 mb-3">Saved</h2>
              {ws.data.saved.length === 0 ? <p className="font-serif italic text-muted-foreground">Nothing saved. Use Save on any story or discussion.</p> : (
                <ul className="divide-y divide-border">{ws.data.saved.map((r) => <li key={r.id} className="py-3 flex flex-wrap justify-between gap-3 items-center" data-testid={`row-saved-${r.id}`}><div className="min-w-0"><Link href={recordHref(r)} className="font-display text-lg hover:text-primary">{r.title}</Link><span className="block meta">{KIND_NAME[r.kind] ?? r.kind} · {fmtDate(r.createdAt)}</span></div><div className="flex gap-2"><Link href={`${recordHref(r)}${['article', 'topic'].includes(r.kind) ? '#discussion' : ''}`} className="btn btn-ghost btn-sm">Resume</Link><Toggle id={r.id} action="bookmark" label="Save" onLabel="Unsave" icon={Bookmark} kind={r.kind} /></div></li>)}</ul>
              )}
            </section>
          </div>
          <aside className="space-y-8">
            <section className="panel p-5">
              <h2 className="kicker mb-3">Recognition</h2>
              {(() => {
                const isContribution = (a: Record<string, unknown>) => RECOGNITION_EVENTS.has(String(a.event ?? '').toLowerCase().replace(/_/g, '-'));
                const earned = ws.data.achievements.filter(isContribution);
                const onboarding = ws.data.achievements.filter((a) => !isContribution(a));
                const row = (a: Record<string, unknown>, i: number) => { const ev = String(a.evidence ?? ''); const href = ev.startsWith('/') && !ev.startsWith('//') ? ev : /^https?:\/\//.test(ev) ? ev : ''; const at = a.createdAt ?? a.created_at; const src = String(a.event ?? '').toLowerCase().replace(/_/g, '-') === 'accepted-source'; const ver = typeof a.evidenceVersion === 'number' ? a.evidenceVersion : null; const srcNote = src ? (ver !== null ? <span className="block hint" data-testid={`text-source-version-${i}`}>Recognizes reviewed version {ver} of the source, not later edits.</span> : <span className="block hint" data-testid={`text-source-rereview-${i}`}>Evidence needs re-review. Not shown publicly until an editor reviews a fixed version.</span>) : null; return <li key={i} className={a.revoked ? 'opacity-50' : ''}><span className={`font-medium ${a.revoked ? 'line-through' : ''}`}>{String(a.name ?? a.event)}</span>{a.revoked ? <span className="chip ml-2">withdrawn</span> : null}<span className="block meta">{href ? <a href={href} className="underline">Evidence</a> : ev ? <span title={ev}>Evidence reference: {ev}</span> : null}{at ? `${ev ? ' · ' : ''}${fmtDate(String(at))}` : ''}</span>{srcNote}</li>; };
                return (
                  <>
                    {earned.length === 0 ? <p className="hint" data-testid="text-recognition-empty">Recognition comes only from helpful answers, accepted sources and confirmed volunteering. Never for money, volume or profile setup.</p> : (
                      <ul className="space-y-3" data-testid="list-recognition">{earned.map(row)}</ul>
                    )}
                    {onboarding.length > 0 && (
                      <div className="mt-5 pt-4 rule-thin" data-testid="section-onboarding-milestones">
                        <h3 className="kicker mb-1">Onboarding milestones</h3>
                        <p className="hint mb-2">Private to you. Account setup steps, not verified community work, and never shown publicly.</p>
                        <ul className="space-y-3">{onboarding.map(row)}</ul>
                      </div>
                    )}
                  </>
                );
              })()}
              <p className="hint mt-3">Recognition is private unless you choose to show it in <Link href="/account/profile" className="underline">Profile</Link>. You can hide it again at any time.</p>
            </section>
            <SafetyList interactions={ws.data.interactions} />
            <section className="panel p-5">
              <h2 className="kicker mb-3">Account</h2>
              <p className="text-sm">{me?.email}</p>
              <p className="meta mt-1">Roles: {me?.roles?.join(', ') || 'member'}</p>
              <p className="meta mt-1">Two-factor: {mfaState(me).enrolled ? (mfaState(me).verified ? 'on, verified this session' : 'on, not verified this session') : 'off'}</p>
              <Link href="/account/security" className="btn btn-outline btn-sm mt-4">Security settings</Link>
            </section>
          </aside>
        </div>
      )}
    </AccountShell>
  );
}

function decisionText(r: { data: Record<string, unknown> }) {
  const d = r.data ?? {};
  return String(d.decisionReason ?? d.moderationReason ?? d.decision ?? '');
}
function Notices() {
  const { data: me } = useMe();
  const restriction = useRestricted();
  const reports = useListRecords({ kind: 'report' }, { query: { queryKey: getListRecordsQueryKey({ kind: 'report' }), refetchInterval: 60_000 } });
  const appeals = useListRecords({ kind: 'appeal' }, { query: { queryKey: getListRecordsQueryKey({ kind: 'appeal' }), refetchInterval: 60_000 } });
  const create = useCreateRecord();
  const qc = useQueryClient();
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const appealed = new Set((appeals.data?.items ?? []).map((a) => a.parent ?? ''));
  const notices = reports.data?.items ?? [];
  const options: { id: string; label: string }[] = [];
  if (restriction.restricted) options.push({ id: 'account', label: `Account ${restriction.status}${restriction.reason ? `: ${restriction.reason}` : ''}` });
  notices.forEach((n) => {
    const tid = str(n.data, 'targetId');
    const mineReport = n.authorId === me?.id;
    if (mineReport && ['resolved', 'dismissed'].includes(n.status)) options.push({ id: n.id, label: `Decision on your report: ${n.body.slice(0, 60)}` });
    if (!mineReport && tid) options.push({ id: tid, label: `Moderation of your content (${n.status})${decisionText(n) ? `: ${decisionText(n).slice(0, 60)}` : ''}` });
  });
  const open = options.filter((o) => !appealed.has(o.id));
  return (
    <section id="notices" className="scroll-mt-24">
      <h2 className="font-display text-2xl rule pt-3 mb-3">Notices and appeals</h2>
      {reports.isLoading ? <Skeleton lines={2} /> : reports.error ? <ErrorState error={reports.error} onRetry={() => reports.refetch()} /> : notices.length === 0 && !restriction.restricted ? (
        <p className="font-serif italic text-muted-foreground">No moderation notices. Reports you file appear here with their outcome.</p>
      ) : (
        <ul className="divide-y divide-border mb-6">
          {restriction.restricted && <li className="py-3"><span className="chip chip-bad">account {restriction.status}</span><p className="mt-1">{restriction.reason || 'No reason recorded.'}</p></li>}
          {notices.map((n) => (
            <li key={n.id} className="py-3" data-testid={`notice-${n.id}`}>
              <div className="flex flex-wrap gap-2 items-center"><span className={`chip ${n.status === 'open' ? 'chip-warn' : 'chip-accent'}`}>{n.status}</span><span className="meta">{n.authorId === me?.id ? 'Report you filed' : 'Moderation of your content'} · {ago(n.updatedAt)}</span></div>
              <p className="mt-1 text-sm">{n.body || str(n.data, 'reason')}</p>
              {decisionText(n) && <p className="text-sm mt-1"><span className="kicker mr-2">Decision</span>{decisionText(n)}</p>}
            </li>
          ))}
        </ul>
      )}
      {(appeals.data?.items.length ?? 0) > 0 && (
        <div className="mb-6"><p className="kicker mb-2">Your appeals</p><ul className="space-y-2">{appeals.data!.items.map((a) => <li key={a.id} className="text-sm flex gap-2 items-start"><span className={`chip ${a.status === 'open' ? 'chip-warn' : 'chip-accent'}`}>{a.status}</span><span>{a.body}{decisionText(a) && <span className="block hint">Decision: {decisionText(a)}</span>}</span></li>)}</ul></div>
      )}
      {open.length > 0 && (
        <form className="panel p-5 space-y-3" onSubmit={async (e) => {
          e.preventDefault();
          if (!target) { setMsg({ ok: false, text: 'Choose the decision you are appealing.' }); return; }
          if (reason.trim().length < 10) { setMsg({ ok: false, text: 'Explain why in at least 10 characters.' }); return; }
          try {
            await create.mutateAsync({ kind: 'appeal', data: { title: 'Appeal', body: reason.trim(), status: 'open', parent: target, data: { reason: reason.trim() } } });
            setMsg({ ok: true, text: 'Appeal filed. A moderator will review it.' }); setTarget(''); setReason('');
            qc.invalidateQueries({ queryKey: getListRecordsQueryKey({ kind: 'appeal' }) });
          } catch (x) { setMsg({ ok: false, text: errMsg(x) }); }
        }}>
          <fieldset className="space-y-2"><legend className="label mb-1">Appeal a decision</legend>
            {open.map((o) => <label key={o.id} className="flex gap-2 items-start text-sm"><input type="radio" name="appeal-target" className="mt-1" checked={target === o.id} onChange={() => setTarget(o.id)} />{o.label}</label>)}
          </fieldset>
          <div className="field"><label className="label" htmlFor="ap-r">Why should it be reconsidered?</label><textarea id="ap-r" className="input !min-h-[5rem]" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          {msg && <Notice tone={msg.ok ? 'ok' : 'bad'}>{msg.text}</Notice>}
          <button className="btn btn-ink btn-sm" disabled={create.isPending} data-testid="button-appeal">{create.isPending ? 'Filing...' : 'File appeal'}</button>
        </form>
      )}
      {open.length === 0 && msg && <Notice tone={msg.ok ? 'ok' : 'bad'}>{msg.text}</Notice>}
    </section>
  );
}

type ProfileForm = { name: string; bio: string; locality: string; avatar: string; publicBio: boolean; publicAvatar: boolean; publicLocality: boolean; publicHistory: boolean; publicAchievements: boolean; publicPoliticalCapital: boolean; publicPoliticalCapitalBadges: string[] };
type Me = NonNullable<ReturnType<typeof useMe>['data']>;
type PrefState = { prefs: Record<string, boolean>; cadence: string };
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function profileFrom(me: Me): ProfileForm {
  const p = me.profile ?? {};
  return { name: me.name ?? '', bio: str(p, 'bio') || str(p, 'about'), publicBio: p.publicBio === true, publicAvatar: p.publicAvatar === true, locality: str(p, 'locality'), avatar: str(p, 'avatar'), publicLocality: !!p.publicLocality, publicHistory: !!p.publicHistory, publicAchievements: p.publicAchievements === true && !!p.achievementVisibilityConsentAt, publicPoliticalCapital: p.publicPoliticalCapital === true && !!p.politicalCapitalVisibilityConsentAt, publicPoliticalCapitalBadges: Array.isArray(p.publicPoliticalCapitalBadges) && p.politicalCapitalBadgesVisibilityConsentAt ? p.publicPoliticalCapitalBadges.filter((name): name is string => typeof name === 'string') : [] };
}
function prefsFrom(src: Record<string, unknown>): PrefState {
  return { prefs: { issues: true, ...(Object.fromEntries(Object.entries(src).filter(([, v]) => typeof v === 'boolean')) as Record<string, boolean>) }, cadence: typeof src.cadence === 'string' ? src.cadence : 'in_app' };
}

export function Profile() {
  return <AccountShell title="Profile"><ProfileGate /></AccountShell>;
}

/** AccountShell only renders children once authenticated; key per identity so no other account's values survive. */
function ProfileGate() {
  const { data: me } = useMe();
  if (!me?.authenticated) return <Skeleton />;
  return <ProfileBody key={me.id ?? me.email ?? 'me'} me={me} />;
}

function ProfileBody({ me }: { me: Me }) {
  const ws = useWorkspace(true);
  const { run, pending } = useAct();
  const { toast } = useToast();
  const [f, setF] = useState<ProfileForm>(() => profileFrom(me));
  const fRef = useRef(f);
  fRef.current = f;
  const [msg, setMsg] = useState<{ ok: boolean; text: string; newer?: boolean } | null>(null);
  const capitalBadgeOptions = ['First Dispatch', 'Thread Builder', 'Following the Agenda', 'On the Record', 'Receipts Included', 'Follow Through', 'Make Room'];
  const { restricted } = useRestricted();
  const set = <K extends keyof ProfileForm>(k: K, v: ProfileForm[K]) => setF((cur) => ({ ...cur, [k]: v }));
  const prefSrc = ws.data?.preferences as Record<string, unknown> | undefined;
  const { data: siteInfo } = useSite();
  const rewardLabel = (siteInfo as unknown as { politicalCapitalLabel?: string } | undefined)?.politicalCapitalLabel || 'Political capital';
  const mailReady = integration(siteInfo?.integrations, 'mail').usable;
  const emailVerified = (me as { emailVerified?: boolean }).emailVerified === true;
  const readonly = useReadonly();
  return (
      <div className="grid lg:grid-cols-[1.4fr_1fr] gap-12">
        <ReadonlyFields><form className="space-y-5" data-readonly={readonly || undefined} onSubmit={async (e) => {
          e.preventDefault();
          if (readonly) return;
          setMsg(null);
          const sent = f;
          if (sent.name.trim().length < 2) { setMsg({ ok: false, text: 'Display name is required.' }); return; }
          try {
            const r = await run('profile', undefined, sent);
            setMsg({ ok: r.ok, text: r.ok ? (r.message || 'Profile saved') : (r.message || 'Not saved'), newer: r.ok && !sameJson(sent, fRef.current) });
          } catch (x) { setMsg({ ok: false, text: errMsg(x) }); }
        }}>
          <F id="p-name" label="Display name" value={f.name} onChange={(v) => set('name', v)} />
          <div className="field"><label className="label" htmlFor="p-bio">Bio</label><textarea id="p-bio" className="input" maxLength={600} value={f.bio} onChange={(e) => set('bio', e.target.value)} /><p className="hint">{f.bio.length}/600</p></div>
          <F id="p-loc" label="Locality" value={f.locality} onChange={(v) => set('locality', v)} hint="Neighbourhood or town. Helps organizers find nearby volunteers." />
          <ImageField id="p-avatar" label="Avatar" value={f.avatar} onChange={(v) => set('avatar', v)} />
          <fieldset className="panel p-4 space-y-3"><legend className="kicker px-1">Public profile</legend><p className="hint">Everything is private until you switch it on. Your display name is always shown on your posts.</p>
            {([['publicBio', 'Show my bio'], ['publicAvatar', 'Show my avatar'], ['publicLocality', 'Show my locality'], ['publicHistory', 'Show my recent contributions'], ['publicAchievements', 'Show my recognition'], ['publicPoliticalCapital', `Show my ${rewardLabel} total`]] as const).map(([k, l]) => (
              <label key={k} className="flex gap-3 items-center text-sm"><input type="checkbox" checked={f[k]} onChange={(e) => set(k, e.target.checked)} />{l}</label>
            ))}
            <div className="border-t border-border pt-3">
              <p className="text-sm font-medium">Show selected {rewardLabel} badges</p>
              <p className="hint mt-1">This is separate from the total. Only earned badges you select appear on your profile.</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {capitalBadgeOptions.map((badge) => <label key={badge} className="flex gap-2 items-center text-sm">
                  <input type="checkbox" checked={f.publicPoliticalCapitalBadges.includes(badge)} onChange={(e) => set('publicPoliticalCapitalBadges', e.target.checked ? [...new Set([...f.publicPoliticalCapitalBadges, badge])] : f.publicPoliticalCapitalBadges.filter((entry) => entry !== badge))} />
                  {badge}
                </label>)}
              </div>
            </div>
          </fieldset>
          <section className="panel p-5 bg-muted/40" aria-labelledby="pv-h" data-testid="panel-profile-preview">
            <h2 id="pv-h" className="kicker mb-3">Preview: what others will see after you save</h2>
            <div className="flex gap-4 items-start">
              {f.publicAvatar && f.avatar ? <img src={f.avatar} alt="" className="h-14 w-14 rounded-full object-cover" /> : <span className="grid place-items-center h-14 w-14 rounded-full bg-secondary font-display text-xl">{(f.name || '?').slice(0, 1).toUpperCase()}</span>}
              <div className="min-w-0">
                <p className="font-display text-2xl">{f.name || 'Your name'}</p>
                {f.publicLocality && f.locality && <p className="meta">{f.locality}</p>}
                {f.publicBio && f.bio && <p className="font-serif mt-2">{f.bio}</p>}
                {(() => {
                  const others = [f.publicHistory && 'recent contributions', f.publicAchievements && 'recognition'].filter(Boolean) as string[];
                  return <p className="hint mt-2">{others.length ? `Also shows your ${others.join(' and ')}.` : !f.publicPoliticalCapital && f.publicPoliticalCapitalBadges.length === 0 ? 'Only your display name is public.' : null}</p>;
                })()}
                {(f.publicPoliticalCapital || f.publicPoliticalCapitalBadges.length > 0) && (() => {
                  const cap = (ws.data as unknown as { politicalCapital?: { total?: number; badges?: string[] } | null } | undefined)?.politicalCapital;
                  const ready = !ws.isLoading && !ws.error && !!cap && typeof cap.total === 'number';
                  const earned = ready ? f.publicPoliticalCapitalBadges.filter((b) => (cap?.badges ?? []).includes(b)) : [];
                  const unearned = ready ? f.publicPoliticalCapitalBadges.filter((b) => !(cap?.badges ?? []).includes(b)) : [];
                  return (
                    <div className="mt-3 space-y-2" data-testid="preview-political-capital">
                      {!ready ? <p className="hint" data-testid="text-preview-capital-unavailable">{ws.isLoading ? `Loading your ${rewardLabel} summary…` : `${rewardLabel} summary unavailable, so the exact public total and badges cannot be previewed.`}</p> : <>
                        {f.publicPoliticalCapital && <p data-testid="text-preview-capital-total"><span className="font-display text-2xl">{cap!.total}</span> <span className="meta">{rewardLabel}</span></p>}
                        {f.publicPoliticalCapitalBadges.length > 0 && (earned.length
                          ? <ul className="flex flex-wrap gap-1.5" aria-label={`${rewardLabel} badges`} data-testid="list-preview-capital-badges">{earned.map((b) => <li key={b} className="chip chip-accent">{b}</li>)}</ul>
                          : <p className="hint">None of your selected badges are earned yet, so no badges will show.</p>)}
                        {unearned.length > 0 && <p className="hint">Selected but not yet earned, so not shown: {unearned.join(', ')}.</p>}
                      </>}
                      <p className="hint">Only the total and earned badges you select are shown. History, origins and who upvoted you stay private. While community features are closed before launch, public profile pages may still be unavailable.</p>
                    </div>
                  );
                })()}
              </div>
            </div>
          </section>
          {msg && <Notice tone={msg.ok ? 'ok' : 'bad'}>{msg.text}</Notice>}
          {msg?.newer && <p className="hint" role="status">Edits made while saving are not saved yet.</p>}
          <div className="flex gap-2"><button className="btn btn-ink" disabled={pending || restricted || readonly} title={readonly ? 'Disabled in the read-only preview' : undefined} data-testid="button-save-profile">{pending ? 'Saving...' : 'Save profile'}</button>{me.id && <Link href={`/people/${me.id}`} className="btn btn-ghost">View public profile</Link>}</div>
        </form></ReadonlyFields>
        <section className="panel p-5 self-start" data-testid="panel-notification-preferences">
          <h2 className="kicker mb-2">Notification preferences</h2>
          <p className="hint mb-4">Replies, events and tasks control what appears in your inbox on this site. If you also turn on email, a short generic notice is queued for those same updates, but only when your email address is verified. {rewardLabel} updates stay in this inbox and are never emailed.</p>
          {!emailVerified && <p className="hint mb-3">Your email is not verified, so notices stay in your inbox here. Use Account &gt; Overview to send a verification email.</p>}
          {!mailReady && <p className="hint mb-3">This installation has not finished mail setup, so queued email may not be delivered.</p>}
          {prefSrc ? <PrefsForm src={prefSrc} run={run} pending={pending} toast={toast} />
            : ws.error ? <ErrorState error={ws.error} title="Notification preferences could not be loaded" onRetry={() => ws.refetch()} />
            : ws.data && !ws.isFetching ? <ErrorState error={new Error('The account workspace loaded without notification preferences.')} title="Notification preferences could not be loaded" onRetry={() => ws.refetch()} />
            : <div role="status" aria-busy="true"><p className="hint mb-2">Loading notification preferences…</p><Skeleton lines={3} /></div>}
          <p className="hint mt-4 rule pt-3">The newsletter is a separate list. To join, use the <Link href="/#newsletter" className="underline">newsletter form</Link> and confirm from the email it sends. To leave, use the unsubscribe link in any newsletter issue.</p>
        </section>
      </div>
  );
}

function PrefsForm({ src, run, pending, toast }: { src: Record<string, unknown>; run: ReturnType<typeof useAct>['run']; pending: boolean; toast: ReturnType<typeof useToast>['toast'] }) {
  const capLabel = useCapitalLabel();
  const [st, setSt] = useState<PrefState>(() => prefsFrom(src));
  const stRef = useRef(st);
  stRef.current = st;
  const dirty = useRef(false);
  const saving = useRef(false);
  const lastToast = useRef<ReturnType<ReturnType<typeof useToast>['toast']> | null>(null);
  const dropToast = () => { lastToast.current?.dismiss(); lastToast.current = null; };
  const srcKey = JSON.stringify(src);
  // Idle forms reflect stored changes; unsaved edits are never clobbered.
  useEffect(() => {
    if (dirty.current || saving.current) return;
    const next = prefsFrom(JSON.parse(srcKey) as Record<string, unknown>);
    setSt((cur) => (sameJson(cur, next) ? cur : next));
  }, [srcKey]);
  const { prefs, cadence } = st;
  const setPref = (k: string, v: boolean) => { dirty.current = true; dropToast(); setSt((cur) => ({ ...cur, prefs: { ...cur.prefs, [k]: v } })); };
  const prefKeys = [['issues', 'Issues I follow: updates and outcomes'], ['replies', 'Replies'], ['events', 'Events'], ['tasks', 'Tasks'], ['politicalCapital', `${capLabel} changes (in-app only)`]] as const;
  return (
    <ReadonlyFields><form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      const sent = st;
      dropToast();
      dirty.current = true;
      saving.current = true;
      try {
        const r = await run('preferences', undefined, { ...sent.prefs, cadence: sent.prefs.email ? sent.cadence : 'in_app' });
        if (r.ok && sameJson(sent, stRef.current)) dirty.current = false;
        lastToast.current = toast({ title: r.ok ? 'Preferences saved' : 'Not saved', description: r.ok ? (sameJson(sent, stRef.current) ? undefined : 'Changes made while saving are not saved yet.') : r.message, variant: r.ok ? undefined : 'destructive' });
      } catch (x) { lastToast.current = toast({ title: 'Could not save', description: errMsg(x), variant: 'destructive' }); }
      finally { saving.current = false; }
    }}>
      {prefKeys.map(([k, l]) => <label key={k} className="flex justify-between items-center text-sm gap-3">{l}<input type="checkbox" checked={!!prefs[k]} onChange={(e) => setPref(k, e.target.checked)} data-testid={`checkbox-pref-${k}`} /></label>)}
      <label className="flex justify-between items-center text-sm gap-3 rule pt-3">Also email me about these updates<input type="checkbox" checked={!!prefs.email} onChange={(e) => setPref('email', e.target.checked)} data-testid="checkbox-pref-email" /></label>
      <div className="field">
        <label className="label" htmlFor="pref-cadence">Email schedule</label>
        <select id="pref-cadence" className="input" disabled={!prefs.email} value={prefs.email ? cadence : 'in_app'} onChange={(e) => { const v = e.target.value; dirty.current = true; dropToast(); setSt((cur) => ({ ...cur, cadence: v })); }} data-testid="select-pref-cadence">
          <option value="in_app">Inbox only, no email</option>
          <option value="immediate">As they happen</option>
          <option value="daily">Daily digest</option>
          <option value="weekly">Weekly digest</option>
        </select>
        <p className="hint">{prefs.email ? 'This sets when email is scheduled. It does not confirm delivery, which depends on mail setup and your verified address.' : 'Email is off. Turn it on above to choose a schedule.'}</p>
      </div>
      <button className="btn btn-outline btn-sm mt-2" disabled={pending}>Save preferences</button>
    </form></ReadonlyFields>
  );
}

type Sess = { id?: string; token: string; userAgent?: string; ipAddress?: string; createdAt?: string; expiresAt?: string };
export function Security() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const [, nav] = useLocation();
  const { run } = useAct();
  const { toast } = useToast();
  const [sessions, setSessions] = useState<Sess[] | null>(null);
  const [sErr, setSErr] = useState('');
  const [pw, setPw] = useState('');
  const [enroll, setEnroll] = useState<{ totpURI: string; backupCodes: string[] } | null>(null);
  const [code, setCode] = useState('');
  const [mfaMsg, setMfaMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [del, setDel] = useState(false);
  const [deleteNewsletter, setDeleteNewsletter] = useState<'withdraw' | 'retain'>('withdraw');
  const load = async () => { setSErr(''); try { setSessions(await authFetch<Sess[]>('list-sessions', undefined, 'GET')); } catch (x) { setSErr(errMsg(x)); } };
  useEffect(() => { if (me?.authenticated) load(); }, [me?.authenticated]);
  const secret = enroll ? new URL(enroll.totpURI.replace('otpauth://', 'https://')).searchParams.get('secret') : '';
  return (
    <AccountShell title="Security & data">
      {qp('returnTo') && <p className="mb-6 text-sm"><Link href={safeReturn(qp('returnTo'))} className="underline" data-testid="link-security-return">Return to previous page</Link></p>}
      <div className="grid lg:grid-cols-2 gap-10">
        <section className="panel p-6" aria-labelledby="mfa-h">
          <h2 id="mfa-h" className="font-display text-2xl flex gap-2 items-center"><ShieldCheck size={20} className="text-primary" />Two-factor authentication</h2>
          <p className="text-sm text-muted-foreground mt-1 mb-5">Required for editors, moderators, organizers and admins before any privileged change.</p>
          {mfaState(me).enrolled ? (mfaState(me).verified ? <Notice tone="ok">Two-factor is on and verified for this session.</Notice> : (
            <div className="space-y-3">
              <Notice tone="warn">Two-factor is on, but this session has not been verified. Enter a code to unlock privileged tools.</Notice>
              <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setMfaMsg(null); try { await authFetch('two-factor/verify-totp', { code: code.trim() }); setCode(''); await resetIdentity(qc); setMfaMsg({ ok: true, text: 'Session verified.' }); } catch (x) { setMfaMsg({ ok: false, text: errMsg(x) }); } finally { setBusy(false); } }}>
                <label htmlFor="s-code" className="sr-only">Authenticator code</label>
                <input id="s-code" className="input font-mono" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} placeholder="123456" data-testid="input-session-mfa" />
                <button className="btn btn-ink" disabled={busy || code.trim().length < 6} data-testid="button-verify-session">Verify</button>
              </form>
            </div>
          )) : enroll ? (
            <div className="space-y-4">
              <p className="text-sm">Add this account to your authenticator app using the setup key, then enter the code it shows.</p>
              <div className="panel p-3 bg-muted/50"><p className="meta">Setup key</p><p className="font-mono text-sm break-all select-all" data-testid="text-totp-secret">{secret || enroll.totpURI}</p></div>
              <details className="text-xs"><summary className="cursor-pointer">Show full otpauth URI</summary><p className="font-mono break-all mt-2 select-all">{enroll.totpURI}</p></details>
              <div><p className="label mb-2">Backup codes. Store them somewhere safe; each works once.</p><ul className="grid grid-cols-2 gap-1 font-mono text-sm panel p-3">{enroll.backupCodes.map((c) => <li key={c}>{c}</li>)}</ul>
                <button className="btn btn-ghost btn-sm mt-2" onClick={() => { const b = new Blob([enroll.backupCodes.join('\n')], { type: 'text/plain' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'backup-codes.txt'; a.click(); }}><Download size={13} />Download codes</button></div>
              <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await authFetch('two-factor/verify-totp', { code }); await resetIdentity(qc); setEnroll(null); setMfaMsg({ ok: true, text: 'Two-factor authentication is now on.' }); } catch (x) { setMfaMsg({ ok: false, text: errMsg(x) }); } finally { setBusy(false); } }}>
                <label htmlFor="v-code" className="sr-only">Code</label>
                <input id="v-code" className="input font-mono" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} placeholder="123456" />
                <button className="btn btn-ink" disabled={busy}>Confirm</button>
              </form>
            </div>
          ) : (
            <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setMfaMsg(null); try { const r = await authFetch<{ totpURI: string; backupCodes: string[] }>('two-factor/enable', { password: pw }); setEnroll(r); setPw(''); } catch (x) { setMfaMsg({ ok: false, text: errMsg(x) }); } finally { setBusy(false); } }}>
              <F id="mfa-pw" label="Confirm your password" type="password" autoComplete="current-password" value={pw} onChange={setPw} />
              <button className="btn btn-ink" disabled={busy || !pw} data-testid="button-enable-2fa"><KeyRound size={15} />{busy ? 'Starting...' : 'Set up two-factor'}</button>
            </form>
          )}
          {mfaMsg && <div className="mt-3"><Notice tone={mfaMsg.ok ? 'ok' : 'bad'}>{mfaMsg.text}</Notice></div>}
        </section>

        <LinkedAccounts />
        <section className="panel p-6" aria-labelledby="sess-h">
          <h2 id="sess-h" className="font-display text-2xl flex gap-2 items-center"><Monitor size={20} className="text-primary" />Active sessions</h2>
          <div className="mt-4">
            {sErr ? <ErrorState error={new Error(sErr)} onRetry={load} /> : !sessions ? <Skeleton lines={2} /> : sessions.length === 0 ? <p className="hint">No sessions reported.</p> : (
              <ul className="divide-y divide-border">{sessions.map((s) => (
                <li key={s.token} className="py-3 flex justify-between gap-3 items-center">
                  <div className="min-w-0"><p className="text-sm truncate">{s.userAgent || 'Unknown device'}</p><p className="meta">{s.ipAddress || ''} {s.createdAt && `· started ${ago(s.createdAt)}`}</p></div>
                  <button className="btn btn-outline btn-sm" onClick={async () => { try { await authFetch('revoke-session', { token: s.token }); toast({ title: 'Session revoked' }); load(); qc.invalidateQueries(); } catch (x) { toast({ title: 'Could not revoke', description: errMsg(x), variant: 'destructive' }); } }}>Revoke</button>
                </li>
              ))}</ul>
            )}
          </div>
        </section>

        <section className="panel p-6" aria-labelledby="exp-h">
          <h2 id="exp-h" className="font-display text-2xl flex gap-2 items-center"><Download size={20} className="text-primary" />Export your data</h2>
          <p className="text-sm text-muted-foreground mt-1 mb-4">A JSON file with your profile, posts, commitments and preferences.</p>
          <button className="btn btn-outline" data-testid="button-export" onClick={async () => { try { await downloadFile('/api/account/export', 'account-export.json'); } catch (x) { toast({ title: 'Export failed', description: errMsg(x), variant: 'destructive' }); } }}>Download export</button>
        </section>

        <section className="panel p-6 border-destructive/40" aria-labelledby="del-h">
          <h2 id="del-h" className="font-display text-2xl flex gap-2 items-center text-destructive"><Trash2 size={20} />Delete account</h2>
          <p className="text-sm text-muted-foreground mt-1 mb-4">Permanently removes your account and personal data. Public contributions may be retained without your name, per the privacy notice.</p>
          <div className="field mb-4"><label className="label" htmlFor="delete-newsletter-choice">Separate newsletter subscription</label>
            <select id="delete-newsletter-choice" className="input" value={deleteNewsletter} onChange={e=>setDeleteNewsletter(e.target.value as 'withdraw'|'retain')}>
              <option value="withdraw">Remove the subscription for my verified login email</option>
              <option value="retain">Keep my separate newsletter subscription</option>
            </select>
            <p className="hint">Subscription changes require a verified matching login email. Account deletion does not authorize changes to another email address.</p>
          </div>
          <button className="btn btn-danger" onClick={() => setDel(true)} data-testid="button-delete-account">Delete my account</button>
          <ConfirmDialog open={del} onOpenChange={setDel} title="Delete your account?" body="This cannot be undone." confirmLabel="Delete permanently" typed="DELETE"
            onConfirm={async () => { const r = await run('delete-account', undefined, { confirmation: 'DELETE', newsletter: deleteNewsletter }); if (!r.ok) throw new Error(r.message); clearPendingDrafts(); await resetIdentity(qc); nav('/'); }} />
        </section>
      </div>
    </AccountShell>
  );
}

/* ----------------------- setup ----------------------- */
export function Setup() {
  const site = useSite();
  const { data: me } = useMe();
  const { run, pending } = useAct();
  const qc = useQueryClient();
  const [f, setF] = useState({ secret: '', name: '', tagline: '', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, canonicalUrl: window.location.origin, contactEmail: '', policyText: '', supportPayee: '', supportWording: '', politicalCapitalLabel: 'Political capital', primary: '', accent: '', logo: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (site.isLoading) return <Page narrow><Skeleton /></Page>;
  if (site.error) return <Page narrow><ErrorState error={site.error} onRetry={() => site.refetch()} /></Page>;
  const s = site.data!;
  return (
    <Page narrow>
      <PageHead kicker="Installation" title="First-run setup" lede="Name the publication and set its colours. Owner activation requires the one-time setup secret and current-session two-factor verification." />
      {s.setupRequired && <Notice tone="info">Before claiming ownership, enable and verify two-factor authentication in <Link href="/account/security" className="underline font-medium">account security</Link>. Viewing this page does not approve your membership or open the community.</Notice>}
      {!s.setupRequired ? <Empty title="Setup is complete" body="This installation is already configured. Owners can change settings from the desk."><Link href="/admin/settings" className="btn btn-outline">Open settings</Link></Empty> :
        !s.setupEnabled ? <Notice tone="warn"><strong>Setup is blocked.</strong> The operator must configure a one-time setup secret on the server before this installation can be claimed.</Notice> :
        !me?.authenticated ? <Notice tone="info">First <Link href="/account/register?returnTo=/setup" className="underline font-medium">create an account</Link> or <Link href="/account/login?returnTo=/setup" className="underline font-medium">sign in</Link>. Registration alone grants no ownership.</Notice> : (
          <form className="space-y-5" onSubmit={async (e) => {
            e.preventDefault();
            if (!f.secret || !f.name) { setMsg({ ok: false, text: 'Setup secret and site name are required.' }); return; }
            try { const r = await run('setup', undefined, f); setMsg({ ok: r.ok, text: r.message }); if (r.ok) qc.invalidateQueries(); } catch (x) { setMsg({ ok: false, text: errMsg(x) }); }
          }}>
            <F id="s-secret" label="Setup secret" type="password" value={f.secret} onChange={(v) => setF({ ...f, secret: v })} hint="Provided by whoever deployed this server." />
            <SettingsFields f={f} setF={(x) => setF({ ...f, ...x })} />
            {msg && <Notice tone={msg.ok ? 'ok' : 'bad'}>{msg.text}</Notice>}
            <button className="btn btn-ink" disabled={pending} data-testid="button-setup">{pending ? 'Saving...' : 'Complete setup'}</button>
          </form>
        )}
    </Page>
  );
}

export type SettingsForm = { name: string; tagline: string; timezone: string; canonicalUrl: string; contactEmail: string; policyText: string; supportPayee: string; supportWording: string; politicalCapitalLabel: string; primary: string; accent: string; logo: string };
export function SettingsFields({ f, setF, disabled }: { f: SettingsForm; setF: (x: Partial<SettingsForm>) => void; disabled?: boolean }) {
  return (
    <fieldset disabled={disabled} className="space-y-5">
      <div className="grid sm:grid-cols-2 gap-4">
        <F id="s-name" label="Publication name" value={f.name} onChange={(v) => setF({ name: v })} />
        <F id="s-tz" label="Timezone" value={f.timezone} onChange={(v) => setF({ timezone: v })} hint="IANA name, e.g. America/Chicago" />
      </div>
      <F id="s-tag" label="Tagline" value={f.tagline} onChange={(v) => setF({ tagline: v })} />
      <F id="s-political-capital" label="Reward label" value={f.politicalCapitalLabel} onChange={(v) => setF({ politicalCapitalLabel: v })} hint="Shown in member balances and award messages. Default: Political capital." />
      <div className="grid sm:grid-cols-2 gap-4">
        <F id="s-url" label="Canonical URL" value={f.canonicalUrl} onChange={(v) => setF({ canonicalUrl: v })} />
        <F id="s-mail" label="Contact email" type="email" value={f.contactEmail} onChange={(v) => setF({ contactEmail: v })} />
      </div>
      <div className="grid grid-cols-2 gap-4">
        {(['primary', 'accent'] as const).map((k) => (
          <div key={k} className="field"><label className="label capitalize" htmlFor={`s-${k}`}>{k} colour</label>
            <div className="flex gap-2"><input type="color" aria-label={`${k} picker`} value={/^#[0-9a-f]{6}$/i.test(f[k]) ? f[k] : '#1f4fc0'} onChange={(e) => setF({ [k]: e.target.value })} className="h-10 w-12 rounded border" /><input id={`s-${k}`} className="input font-mono" value={f[k]} onChange={(e) => setF({ [k]: e.target.value })} placeholder="#rrggbb" /></div>
          </div>
        ))}
      </div>
      <ImageField id="s-logo" label="Logo" value={f.logo} onChange={(v) => setF({ logo: v })} />
      <div className="grid sm:grid-cols-2 gap-4">
        <F id="s-payee" label="Support legal payee" value={f.supportPayee} onChange={(v) => setF({ supportPayee: v })} hint="Shown publicly on the support page. Leave empty to disable support payments." />
        <F id="s-wording" label="Support heading" value={f.supportWording} onChange={(v) => setF({ supportWording: v })} hint="Public wording, e.g. Support this community" />
      </div>
      <div className="field"><label className="label" htmlFor="s-policy">Additional policy text</label><p className="hint">Shown publicly on the Guidelines page.</p><textarea id="s-policy" className="input" value={f.policyText} onChange={(e) => setF({ policyText: e.target.value })} /></div>
    </fieldset>
  );
}
