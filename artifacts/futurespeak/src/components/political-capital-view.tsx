import { useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, BadgeCheck, CircleHelp, HandHeart, Sparkles, EyeOff } from 'lucide-react';
import { Link } from 'wouter';
import { useSite, recordHref, useCapitalLabel } from '@/lib/fs';
import { ReadonlyFields } from '@/components/readonly';

export type PoliticalCapitalOrigin = 'Community recognition' | 'Civic contribution' | string;

export interface PoliticalCapitalEntry {
  id: string;
  origin: PoliticalCapitalOrigin;
  amount: number;
  reason: string;
  actualAward?: number | null;
  baseAward?: number | null;
  evidenceLabel?: string;
  date?: string | null;
  appealAvailable?: boolean;
}
export interface PoliticalCapitalContribution {
  id: string;
  category: string;
  description: string;
  status: string;
  awardedAmount: number;
  baseAward?: number;
  completionState: string;
  evidenceLabel: string;
  date?: string | null;
  reviewReason?: string | null;
  badgeEligible?: boolean;
}
export interface PoliticalCapitalAppeal {
  id: string;
  ledgerId?: string | null;
  contributionId?: string | null;
  reason: string;
  status: string;
  response?: string | null;
  createdAt?: string | null;
}

/** Private to the current voter. Unavailable items carry only id/state and a placeholder title. */
export interface PoliticalCapitalVote {
  id: string;
  active: boolean;
  effective: boolean;
  reviewState: string;
  recordId?: string;
  kind?: string;
  title: string;
  unavailable?: boolean;
}

