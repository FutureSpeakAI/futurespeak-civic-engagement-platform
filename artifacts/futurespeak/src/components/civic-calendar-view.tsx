import { useMemo, type ReactNode } from 'react';
import { Accessibility, CalendarDays, Clock3, ExternalLink, MapPin, Radio, Video } from 'lucide-react';
import { Link } from 'wouter';
import { eventSchedule, isValidZone } from '@/lib/tz';

export interface CivicSourceLink {
  label?: string;
  url: string;
}

export interface CivicVenueObservation {
  kind?: 'in-person' | 'remote' | 'hybrid' | string;
  venue?: string;
  remoteUrl?: string;
  note?: string;
}

export interface CivicCalendarRecord {
  id: string;
  title: string;
  body?: string;
  status?: string;
  startsAt?: string | null;
  endsAt?: string | null;
  timezone?: string;
  dateOnly?: string | null;
  href?: string;
  venueOrRemote?: CivicVenueObservation | null;
  type?: string;
  bodyOrOrganizer?: string;
  areaOrJurisdiction?: string;
  access?: {
    watch?: boolean | null;
    speakRemotely?: boolean | null;
    writtenComments?: boolean | null;
  };
  registrationDeadline?: string | null;
  registrationDeadlineDate?: string | null;
  registrationDeadlineLabel?: string;
  accessibilityStatus?: string;
  sourceLinks?: CivicSourceLink[];
  sourceCheckedAt?: string | null;
  uncertaintyLabels?: string[];
  topicTags?: string[];
  /** Source-specific participation routes; absent means unknown, never unavailable. */
  participation?: CivicParticipation | null;
  sourceDeskHref?: string;
  /** A dated deadline, not an attendable meeting: no venue, attendance or join details are shown. */
  isDeadline?: boolean;
}

export interface CivicParticipation {
  observeUrl?: string;
  remoteSpeakingUrl?: string;
  writtenCommentUrl?: string;
  registrationUrl?: string;
  deadline?: string;
  deadlineDate?: string;
  deadlineLabel?: string;
  callbackNote?: string;
  specialMeetingNote?: string;
  accommodationContact?: string;
  preferredAccommodationDate?: string;
  boundaryUrl?: string;
}

function RouteLink({ url, label }: { url?: string; label: string }) {
  return (
    <li className="text-sm">
      {url ? <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-start gap-1.5 text-primary underline underline-offset-2 break-all">{label}<ExternalLink size={13} aria-label="opens in a new tab" className="mt-1 shrink-0" /></a>
        : <span>{label}: <strong className="font-medium">Unknown</strong></span>}
    </li>
  );
}

