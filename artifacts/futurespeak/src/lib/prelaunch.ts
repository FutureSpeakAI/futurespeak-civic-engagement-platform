import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { performAction, type FlexibleData } from '@workspace/api-client-react';
import { useMe, useSite, mfaState } from '@/lib/fs';

export type IdentityState = 'guest' | 'identity_unverified' | 'awaiting_approval' | 'approved_closed' | 'administrator_mfa' | 'administrator' | 'approved';
export type PolicyHistoryEntry = { slug: string; version: number; title: string; body: string; status: string; effectiveAt?: string | null };
export type PolicyPage = { slug: string; title: string; body: string; status: string; version: number; updatedAt: string; effectiveAt?: string | null; history?: PolicyHistoryEntry[] };
export type PrelaunchInfo = { pages: PolicyPage[]; closed: boolean; identityState: IdentityState; openingYear: string; openingNotBefore: string; independence: string; footerIndependence: string; purpose: string; administratorAccess: boolean; preferences?: { email?: boolean; recognition?: boolean }; newsletterStatus: string; newsletterConfirmation: 'available' | 'unavailable' | '' };

export const PRELAUNCH_KEY = ['prelaunch-info'] as const;
const KEEP = new Set(['/api/site', '/api/session', 'prelaunch-info']);

const s = (d: FlexibleData | undefined, k: string) => { const v = d?.[k]; return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : ''; };

function parse(d: FlexibleData | undefined, site: FlexibleData | undefined): PrelaunchInfo {
  const src = d ?? site ?? {};
  const pages = Array.isArray(src.pages) ? (src.pages as unknown[]).filter((p): p is PolicyPage => !!p && typeof p === 'object' && typeof (p as PolicyPage).slug === 'string') : [];
  return {
    pages,
    closed: src.closed === true,
    identityState: (s(src, 'identityState') || s(site, 'identityState') || 'guest') as IdentityState,
    openingYear: s(src, 'openingYear') || s(site, 'openingYear'),
    openingNotBefore: s(src, 'openingNotBefore') || s(site, 'openingNotBefore'),
    independence: s(src, 'independence') || s(site, 'independence'),
    footerIndependence: s(site, 'footerIndependence') || s(src, 'footerIndependence'),
    purpose: s(src, 'purpose') || s(site, 'purpose'),
    preferences: d && d.preferences && typeof d.preferences === 'object' ? d.preferences as { email?: boolean; recognition?: boolean } : undefined,
    newsletterStatus: d ? (typeof d.newsletter === 'string' ? d.newsletter : s(d.newsletter as FlexibleData | undefined, 'status')) : '',
    newsletterConfirmation: ((v: string) => (v === 'available' || v === 'unavailable' ? v : ''))(s(src, 'newsletterConfirmation') || s(site, 'newsletterConfirmation')),
    administratorAccess: (site?.administratorAccess ?? src.administratorAccess) === true,
  };
}

/** Server-authoritative prelaunch context. Polls every 10s and on focus. */
export function usePrelaunch() {
  const { data: site, isLoading: siteLoading } = useSite();
  const { data: me } = useMe();
  const siteP = (site as unknown as { prelaunch?: FlexibleData } | undefined)?.prelaunch;
  const sessP = (me as unknown as { prelaunch?: FlexibleData } | undefined)?.prelaunch;
  const q = useQuery({
    queryKey: [...PRELAUNCH_KEY, me?.id ?? 'guest'],
    queryFn: async () => { const r = await performAction({ action: 'prelaunch-info' }); if (!r.ok) throw new Error(r.message || 'Prelaunch context unavailable'); return r.data ?? {}; },
    refetchInterval: 10_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
  const info = parse(q.data, siteP);
  // Session context is authoritative for identity when the action has not answered yet.
  if (!q.data && sessP && typeof sessP.identityState === 'string') info.identityState = sessP.identityState as IdentityState;
  // No prelaunch configuration anywhere: a neutral installation, not gated.
  const configured = !!siteP || !!sessP || !!q.data;
  // Never fall back to full access: until some gate context exists we are loading (or closed on error).
  const loading = !configured && !q.error && (siteLoading || q.isLoading || q.isFetching);
  // Fail closed once prelaunch exists: only an explicit closed === false opens.
  // A failed refresh never keeps a stale "open" answer: treat as closed (cached reclose safety).
  const closed = !configured || !!q.error || (q.data ? q.data.closed !== false : (siteP ?? sessP)?.closed !== false);
  const admin = !!me?.roles?.some((r) => r === 'owner' || r === 'administrator') && mfaState(me).verified;
  const st = info.identityState;
  // Use identity context, not only the closed flag: pending/unverified members hold even when open.
  const fullAccess = configured && ((st === 'administrator' && admin) || (!closed && (st === 'approved' || (st === 'guest' && !me?.authenticated))));
  // Separate from fullAccess (which drives private-cache revocation): open-community public reading for pending/unverified members only.
  // Only an ACTIVE account may browse as a public reader; suspended/timeout/revoked keep the holding, notices and appeals flow.
  const meRec = me as unknown as { status?: unknown; approval?: unknown; profile?: { status?: unknown; restriction?: { status?: unknown } } } | undefined;
  const acctStatus = String(meRec?.status ?? meRec?.profile?.restriction?.status ?? meRec?.profile?.status ?? 'active');
  const publicReading = configured && !closed && !fullAccess && !!me?.authenticated && acctStatus === 'active' && meRec?.approval !== 'denied' && (st === 'identity_unverified' || st === 'awaiting_approval');
  const isOwner = !!me?.roles?.includes('owner') && mfaState(me).verified;
  return { info, loading, closed, fullAccess, publicReading, admin: admin && info.identityState !== 'administrator_mfa', isOwner, configured, error: q.error, contextMissing: !configured, refetch: q.refetch };
}

/** Refetch session/site on the same 10s cadence and drop sensitive cached views when access narrows. Drafts in storage are untouched. */
export function useGateWatch(fullAccess: boolean, loading: boolean) {
  const qc = useQueryClient();
  const prev = useRef<boolean | null>(null);
  useEffect(() => {
    const t = window.setInterval(() => { qc.invalidateQueries({ queryKey: ['/api/session'] }); qc.invalidateQueries({ queryKey: ['/api/site'] }); }, 10_000);
    return () => window.clearInterval(t);
  }, [qc]);
  useEffect(() => {
    if (loading) return;
    if (prev.current === true && !fullAccess) {
      qc.removeQueries({ predicate: (query) => !KEEP.has(String(query.queryKey[0])) });
    }
    prev.current = fullAccess;
  }, [fullAccess, loading, qc]);
}

export const STATE_COPY: Record<IdentityState, { label: string; body: string }> = {
  guest: { label: 'Not signed in', body: 'You are reading the public preparation pages.' },
  identity_unverified: { label: 'Email not yet verified', body: 'Your email address is not verified. Verification, membership approval and community access are separate steps.' },
  awaiting_approval: { label: 'Waiting for review', body: 'Your email is verified. Your account is waiting for review.' },
  approved_closed: { label: 'Approved, community not yet open', body: "Your account is approved. The community isn't open yet. You can check its status here." },
  administrator_mfa: { label: 'Administrator, two-factor needed', body: 'Verify two-factor in this session to reach administration. Until then you see the same holding state as everyone else.' },
  administrator: { label: 'Administrator, verified this session', body: 'You have full administrative access in this session.' },
  approved: { label: 'Approved member', body: 'Your membership is approved.' },
};