function VoteHistory({ votes, onWithdraw }: { votes: PoliticalCapitalVote[]; onWithdraw?: (vote: PoliticalCapitalVote) => Promise<string | void> }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const withdraw = async (vote: PoliticalCapitalVote) => {
    if (!onWithdraw || busyId) return;
    setBusyId(vote.id); setMsg(null);
    try { const r = await onWithdraw(vote); setMsg({ tone: 'ok', text: r || 'Your upvote was removed.' }); }
    catch (e) { setMsg({ tone: 'err', text: e instanceof Error ? e.message : 'Your upvote could not be removed.' }); }
    finally { setBusyId(null); }
  };
  return (
    <section className="mt-10" aria-labelledby="vote-history-title" data-testid="section-vote-history">
      <h3 id="vote-history-title" className="font-display text-2xl">Your upvotes</h3>
      <p className="mt-1 text-sm text-muted-foreground">Only you can see this list. Removed or private contributions show no author, link or text.</p>
      <div aria-live="polite" className="mt-2">{msg && <p className={msg.tone === 'err' ? 'err' : 'hint'} role={msg.tone === 'err' ? 'alert' : 'status'} data-testid="text-vote-history-message">{msg.text}</p>}</div>
      {votes.length === 0 ? <p className="mt-3 font-serif text-lg text-muted-foreground border-y border-border py-6">You have not upvoted anything yet.</p> : (
        <ol className="mt-3 border-t border-foreground/85">
          {votes.map((v) => {
            const linkable = !v.unavailable && !!v.recordId && !!v.kind;
            const href = linkable ? recordHref({ kind: v.kind, id: v.recordId } as Parameters<typeof recordHref>[0]) : '#';
            const state = v.active ? (v.effective ? 'Active · counts toward the author' : 'Active · not counted') : 'Withdrawn';
            return (
              <li key={v.id} className="flex flex-wrap items-center gap-3 border-b border-border py-3" data-testid={`vote-${v.id}`}>
                <div className="min-w-0 flex-1">
                  {linkable && href !== '#' ? <Link href={href} className="font-medium hover:text-primary">{v.title}</Link> : <span className={`font-medium ${v.unavailable ? 'italic text-muted-foreground' : ''}`}>{v.title}</span>}
                  <p className="meta mt-0.5">{state}{v.reviewState && v.reviewState !== 'none' ? ` · review: ${v.reviewState}` : ''}</p>
                </div>
                {v.active && onWithdraw && <button type="button" className="btn btn-outline btn-sm" disabled={busyId !== null} aria-label={`Remove my upvote from ${v.title}`} onClick={() => withdraw(v)} data-testid={`button-withdraw-vote-${v.id}`}>{busyId === v.id ? 'Removing…' : 'Remove my upvote'}</button>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export interface PoliticalCapitalSummaryViewProps {
  /** Member-only. Omit in public/preview contexts. */
  voteHistory?: PoliticalCapitalVote[] | null;
  onWithdrawVote?: (vote: PoliticalCapitalVote) => Promise<string | void>;
  total: number | null;
  entries: PoliticalCapitalEntry[];
  contributions?: PoliticalCapitalContribution[];
  appeals?: PoliticalCapitalAppeal[];
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  publicAggregate?: {
    enabled: boolean;
    total?: number | null;
    label?: string;
  } | null;
  badges?: string[] | null;
  badgeProgress?: { name: string; earned: number; required: number }[] | null;
  civicAllowance?: { weeklyCap: number; earned: number; remaining: number; timezone: string; weekStart?: string } | null;
  onAppeal?: (entry: PoliticalCapitalEntry | PoliticalCapitalContribution, reason: string) => Promise<void> | void;
  onHide?: () => void;
}

function formattedDate(value?: string | null): string {
  if (!value) return 'Date unknown';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Date unknown';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
}

function signedAmount(value: number): string {
  const display = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(Math.abs(value));
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${display}`;
}

function LedgerSkeleton() {
  const label = useCapitalLabel();
  return (
    <div className="space-y-3" aria-label={`Loading ${label} history`} aria-busy="true" role="status">
      <span className="sr-only">Loading {label} history</span>
      {[0, 1, 2].map((item) => <div className="panel h-24 p-5" key={item}><div className="skel h-4 w-28 mb-3" /><div className="skel h-5 w-3/4" /></div>)}
    </div>
  );
}

function LedgerEntry({ entry, label }: { entry: PoliticalCapitalEntry; label: string }) {
  const positive = entry.amount >= 0;
  const origin = entry.origin === 'community-recognition' || entry.origin === 'Community recognition'
    ? 'Community recognition'
    : entry.origin === 'civic-contribution' || entry.origin === 'Civic contribution' ? 'Civic contribution' : entry.origin;
  return (
    <div className="grid gap-3 border-b border-border py-5 sm:grid-cols-[minmax(0,1fr)_8rem] sm:items-start" data-testid={`capital-entry-${entry.id}`}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="chip">{origin}</span>
          <span className="meta">{formattedDate(entry.date)}</span>
        </div>
        <h3 className="mt-2 font-display text-lg font-semibold leading-snug">{entry.reason || 'Reason not provided'}</h3>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <BadgeCheck size={14} aria-hidden="true" className="text-primary" />
            Evidence: {entry.evidenceLabel || 'Not labelled'}
          </span>
          {entry.actualAward != null || entry.baseAward != null ? (
            <span>
              Award {entry.actualAward != null ? `actual ${signedAmount(entry.actualAward)}` : 'actual not listed'}
              {' · '}
              {entry.baseAward != null ? `base ${signedAmount(entry.baseAward)}` : 'base not listed'}
            </span>
          ) : null}
        </div>
      </div>
      <p className={`font-mono text-xl font-medium tabular-nums sm:text-right ${positive ? 'text-primary' : 'text-foreground'}`} aria-label={`${entry.amount > 0 ? 'Plus' : entry.amount < 0 ? 'Minus' : ''} ${Math.abs(entry.amount)} ${entry.origin}`}>
        <span className="inline-flex items-center gap-1">{positive ? <ArrowUpRight size={16} aria-hidden="true" /> : <ArrowDownRight size={16} aria-hidden="true" />}{signedAmount(entry.amount)}</span>
          <span className="block text-xs font-sans font-normal text-muted-foreground">{label}</span>
      </p>
    </div>
  );
}

function AppealControl({
  target, appeal, onAppeal,
}: {
  target: PoliticalCapitalEntry | PoliticalCapitalContribution;
  appeal?: PoliticalCapitalAppeal;
  onAppeal?: (entry: PoliticalCapitalEntry | PoliticalCapitalContribution, reason: string) => Promise<void> | void;
}) {
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (appeal && ['open', 'reviewing'].includes(appeal.status)) return <p className="meta mt-2" role="status">Review request {appeal.status}.</p>;
  if (appeal) return <p className="hint mt-2" role="status">Review request {appeal.status}: {appeal.response || appeal.reason}</p>;
  if (!onAppeal) return null;
  if (!editing) return <button type="button" className="btn btn-ghost btn-sm mt-2" onClick={() => setEditing(true)}>Ask for a review</button>;
  return <ReadonlyFields><form className="mt-2 max-w-xl space-y-2" onSubmit={async (event) => {
    event.preventDefault();
    setError('');
    if (reason.trim().length < 10) { setError('Add at least 10 characters explaining what needs review.'); return; }
    setBusy(true);
    try { await onAppeal(target, reason.trim()); setEditing(false); setReason(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'The review request could not be saved.'); }
    finally { setBusy(false); }
  }}>
    <label className="label" htmlFor={`capital-appeal-${target.id}`}>Why should this item be reviewed?</label>
    <textarea id={`capital-appeal-${target.id}`} className="input min-h-24" maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} disabled={busy} />
    {error && <p className="err" role="alert">{error}</p>}
    <div className="flex gap-2"><button className="btn btn-ink btn-sm" disabled={busy}>{busy ? 'Saving…' : 'Request review'}</button><button type="button" className="btn btn-ghost btn-sm" onClick={() => { setEditing(false); setReason(''); setError(''); }} disabled={busy}>Cancel</button></div>
  </form></ReadonlyFields>;
}

export function PoliticalCapitalSummaryView({
  total,
  entries,
  contributions = [],
  appeals = [],
  isLoading = false,
  error,
  onRetry,
  publicAggregate,
  badges,
  badgeProgress,
  civicAllowance,
  onAppeal,
  onHide,
  voteHistory,
  onWithdrawVote,
}: PoliticalCapitalSummaryViewProps) {
  const { data: site } = useSite();
  const capitalLabel = (site as unknown as { politicalCapitalLabel?: string } | undefined)?.politicalCapitalLabel || 'Political capital';
  const [originFilter, setOriginFilter] = useState<'all' | 'community-recognition' | 'civic-contribution'>('all');
  const orderedEntries = useMemo(() => [...entries].sort((a, b) => {
    const left = a.date ? new Date(a.date).getTime() : Number.NaN;
    const right = b.date ? new Date(b.date).getTime() : Number.NaN;
    return (Number.isNaN(right) ? 0 : right) - (Number.isNaN(left) ? 0 : left);
  }).filter((entry) => originFilter === 'all' || entry.origin === originFilter), [entries, originFilter]);

  return (
    <section className="mx-auto w-full max-w-5xl px-4 py-8 md:px-8 md:py-12" aria-labelledby="political-capital-title">
      <header className="mb-7 border-b border-border pb-6 md:mb-9">
        <div className="flex flex-wrap items-center gap-2">
          <p className="kicker">Private account · history</p>
          <span className="chip chip-accent">Private total</span>
          {onHide && <button type="button" className="btn btn-ghost btn-sm ml-auto" onClick={onHide}><EyeOff size={14} aria-hidden="true" />Hide this panel</button>}
        </div>
        <h2 id="political-capital-title" className="mt-2 font-display text-3xl md:text-4xl font-semibold">{capitalLabel}</h2>
        <p className="mt-3 max-w-2xl font-serif text-lg leading-relaxed text-muted-foreground">A personal record of civic contributions and community recognition. It describes participation, not the truth of a claim.</p>
      </header>
      {isLoading ? (
        <div className="space-y-6" aria-busy="true">
          <div className="panel p-6"><div className="skel h-3 w-24 mb-4" /><div className="skel h-12 w-36" /></div>
          <LedgerSkeleton />
        </div>
      ) : error ? (
        <div className="panel p-6 md:p-8" role="alert">
          <p className="kicker !text-destructive mb-2">History unavailable</p>
          <h3 className="font-display text-2xl">{capitalLabel} could not be loaded.</h3>
          <p className="mt-2 text-sm text-muted-foreground">{error}</p>
          {onRetry && <button type="button" className="btn btn-outline mt-5" onClick={onRetry}>Try again</button>}
        </div>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(15rem,0.72fr)]">
            <section className="band relative overflow-hidden rounded-sm p-6 md:p-8" aria-label={`Private ${capitalLabel} total`}>
              <Sparkles aria-hidden="true" className="absolute right-6 top-6 text-accent/80" size={20} />
              <p className="kicker">Your private total</p>
              <p className="mt-2 font-display text-5xl font-semibold tabular-nums md:text-6xl">{total == null ? 'Unknown' : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(total)}</p>
              <p className="meta mt-2">{capitalLabel} · visible only in this private summary</p>
            </section>
            <aside className="panel p-5 md:p-6">
              <div className="flex items-start gap-3">
                <CircleHelp size={19} aria-hidden="true" className="mt-0.5 shrink-0 text-primary" />
                <div>
                  <h3 className="font-display text-lg font-semibold">Not a fact-check score</h3>
                  <p className="mt-1 text-sm leading-relaxed text-muted-foreground">Recognition and contribution records do not verify claims. No voter identities or voter-level details are shown here.</p>
                </div>
              </div>
            </aside>
          </div>

          {civicAllowance && <section className="panel mt-5 p-5" aria-label="Civic contribution allowance">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-display text-lg font-semibold">Civic contribution allowance</h3>
              <p className="meta">Week starting {civicAllowance.weekStart || 'unknown'} · {civicAllowance.timezone}</p>
            </div>
            <p className="mt-2 text-sm">Civic awards this week: <strong>{civicAllowance.earned} / {civicAllowance.weeklyCap}</strong> · {civicAllowance.remaining} remaining</p>
            <p className="hint mt-1">This 40-per-week limit applies only to Civic contribution awards. Eligible upvotes continue to earn +1 {capitalLabel} without this limit.</p>
          </section>}

          {(publicAggregate?.enabled || (badges && badges.length > 0)) && (
            <div className="mt-6 grid gap-4 md:grid-cols-2">
              {publicAggregate?.enabled && (
                <section className="panel p-5" aria-label="Optional public aggregate">
                  <p className="kicker">Public aggregate</p>
                  <p className="mt-2 font-display text-2xl">{publicAggregate.total == null ? 'Not available' : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(publicAggregate.total)}</p>
                  <p className="hint mt-1">{publicAggregate.label || 'Aggregate display is separate from your private history.'}</p>
                </section>
              )}
              {badges && badges.length > 0 && (
                <section className="panel p-5" aria-label="Optional badges">
                  <p className="kicker">Badges</p>
                  <ul className="mt-3 flex flex-wrap gap-2">{badges.map((badge) => <li key={badge} className="chip chip-accent"><HandHeart size={12} aria-hidden="true" />{badge}</li>)}</ul>
                </section>
              )}
            </div>
          )}
          {badgeProgress && badgeProgress.length > 0 && (
            <section className="panel mt-5 p-5" aria-label={`${capitalLabel} badge progress`}>
              <h3 className="font-display text-lg font-semibold">Badge progress</h3>
              <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                {badgeProgress.map((badge) => <li key={badge.name} className="flex items-center justify-between gap-3 border-b border-border py-2 text-sm">
                  <span>{badge.name}</span><span className="meta tabular-nums">{Math.min(badge.earned, badge.required)} / {badge.required}</span>
                </li>)}
              </ul>
              <p className="hint mt-2">Badge counts follow their listed criteria and category caps; partial civic awards can still advance eligible progress.</p>
            </section>
          )}

          {contributions.length > 0 && <section className="mt-9" aria-labelledby="civic-activity-history">
            <div className="rule pt-3"><h3 id="civic-activity-history" className="font-display text-2xl">Civic activity records</h3></div>
            <ul className="divide-y divide-border border-y border-border">
              {contributions.map((item) => {
                const appeal = appeals.find((candidate) => candidate.contributionId === item.id);
                return <li key={item.id} className="py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div><p className="kicker">{item.category.replaceAll('-', ' ')} · {item.evidenceLabel}</p><p className="mt-1 text-sm">{item.description}</p><p className="meta mt-1">{formattedDate(item.date)} · {item.completionState}</p></div>
                    <div className="text-right"><span className="chip">{item.status.replaceAll('-', ' ')}</span><p className="mt-2 font-mono text-sm tabular-nums">actual {signedAmount(item.awardedAmount)} · base {signedAmount(item.baseAward ?? 0)}</p></div>
                  </div>
                  {item.reviewReason && <p className="hint mt-2">Reviewer note: {item.reviewReason}</p>}
                  <AppealControl target={item} appeal={appeal} onAppeal={onAppeal} />
                </li>;
              })}
            </ul>
          </section>}

          <section className="mt-9" aria-labelledby="capital-ledger-title">
            <div className="rule pt-3 flex flex-wrap items-baseline justify-between gap-2">
              <h3 id="capital-ledger-title" className="font-display text-2xl">History</h3>
              <p className="meta">{orderedEntries.length} {orderedEntries.length === 1 ? 'entry' : 'entries'}</p>
            </div>
            <div className="field mt-4 max-w-xs">
              <label className="label" htmlFor="capital-origin-filter">Filter by origin</label>
              <select id="capital-origin-filter" className="input" value={originFilter} onChange={(event) => setOriginFilter(event.target.value as typeof originFilter)}>
                <option value="all">All origins</option>
                <option value="community-recognition">Community recognition</option>
                <option value="civic-contribution">Civic contribution</option>
              </select>
            </div>
            {orderedEntries.length === 0 ? (
              <div className="border-y border-border py-8">
                <p className="font-display text-xl">No history entries yet</p>
                <p className="mt-1 font-serif text-lg text-muted-foreground">When an entry is available, its origin, reason, evidence label, and date will be shown here.</p>
              </div>
            ) : (
              <ol className="border-t border-foreground/85">
                {orderedEntries.map((entry) => <li key={entry.id}>
                  <LedgerEntry entry={entry} label={capitalLabel} />
                  {entry.origin === 'community-recognition' && <AppealControl target={entry} appeal={appeals.find((candidate) => candidate.ledgerId === entry.id)} onAppeal={onAppeal} />}
                </li>)}
              </ol>
            )}
          </section>
          {voteHistory && <VoteHistory votes={voteHistory} onWithdraw={onWithdrawVote} />}
          <p className="mt-5 max-w-3xl border-l-2 border-accent/70 pl-4 text-sm leading-relaxed text-muted-foreground">
            Community recognition and Civic contribution are separate origins. {capitalLabel} has no monetary value, cannot be bought or transferred, and does not change anyone’s rights, authority, or access to essential tools.
          </p>
        </>
      )}
    </section>
  );
}