function ymd(value?: string) {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T12:00:00Z`)) : null;
}

function ParticipationRoutes({ p, timezone }: { p: CivicParticipation; timezone?: string }) {
  const deadline = formatWhen(p.deadline, timezone, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) ?? ymd(p.deadlineDate);
  const preferred = ymd(p.preferredAccommodationDate);
  return (
    <div className="rule-thin mt-5 pt-4">
      <p className="hint">Routes listed by the source</p>
      <ul className="mt-2 space-y-1.5">
        <RouteLink url={p.observeUrl} label="Observe" />
        <RouteLink url={p.remoteSpeakingUrl} label="Speak remotely" />
        <RouteLink url={p.writtenCommentUrl} label="Written comment" />
        <RouteLink url={p.registrationUrl} label="Register to speak" />
      </ul>
      {(p.deadlineLabel || deadline) && <p className="mt-2 text-sm">Participation deadline: <strong className="font-medium">{[p.deadlineLabel, deadline].filter(Boolean).join(' · ')}</strong></p>}
      {p.callbackNote && <p className="mt-2 text-sm">{p.callbackNote}</p>}
      {p.specialMeetingNote && <p className="mt-2 text-sm">{p.specialMeetingNote}</p>}
      <p className="mt-2 text-sm">Accommodation contact: <strong className="font-medium">{p.accommodationContact || 'Unknown'}</strong></p>
      {preferred && <p className="hint">The source asks for requests by {preferred}; later requests can still be made to this contact.</p>}
      {p.boundaryUrl && <p className="mt-2 text-sm"><a href={p.boundaryUrl} target="_blank" rel="noopener noreferrer" className="text-primary underline">Official boundary lookup</a> <span className="hint">(official site; this site does not collect addresses)</span></p>}
    </div>
  );
}

export interface CivicCalendarViewProps {
  events: CivicCalendarRecord[];
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  title?: string;
  description?: string;
  grouping?: 'list' | 'week' | 'month';
  /** Optional inline controls rendered inside each event card (e.g. reminders on the civic desk). */
  renderExtra?: (event: CivicCalendarRecord) => ReactNode;
}

const UNKNOWN = 'Not listed';

function validDate(value?: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatWhen(value: string | null | undefined, timezone?: string, options?: Intl.DateTimeFormatOptions): string | null {
  const date = validDate(value);
  if (!date) return null;
  try {
    return new Intl.DateTimeFormat(undefined, { ...options, timeZone: timezone || undefined }).format(date);
  } catch {
    return new Intl.DateTimeFormat(undefined, options).format(date);
  }
}

function dateTimeLabel(event: CivicCalendarRecord): string {
  if (event.dateOnly && /^\d{4}-\d{2}-\d{2}$/.test(event.dateOnly)) {
    const date = validDate(`${event.dateOnly}T12:00:00Z`);
    const day = date ? new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(date) : null;
    if (day) return `${event.isDeadline ? 'Due ' : ''}${day} · Time not listed`;
  }
  const date = formatWhen(event.startsAt, event.timezone, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const time = formatWhen(event.startsAt, event.timezone, { hour: 'numeric', minute: '2-digit', timeZoneName: event.timezone ? 'short' : undefined });
  if (!date) return 'Date and time not confirmed';
  if (event.isDeadline) return `Due ${date} · ${time ?? 'Time not listed'}`;
  // Match event details and RSVP: include each endpoint's UTC offset for DST changes.
  // Preserve date-only, deadline and unconfirmed-time handling above.
  if (event.timezone && isValidZone(event.timezone) && validDate(event.startsAt)) {
    const end = validDate(event.endsAt);
    const schedule = eventSchedule({startsAt:event.startsAt,endsAt:end ? event.endsAt : null,timezone:event.timezone});
    return schedule.label + (end ? '' : ' · End time not listed');
  }
  const end = formatWhen(event.endsAt, event.timezone, { hour: 'numeric', minute: '2-digit', timeZoneName: event.timezone ? 'short' : undefined });
  return `${date} · ${time ?? 'Start time not listed'}${end ? ` – ${end}` : ' · End time not listed'}`;
}

function LoadingCalendar() {
  return (
    <div className="space-y-4" aria-label="Loading civic calendar" aria-busy="true" role="status">
      <span className="sr-only">Loading civic calendar</span>
      {[0, 1, 2].map((row) => (
        <div className="panel p-5 md:p-6" key={row}>
          <div className="skel h-3 w-28 mb-4" />
          <div className="skel h-7 w-4/5 mb-3" />
          <div className="skel h-4 w-full mb-2" />
          <div className="skel h-4 w-2/3" />
        </div>
      ))}
    </div>
  );
}

function AccessFact({ allowed, label }: { allowed?: boolean | null; label: string }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      <span aria-hidden="true" className={`mt-[0.55rem] h-1.5 w-1.5 shrink-0 rounded-full ${allowed === true ? 'bg-accent' : allowed === false ? 'bg-muted-foreground/50' : 'bg-amber-700/70'}`} />
      <span>{label}: <strong className="font-medium">{allowed === true ? 'Listed' : allowed === false ? 'Not listed as available' : 'Unknown'}</strong></span>
    </li>
  );
}

function CalendarEvent({ event, extra }: { event: CivicCalendarRecord; extra?: ReactNode }) {
  const where = event.venueOrRemote;
  const deadline = formatWhen(event.registrationDeadline, event.timezone, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    ?? (event.registrationDeadlineDate && /^\d{4}-\d{2}-\d{2}$/.test(event.registrationDeadlineDate)
      ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${event.registrationDeadlineDate}T12:00:00Z`))
      : null);
  const checked = formatWhen(event.sourceCheckedAt, event.timezone, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const locationText = [where?.venue, where?.remoteUrl ? 'Remote option listed' : null].filter(Boolean).join(' · ');
  const uncertain = event.uncertaintyLabels ?? [];
  return (
    <article className="panel overflow-hidden" data-testid={`calendar-event-${event.id}`}>
      <div className="grid md:grid-cols-[minmax(0,1fr)_15rem]">
        <div className="p-5 md:p-7">
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <span className="chip chip-accent">{event.type || 'Type not listed'}</span>
            {event.status && <span className="chip">{event.status}</span>}
            {event.areaOrJurisdiction && <span className="chip">{event.areaOrJurisdiction}</span>}
          </div>
          <h3 className="font-display text-2xl md:text-[1.8rem] leading-tight font-semibold">
            {event.href ? <Link href={event.href} className="hover:text-primary underline-offset-4 hover:underline">{event.title || 'Untitled meeting'}</Link> : (event.title || 'Untitled meeting')}
          </h3>
          <p className="meta mt-3 flex items-start gap-2">
            <CalendarDays size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-primary" />
            <time dateTime={validDate(event.startsAt)?.toISOString()}>{dateTimeLabel(event)}</time>
          </p>
          {!event.isDeadline && <p className="meta mt-2 flex items-start gap-2">
            {where?.remoteUrl ? <Video size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-primary" /> : where?.venue ? <MapPin size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-primary" /> : <Radio size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-primary" />}
            <span>{locationText || UNKNOWN}{where?.note ? ` · ${where.note}` : ''}</span>
          </p>}
          <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <div><dt className="hint">Organizer / body</dt><dd className="font-medium">{event.bodyOrOrganizer || UNKNOWN}</dd></div>
            <div><dt className="hint">Jurisdiction / area</dt><dd className="font-medium">{event.areaOrJurisdiction || UNKNOWN}</dd></div>
            <div><dt className="hint">Timezone</dt><dd className="font-medium">{event.timezone || 'Not confirmed'}</dd></div>
            <div><dt className="hint">Accessibility</dt><dd className="inline-flex items-center gap-1.5 font-medium"><Accessibility size={14} aria-hidden="true" />{event.accessibilityStatus || 'Status unknown'}</dd></div>
          </dl>
          {event.body && <p className="mt-4 font-serif text-[1.05rem] leading-relaxed text-foreground/80 whitespace-pre-wrap">{event.body}</p>}
          {uncertain.length > 0 && (
            <div className="mt-5 rounded-sm border border-amber-800/25 bg-amber-700/[0.06] p-3" aria-label="Uncertainty notes">
              <p className="kicker !text-amber-800 mb-2">Details to confirm</p>
              <ul className="flex flex-wrap gap-2">{uncertain.map((label) => <li key={label}><span className="chip chip-warn">{label}</span></li>)}</ul>
            </div>
          )}
        </div>
        <aside className="border-t md:border-t-0 md:border-l border-border bg-muted/35 p-5 md:p-6">
          {event.isDeadline ? <p className="hint">Deadline listing. Follow the official source for how to act before it passes.</p> : <>
          <p className="kicker mb-3">Ways to take part</p>
          <ul className="space-y-2.5">
            <AccessFact allowed={event.access?.watch} label="Watch" />
            <AccessFact allowed={event.access?.speakRemotely} label="Speak remotely" />
            <AccessFact allowed={event.access?.writtenComments} label="Written comments" />
          </ul>
          <div className="rule-thin mt-5 pt-4">
            <p className="hint">Registration deadline</p>
            <p className="mt-1 inline-flex items-start gap-2 text-sm font-medium">
              <Clock3 size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-primary" />
              {event.registrationDeadlineLabel || deadline || 'No deadline listed'}
            </p>
          </div>
          {event.participation && <ParticipationRoutes p={event.participation} timezone={event.timezone} />}
          </>}
          <div className="rule-thin mt-5 pt-4">
            <p className="hint">Source check</p>
            <p className="mt-1 text-sm">{checked ? `Checked ${checked}` : 'Not checked / time unknown'}</p>
            {event.sourceLinks?.length ? (
              <ul className="mt-3 space-y-2">
                {event.sourceLinks.map((source, index) => (
                  <li key={`${source.url}-${index}`}>
                    <a href={source.url} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-start gap-1.5 text-sm text-primary underline underline-offset-2 break-all">
                      <span>{source.label || source.url}</span><ExternalLink size={13} aria-label="opens in a new tab" className="mt-1 shrink-0" />
                    </a>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-1 text-sm text-muted-foreground">No source links provided.</p>}
            {event.sourceDeskHref && <Link href={event.sourceDeskHref} className="mt-3 inline-block text-sm text-primary underline">Source desk</Link>}
          </div>
        </aside>
      </div>
      {extra && <div className="border-t border-border px-5 py-4 md:px-7">{extra}</div>}
    </article>
  );
}

export function CivicCalendarView({
  events,
  isLoading = false,
  error,
  onRetry,
  title = 'Civic calendar',
  description = 'Meeting details are shown as provided. Unknown times, access details, or sources stay marked as unknown.',
  grouping = 'list',
  renderExtra,
}: CivicCalendarViewProps) {
  const sortedEvents = useMemo(() => [...events].sort((a, b) => {
    const aTime = validDate(a.startsAt)?.getTime() ?? (a.dateOnly ? validDate(`${a.dateOnly}T12:00:00Z`)?.getTime() : null) ?? Number.MAX_SAFE_INTEGER;
    const bTime = validDate(b.startsAt)?.getTime() ?? (b.dateOnly ? validDate(`${b.dateOnly}T12:00:00Z`)?.getTime() : null) ?? Number.MAX_SAFE_INTEGER;
    return aTime - bTime;
  }), [events]);
  const grouped = useMemo(() => {
    if (grouping === 'list') return [{ label: '', events: sortedEvents }];
    const groups = new Map<string, CivicCalendarRecord[]>();
    for (const event of sortedEvents) {
      const raw = event.startsAt || (event.dateOnly ? `${event.dateOnly}T12:00:00Z` : '');
      const date = validDate(raw);
      if (!date) {
        const key = grouping === 'week' ? 'Date not confirmed' : 'Month not confirmed';
        groups.set(key, [...(groups.get(key) ?? []), event]);
        continue;
      }
      const format = new Intl.DateTimeFormat('en-CA', { timeZone: event.timezone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' });
      const parts = Object.fromEntries(format.formatToParts(date).map((part) => [part.type, part.value]));
      let key = `${parts.year}-${parts.month}`;
      if (grouping === 'week') {
        const localDate = new Date(`${parts.year}-${parts.month}-${parts.day}T12:00:00Z`);
        localDate.setUTCDate(localDate.getUTCDate() - ((localDate.getUTCDay() + 6) % 7));
        key = localDate.toISOString().slice(0, 10);
      }
      groups.set(key, [...(groups.get(key) ?? []), event]);
    }
    return [...groups.entries()].map(([key, groupEvents]) => ({
      label: key === 'Date not confirmed' || key === 'Month not confirmed' ? key : grouping === 'month'
        ? new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${key}-01T12:00:00Z`))
        : `Week of ${new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${key}T12:00:00Z`))}`,
      events: groupEvents,
    }));
  }, [grouping, sortedEvents]);
  return (
    <section className="mx-auto w-full max-w-5xl px-4 py-8 md:px-8 md:py-12" aria-labelledby="civic-calendar-title">
      <header className="mb-7 border-b border-border pb-6 md:mb-9">
        <p className="kicker mb-2">Civic life · calendar</p>
        <h2 id="civic-calendar-title" className="font-display text-3xl md:text-4xl font-semibold">{title}</h2>
        <p className="mt-3 max-w-2xl font-serif text-lg leading-relaxed text-muted-foreground">{description}</p>
      </header>
      {isLoading ? <LoadingCalendar /> : error ? (
        <div className="panel p-6 md:p-8" role="alert">
          <p className="kicker !text-destructive mb-2">Calendar unavailable</p>
          <h3 className="font-display text-2xl">The meeting list could not be shown.</h3>
          <p className="mt-2 text-sm text-muted-foreground">{error}</p>
          {onRetry && <button type="button" className="btn btn-outline mt-5" onClick={onRetry}>Try loading again</button>}
        </div>
      ) : sortedEvents.length === 0 ? (
        <div className="panel border-dashed p-8 text-center md:p-12">
          <CalendarDays size={24} aria-hidden="true" className="mx-auto text-primary" />
          <h3 className="mt-4 font-display text-2xl">No meetings listed</h3>
          <p className="mx-auto mt-2 max-w-md font-serif text-lg text-muted-foreground">When calendar records are available, their details and source checks will appear here.</p>
        </div>
      ) : (
        <div className="space-y-7" aria-label={`${sortedEvents.length} civic meetings`}>
          {grouped.map((group) => <section key={group.label || 'chronological'}>
            {group.label && <h3 className="mb-3 font-display text-xl font-semibold">{group.label}</h3>}
            <div className="space-y-4">{group.events.map((event) => <CalendarEvent key={event.id} event={event} extra={renderExtra?.(event)} />)}</div>
          </section>)}
        </div>
      )}
    </section>
  );
}
