import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Page, PageHead, Notice, Skeleton, ErrorState, Empty } from '@/components/shell';
import { useAct } from '@/lib/fs';

/* Reference drafts inside the read-only preview frame. Only the prepared, nonpersonal installation
   pages are real approved reference drafts; eligibility rows are three fictional examples.
   No member or applicant records and no source history are read or shown here. */
type RefPage = { slug?: string; title: string; body: string; status?: string; version?: string | number };
type RefData = { pages?: RefPage[]; eligibility?: unknown[] };

const internalPath = /(?:\.local\/|attached_assets\/|generated-artifacts\/|\/home\/runner\/)/;
const memo = /implementation handoff|handoff update|content packet/i;

function useReferenceDrafts() {
  const { run } = useAct();
  return useQuery<RefData>({
    queryKey: ['action-desk', 'reference-drafts'],
    staleTime: 30_000,
    queryFn: async () => {
      const r = await run('reference-drafts', undefined, {});
      if (!r.ok) throw Object.assign(new Error(r.message || 'Reference drafts could not be loaded.'), { status: 403 });
      return (r.data ?? {}) as RefData;
    },
  });
}

function inline(s: string): ReactNode[] {
  return s.split(/(\[[^\]]+\]\(https:\/\/[^)\s]+\)|\*\*[^*]+\*\*|https:\/\/[^\s<>)\]]+)/g).map((part, j) => {
    const link = part.match(/^\[([^\]]+)\]\((https:\/\/[^)\s]+)\)$/);
    if (link) return <a key={j} className="underline" href={link[2]} target="_blank" rel="noopener noreferrer">{link[1]}</a>;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={j}>{part.slice(2, -2)}</strong>;
    if (/^https:\/\//.test(part)) return <a key={j} className="underline" href={part} target="_blank" rel="noopener noreferrer">{part}</a>;
    // Strip leftover Markdown markers so no raw syntax reaches the reader.
    return part.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '').replace(/`/g, '').replace(/^>\s?/, '');
  });
}

function Text({ text }: { text: string }) {
  const lines = text.split('\n').filter((l) => !internalPath.test(l) && !memo.test(l));
  const blocks: ReactNode[] = [];
  const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((s) => s.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith('|') && /^\s*\|?[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      const head = cells(line), rows: string[][] = [];
      i += 2;
      for (; i < lines.length && lines[i].trim().startsWith('|'); i++) rows.push(cells(lines[i]));
      i--;
      blocks.push(
        <div key={i} className="relative max-w-full overflow-x-auto rounded border border-border focus:outline-none focus-visible:ring-2 focus-visible:ring-ring" role="region" aria-label="Draft reference table" tabIndex={0}>
          <table className="w-full min-w-[48rem] text-sm text-left border-collapse">
            <thead><tr>{head.map((h, j) => <th key={j} scope="col" className="border p-2 bg-muted/60">{inline(h)}</th>)}</tr></thead>
            <tbody>{rows.map((r, n) => <tr key={n}>{r.map((c, j) => <td key={j} className="border p-2 align-top">{inline(c)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
    } else if (/^#{1,6}\s/.test(line)) blocks.push(<h3 key={i} className="text-lg font-semibold pt-3">{inline(line.replace(/^#{1,6}\s+/, ''))}</h3>);
    else if (/^\s*(?:-{3,}|\*{3,})\s*$/.test(line)) continue;
    else if (line.trim()) blocks.push(<p key={i}>{inline(line)}</p>);
  }
  return <div className="space-y-2 break-words min-w-0">{blocks}</div>;
}

function Records({ rows }: { rows: RefPage[] }) {
  const shown = rows.filter((r) => !memo.test(r.title) && !internalPath.test(r.title));
  if (!shown.length) return <Empty title="No prepared reference draft in this section" body="Nothing approved for reference matches this area yet." />;
  return (
    <div className="space-y-5">
      {shown.map((row, i) => (
        <article key={row.slug || i} className="border rounded-lg p-5 min-w-0" data-testid={`article-reference-${row.slug || i}`}>
          <p className="text-sm text-muted-foreground">Prepared reference draft · {row.status || 'draft'}{row.version !== undefined && row.version !== '' ? ` · version ${row.version}` : ''} · not published</p>
          <h3 className="text-xl font-semibold my-3">{row.title}</h3>
          <div className="font-serif"><Text text={row.body} /></div>
        </article>
      ))}
    </div>
  );
}

function Details({ rows }: { rows: unknown[] }) {
  function value(v: unknown): ReactNode {
    if (v === null || v === undefined) return <span>Not established</span>;
    if (typeof v === 'string') return internalPath.test(v) ? null : <Text text={v} />;
    if (Array.isArray(v)) return <ul className="list-disc pl-5 space-y-2">{v.map((x, i) => <li key={i}>{value(x)}</li>)}</ul>;
    if (typeof v === 'object') return (
      <dl className="space-y-3">
        {Object.entries(v as Record<string, unknown>)
          .filter(([k, x]) => !['id', 'sha256', 'sourcePath', 'filePath'].includes(k) && !(typeof x === 'string' && internalPath.test(x)))
          .map(([k, x]) => <div key={k}><dt className="font-semibold capitalize">{k.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ')}</dt><dd className="mt-1">{value(x)}</dd></div>)}
      </dl>
    );
    return <span>{String(v)}</span>;
  }
  if (!rows.length) return <Empty title="No examples available" />;
  return <div className="space-y-4">{rows.map((row, i) => <section key={i} className="border rounded-lg p-4 break-words text-sm">{value(row)}</section>)}</div>;
}

type Section = 'town-hall' | 'civic-calendar' | 'drafts' | 'eligibility-examples';
const META: Record<Section, { title: string; lede: string; notice: ReactNode; tone: 'info' | 'warn' }> = {
  'town-hall': { title: 'Town hall reference', lede: 'Prepared installation draft for the town hall, shown as written for review.', tone: 'warn', notice: 'Prepared reference draft, approved as nonpersonal installation text. Not published. Official participation is not established.' },
  'civic-calendar': { title: 'Civic calendar reference', lede: 'Prepared calendar and participation drafts.', tone: 'info', notice: 'Prepared reference draft. Not an official meeting schedule; future meeting dates have not been verified.' },
  drafts: { title: 'Prepared drafts', lede: 'Every prepared installation page approved for reference.', tone: 'info', notice: 'Prepared, nonpersonal installation drafts approved for reference. None of these pages is published.' },
  'eligibility-examples': { title: 'Eligibility examples', lede: 'Three fictional applicants showing how outcomes are explained.', tone: 'info', notice: 'Fictional applicant, reviewer and outcome examples only. No real evidence, identities, uploads, review actions or approval powers are available here.' },
};

export function ReferenceDraftsPage({ section }: { section: Section }) {
  const q = useReferenceDrafts();
  const m = META[section];
  const pages = q.data?.pages ?? [];
  const rows = section === 'town-hall' ? pages.filter((r) => /town.?hall/i.test(r.slug || '') || /town hall/i.test(r.title))
    : section === 'civic-calendar' ? pages.filter((r) => /calendar|participat/i.test(r.slug || ''))
    : pages;
  return (
    <Page>
      <PageHead kicker="Reference draft" title={m.title} lede={m.lede} />
      <Notice tone={m.tone}>{m.notice}</Notice>
      <div className="mt-6" data-testid="prepared-reference-reader">
        {q.isLoading ? <Skeleton lines={6} />
          : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} title="Reference drafts could not be loaded" />
          : section === 'eligibility-examples' ? <Details rows={q.data?.eligibility ?? []} />
          : <Records rows={rows} />}
      </div>
    </Page>
  );
}

export const TownHallReference = () => <ReferenceDraftsPage section="town-hall" />;
export const CivicCalendarReference = () => <ReferenceDraftsPage section="civic-calendar" />;
export const PreparedDraftsReference = () => <ReferenceDraftsPage section="drafts" />;
export const EligibilityExamplesReference = () => <ReferenceDraftsPage section="eligibility-examples" />;
