import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAct, useMe, mfaState } from '@/lib/fs';

/* Contracts mirror api-server/src/platform/eligibility.ts exactly. */
export type Decision = 'accepted' | 'denied' | 'correction';
export type QualifyingEvent = { id: string; label: string; cycle: string | null; jurisdiction: string | null };
export type Rules = { schemaVersion: 2; legacy: boolean; participationRequired: boolean; residencyRequired: boolean;
  groupLabel: string; residencyJurisdiction: string; participationInstructions: string; residencyInstructions: string;
  qualifyingEvents: QualifyingEvent[]; effectiveFrom: string | null; effectiveUntil: string | null; renewAfterDays: number | null };
export type Policy = { version: number; rules: Rules; active: boolean };
export type Retention = { accessDays: number; text: string; syntheticOnly: boolean; intakeAvailable: boolean; evidenceIntakeAvailable: boolean; unavailableReason: string };
export type Application = {
  id: string; policyVersion: number; electionYear: number | null; electionType: 'primary' | 'runoff' | null; jurisdiction: string;
  qualifyingEventId: string | null; qualifyingEventLabel: string | null; validUntil: string | null; eligibilityCurrent: boolean;
  status: 'draft' | 'submitted' | 'accepted' | 'denied' | 'correction' | 'withdrawn' | 'expired';
  participation: Decision | 'pending' | null; residency: Decision | 'pending' | null; participationReason: string | null; residencyReason: string | null;
  reviewedAt: string | null; expiresAt: string | null; revision: number;
};
export type Source = { id: string; category: 'participation' | 'residency'; contentType: string; state: string; expiresAt: string };
export type Appeal = { id: string; reason: 'record-error' | 'procedure' | 'other'; state: 'pending' | 'upheld' | 'reopened'; requested_at: string; resolved_at?: string | null; canResolve?: boolean };
export type Mine = { policy: Policy; retention: Retention; reasons: Record<string, string>; emailVerified: boolean; application: Application | null; sources: Source[]; appeals?: Appeal[] };
export type QueueItem = Application & { applicantId: string };
export type Queue = { policy: Policy; retention: Retention; reasons: Record<string, string>; items: QueueItem[] };
export type Inspect = { application: Application; sources: Source[]; policy: Policy; reasons: Record<string, string>; appeals?: Appeal[] };
export type AssignmentQueue = { items: { id: string; status: string; reviewers: string[] }[]; reviewers: { id: string; name: string }[] };
export const APPEAL_REASONS = { 'record-error': 'A record or decision contains an error', procedure: 'The review procedure was not followed', other: 'Another review concern' } as const;

export const ELIG_KEY = ['eligibility'] as const;
export const ACT = (op: string) => `prelaunch-eligibility-${op}`;
export const FILE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const MAX_BYTES = 3145728;
export const LIVE = ['draft', 'submitted'];
export const evidenceUrl = (id: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api/eligibility/evidence/${encodeURIComponent(id)}`;
export const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft, not submitted', submitted: 'Submitted for private review', accepted: 'Eligibility accepted', denied: 'Not accepted',
  correction: 'Correction requested', withdrawn: 'Withdrawn', expired: 'Expired',
};
export const statusChip = (s: string) => s === 'accepted' ? 'chip-accent' : s === 'denied' ? 'chip-bad' : s === 'withdrawn' || s === 'expired' ? '' : 'chip-warn';

function useCall<T>(op: string, key: readonly unknown[], enabled: boolean, id?: string, poll = false) {
  const { run } = useAct();
  return useQuery({
    queryKey: key, enabled, refetchInterval: poll ? 15_000 : false, gcTime: 0, staleTime: 0,
    queryFn: async () => { const r = await run(ACT(op), id); if (!r.ok) throw new Error(r.message || 'Unavailable'); return r.data as unknown as T; },
  });
}

/** Public policy read. */
export function useEligibilityPolicy() {
  return useCall<{ policy: Policy; retention: Retention; reasons: Record<string, string> }>('policy', [...ELIG_KEY, 'policy'], true);
}
/** Applicant's own application. Cleared when the session ends. */
export function useMine() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const on = !!me?.authenticated;
  useEffect(() => { if (!on) qc.removeQueries({ queryKey: [...ELIG_KEY, 'mine'] }); }, [on, qc]);
  return useCall<Mine>('mine', [...ELIG_KEY, 'mine', me?.id ?? ''], on, undefined, true);
}
/** Reviewer access: owner/administrator with two-factor verified this session. */
export function useReviewer() {
  const { data: me, isLoading } = useMe();
  const roles = me?.roles ?? [];
  const staff = roles.includes('owner') || roles.includes('administrator');
  const verified = mfaState(me).verified;
  const active=(me as unknown as {status?:string}|undefined)?.status==="active";
  return { me, isLoading, staff, verified, owner: roles.includes('owner'), allowed: !!me?.authenticated && active && staff && verified };
}
export function useQueue(allowed: boolean) {
  const qc = useQueryClient();
  const { data: me } = useMe();
  useEffect(() => { if (!allowed) qc.removeQueries({ queryKey: [...ELIG_KEY, 'queue'] }); qc.removeQueries({ queryKey: [...ELIG_KEY, 'inspect'] }); }, [allowed, qc, me?.id]);
  return useCall<Queue>('queue', [...ELIG_KEY, 'queue', me?.id ?? ''], allowed && !!me?.id, undefined, true);
}
export function useInspect(id: string, allowed: boolean) {
  const { data: me } = useMe();
  return useCall<Inspect>('inspect', [...ELIG_KEY, 'inspect', id, me?.id ?? ''], allowed && !!id && !!me?.id, id, true);
}
export function useAssignments(allowed: boolean) {
  const { data: me } = useMe();
  const qc = useQueryClient();
  useEffect(() => { if (!allowed) qc.removeQueries({ queryKey: [...ELIG_KEY, 'assignments'] }); }, [allowed, qc, me?.id]);
  return useCall<AssignmentQueue>('assignments', [...ELIG_KEY, 'assignments', me?.id ?? ''], allowed && !!me?.id, undefined, true);
}
export function useRefreshEligibility() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ELIG_KEY });
}
