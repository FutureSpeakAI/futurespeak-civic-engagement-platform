import { useEffect, useState, type FormEvent } from 'react';
import { PreviewWorkspace } from '@/components/preview-workspace';
import { Page, PageHead, Notice } from '@/components/shell';
import { authFetch } from '@/lib/fs';

const base = import.meta.env.BASE_URL.replace(/\/$/, '');
type Status = { authenticated: boolean; active: boolean; mfaEnrolled: boolean; mfaVerified: boolean; expiresAt: string | null; enrollmentConfigured: boolean; platformAccessVerified: boolean };
async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${base}/api/preview/${path}`, { credentials: 'include',
    method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Preview access is unavailable.');
  return data;
}
export default function DevelopmentPreview() {
  const [status, setStatus] = useState<Status | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'signin' | 'enroll'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [enrollment, setEnrollment] = useState<string | null>(null);
  const [challenge, setChallenge] = useState(false);
  const refresh = async () => {
    try {
      const next = await api<Status>('status'); setStatus(next);
      setReady(!!(next.active && next.mfaVerified));
    } catch (e) { setReady(false); setError((e as Error).message); }
  };
  useEffect(() => { void refresh(); const timer = window.setInterval(() => void refresh(), 15000); return () => clearInterval(timer); }, []);
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      if (challenge) {
        await authFetch('two-factor/verify-totp', { code, trustDevice: false });
        setCode(''); setChallenge(false);
      } else if (!status?.authenticated) {
        if (mode === 'enroll') {
          await api('enroll', { email, password, secret }); setSecret(''); setMode('signin');
        } else {
          const result = await authFetch<{ twoFactorRedirect?: boolean }>('sign-in/email', { email, password });
          setChallenge(!!result.twoFactorRedirect);
        }
        setPassword('');
      } else if (!status.mfaEnrolled && !enrollment) {
        const result = await authFetch<{ totpURI: string }>('two-factor/enable', { password });
        setEnrollment(result.totpURI); setPassword('');
      } else {
        await authFetch('two-factor/verify-totp', { code, trustDevice: false });
        setCode(''); setEnrollment(null);
      }
      await refresh();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Page>
    <PageHead kicker="Private development" title="Seven-day read-only preview" lede="Read the work without changing it. This does not open membership or activate ownership." />
    <Notice tone="info">Publishing, edits, deletion, moderation, payments, external messages and administrative changes are blocked for this account at the server.</Notice>
    {error && <div className="my-4" role="alert"><Notice tone="bad">{error}</Notice></div>}
    {!ready ? <form className="max-w-lg space-y-4 my-8" onSubmit={submit} autoComplete="off">
      {challenge ? <label className="block">Authenticator code<input className="input mt-1" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value)} required /></label> : !status?.authenticated ? <>
        <div className="flex gap-4">
          <button type="button" className="btn btn-outline" onClick={() => setMode('signin')}>Sign in</button>
          <button type="button" className="btn btn-outline" onClick={() => setMode('enroll')}>Set up my preview account</button>
        </div>
        {mode === 'enroll' && <>
          <Notice tone="warn">{status?.enrollmentConfigured ? 'Use the separate one-time enrollment secret. Choose your own password here.' : !status?.platformAccessVerified ? 'Enrollment is disabled until the operator verifies private platform access. No account can be claimed here yet.' : 'An operator must configure PREVIEW_ENROLLMENT_SECRET in development only before enrollment. Do not enter secrets in chat.'}</Notice>
          <label className="block">Enrollment secret<input type="password" className="input mt-1" value={secret} onChange={e => setSecret(e.target.value)} required minLength={32} autoComplete="off" /></label>
        </>}
        <label className="block">Email<input type="email" className="input mt-1" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="username" /></label>
        <label className="block">Password<input type="password" className="input mt-1" value={password} onChange={e => setPassword(e.target.value)} required minLength={12} autoComplete={mode === 'enroll' ? 'new-password' : 'current-password'} /></label>
      </> : !status.active ? <Notice tone="warn">The preview has expired or was revoked.</Notice> : <>
        <h2 className="text-xl font-semibold">Verify your authenticator</h2>
        {!status.mfaEnrolled && !enrollment
          ? <label className="block">Confirm password to enroll an authenticator<input type="password" className="input mt-1" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" /></label>
          : <>
            {enrollment && <div className="space-y-2"><Notice tone="warn">Add this account in your authenticator. This information is private; do not share or screenshot it.</Notice>
              <label className="block">Authenticator setup key<input className="input mt-1" readOnly value={new URL(enrollment).searchParams.get('secret') || ''} /></label>
              <a className="underline" href={enrollment}>Open authenticator</a></div>}
            <label className="block">Authenticator code<input className="input mt-1" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value)} required /></label>
          </>}
      </>}
      <button className="btn btn-ink" disabled={busy || status?.authenticated && !status.active}>{busy ? 'Checking…' : challenge ? 'Verify code' : !status?.authenticated ? mode === 'enroll' ? 'Create my preview account' : 'Continue' : !status.mfaEnrolled && !enrollment ? 'Enroll authenticator' : 'Verify code'}</button>
    </form> : <section className="my-6">
      {status?.expiresAt && <p className="mb-4 text-sm">Expires {new Date(status.expiresAt).toLocaleString()}. The preview cannot extend its own access.</p>}
      <PreviewWorkspace />
    </section>}
    {status?.authenticated && <button className="btn btn-outline my-4" onClick={async () => { await authFetch('sign-out'); setReady(false); setEnrollment(null); await refresh(); }}>Sign out</button>}
  </Page>;
}
