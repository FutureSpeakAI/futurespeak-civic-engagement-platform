import { useRef, useState } from 'react';
import { MailWarning } from 'lucide-react';
import { Notice } from '@/components/shell';
import { authFetch, errMsg, errStatus, useMe } from '@/lib/fs';
import { usePrelaunch } from '@/lib/prelaunch';

/** Shared notice for signed-in, unverified accounts. Only requests a real verification email. */
export function VerifyEmailNotice({ callbackPath = '/account' }: { callbackPath?: string }) {
  const { data: me } = useMe();
  const { info } = usePrelaunch();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  if (!me?.authenticated || (me as { emailVerified?: boolean }).emailVerified !== false) return null;
  const available = info.newsletterConfirmation === 'available';
  async function send() {
    if (busy) return;
    setBusy(true); setMsg(null);
    try {
      await authFetch('send-verification-email', { email: me?.email, callbackURL: window.location.origin + callbackPath });
      setMsg({ ok: true, text: "We received your request. This page can't confirm delivery." });
    } catch (x) {
      setMsg({ ok: false, text: errStatus(x) === 429 ? `Too many verification requests. Wait before trying again. ${errMsg(x)}` : errMsg(x) });
    } finally { setBusy(false); requestAnimationFrame(() => btn.current?.focus()); }
  }
  return (
    <div className="mb-8" data-testid="notice-verify-email"><Notice tone="warn">
      <div className="flex flex-wrap gap-3 items-center">
        <MailWarning size={16} aria-hidden="true" /><span>Your email address is not verified.</span>
        {available ? (
          <button ref={btn} type="button" className="btn btn-outline btn-sm" disabled={busy} aria-disabled={busy} onClick={send} data-testid="button-send-verification">{busy ? 'Sending…' : 'Send verification email'}</button>
        ) : <span className="hint">Email verification is unavailable right now. Your account is still pending and doesn't have community access.</span>}
      </div>
      <div aria-live="polite" role="status" className="mt-2 text-sm" data-testid="text-verify-feedback">{msg?.text}</div>
    </Notice></div>
  );
}
