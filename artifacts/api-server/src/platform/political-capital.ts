import { z } from "zod";
import { assert, audit, query, transaction, uid } from "./database";
import { privileged, requireActor, type Actor } from "./auth";
import { record, readable } from "./content";
import type { PoolClient } from "pg";

const RULE_VERSION = "political-capital-1.1";
const categories = {
  "publish-blog": { amount: 10, period: "week", limit: 2, review: false },
  "helpful-comment": { amount: 2, period: "week", limit: 3, review: true },
  "follow-meeting": { amount: 3, period: "week", limit: 2, review: false },
  "community-event": { amount: 2, period: "month", limit: 2, review: false },
  "meeting-notes": { amount: 5, period: "week", limit: 2, review: true },
  "public-comment": { amount: 5, period: "month", limit: 2, review: false },
  "petition-action": { amount: 5, period: "month", limit: 2, review: false },
  "public-record-request": { amount: 5, period: "month", limit: 1, review: false },
  "substantive-followup": { amount: 5, period: "month", limit: 2, review: true },
  "accessibility-contribution": { amount: 5, period: "month", limit: 2, review: true },
  "civic-record-correction": { amount: 3, period: "week", limit: 2, review: true },
} as const;
type CivicCategory = keyof typeof categories;
type Origin = "community-recognition" | "civic-contribution";

async function configuredCapitalLabel(client?: PoolClient) {
  const [row] = await query("SELECT coalesce(nullif(data->>'politicalCapitalLabel',''),'Political capital') AS label FROM installation WHERE id=1", [], client);
  return String(row?.label || "Political capital");
}

function requireEligibleMember(who: Actor) {
  assert(who.status === "active" && who.emailVerified && who.approval === "approved", 403,
    "Verified email and approved membership are required to earn or view private rewards.");
}

function validActivityDate(input?: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  const value = input || today;
  assert(/^\d{4}-\d{2}-\d{2}$/.test(value), 400, "Use a calendar date in YYYY-MM-DD format.");
  const parsed = new Date(`${value}T12:00:00Z`);
  assert(!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value, 400, "Choose a valid calendar date.");
  assert(value <= today, 400, "A future activity cannot earn an award.");
  return value;
}

function periods(day: string) {
  const date = new Date(`${day}T12:00:00Z`);
  const weekday = date.getUTCDay();
  date.setUTCDate(date.getUTCDate() - ((weekday + 6) % 7));
  return { week: date.toISOString().slice(0, 10), month: `${day.slice(0, 7)}-01` };
}

// SQL DATE values are parsed at the Node process's local midnight, not UTC.
// Preserve their calendar components rather than shifting the award period.
function civicDateOnly(value: string | Date) {
  if (!(value instanceof Date)) return String(value).slice(0, 10);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

function civicRow(row: any) {
  if (!row) return row;
  return { ...row, activity_date: civicDateOnly(row.activity_date),
    period_week: civicDateOnly(row.period_week), period_month: civicDateOnly(row.period_month) };
}

async function writeLedger(
  userId: string, origin: Origin, amount: number, sourceKey: string, reason: string,
  evidenceKey: string | null, evidenceLabel: string | null, baseAmount: number | null,
  activityDate: string, client: PoolClient,
) {
  if (!amount) return;
  await query(`INSERT INTO political_capital_ledger
      (id,user_id,origin,amount,source_key,evidence_key,evidence_label,reason,base_amount,activity_date,rule_version)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT(source_key) DO NOTHING`,
  [uid(), userId, origin, amount, sourceKey, evidenceKey, evidenceLabel, reason, baseAmount, activityDate, RULE_VERSION], client);
}

async function notifyCapital(userId: string, recordId: string, eventKey: string, client: PoolClient) {
  // Capital updates are private in-app notices only; this path never queues email.
  await query(`INSERT INTO notifications(id,user_id,record_id,type,event_key)
    SELECT $1,user_id,$2,'political-capital',$3 FROM membership
    WHERE user_id=$4 AND status='active' AND coalesce((preferences->>'politicalCapital')::boolean,true)
    ON CONFLICT(user_id,event_key) DO NOTHING`, [uid(), recordId, eventKey, userId], client);
}

function contributionMessage(row: any, label: string) {
  const amount = Number(row.awarded_amount || 0);
  if (row.status === "pending-review") return `Your activity is saved privately for review. No ${label} has been awarded yet.`;
  if (amount === 0) return "Your activity is recorded privately. You reached the applicable civic-award limit; upvotes remain separate.";
  return `Your activity is recorded. You earned ${amount} ${label}.`;
}

async function awardCivicRow(row: any, client: PoolClient) {
  // Different evidence rows still share the same member's category/week caps.
  // Serialize the balance calculation, not just duplicate evidence inserts.
  await query("SELECT user_id FROM membership WHERE user_id=$1 FOR UPDATE", [row.user_id], client);
  const rule = categories[row.category as CivicCategory];
  assert(rule, 400, "This activity does not have an earning rule.");
  const activityDate = civicDateOnly(row.activity_date);
  const period = periods(activityDate);
  const periodColumn = rule.period === "week" ? "period_week" : "period_month";
  const periodValue = rule.period === "week" ? period.week : period.month;
  const [{ count }] = await query(
    `SELECT count(*)::int AS count FROM civic_contributions
     WHERE user_id=$1 AND category=$2 AND ${periodColumn}=$3 AND status<>'declined' AND id<>$4`,
    [row.user_id, row.category, periodValue, row.id], client,
  );
  const categoryAvailable = Number(count) < rule.limit;
  const [{ civicTotal }] = await query(
    `SELECT coalesce(sum(amount),0)::int AS "civicTotal" FROM political_capital_ledger
     WHERE user_id=$1 AND origin='civic-contribution'
       AND date_trunc('week',activity_date::timestamp)=date_trunc('week',$2::date::timestamp)`,
    [row.user_id, period.week], client,
  );
  const amount = categoryAvailable ? Math.max(0, Math.min(rule.amount, 40 - Number(civicTotal))) : 0;
  const status = "awarded";
  await query(`UPDATE civic_contributions SET status=$2,base_amount=$3,awarded_amount=$4,badge_eligible=$5,
      period_week=$6,period_month=$7,version=version+1,updated_at=now()
    WHERE id=$1`, [row.id, status, rule.amount, amount, categoryAvailable, period.week, period.month], client);
  if (amount > 0) {
    await writeLedger(row.user_id, "civic-contribution", amount, `civic:${row.id}:award-v1`,
      `${row.category.replaceAll("-", " ")} contribution`, row.evidence_key, row.evidence_label,
      rule.amount, activityDate, client);
  }
  return { ...civicRow(row), status, base_amount: rule.amount, awarded_amount: amount,
    period_week: period.week, period_month: period.month };
}

async function insertCivicContribution(who: Actor, input: any, reviewer: string | null = null, client?: PoolClient): Promise<any> {
  if (!client) return transaction((c) => insertCivicContribution(who, input, reviewer, c));
  const data = z.object({
    category: z.enum(Object.keys(categories) as [CivicCategory, ...CivicCategory[]]),
    evidenceKey: z.string().trim().min(1).max(200),
    description: z.string().trim().min(5).max(2000),
    activityDate: z.string().optional(),
    completionState: z.enum(["prepared", "submitted", "delivered", "reviewed"]).default("reviewed"),
    evidenceLabel: z.enum(["recorded-by-site", "self-reported", "corroborated"]).default("self-reported"),
    eventId: z.string().max(200).optional(),
    participationMethod: z.enum(["in-person", "remote", "recording", "accessible-remote"]).optional(),
    petitionKey: z.string().trim().min(1).max(200).optional(),
    subjectKey: z.string().trim().min(1).max(200).optional(),
  }).strict().parse(input);
  requireEligibleMember(who);
  assert(data.evidenceLabel==="self-reported"||reviewer!==null,403,"Only the site workflow or an authorized independent review can corroborate evidence. Your own submission is labeled self-reported.");
  const rule = categories[data.category];
  assert(data.category !== "publish-blog" && data.category !== "helpful-comment", 400,
    "This activity is recorded through the publishing or reviewer workflow.");
  if (data.category === "petition-action") assert(data.petitionKey, 400, "Choose the petition this activity concerns.");
  if (data.category === "substantive-followup") assert(data.subjectKey, 400, "Link the civic question this update follows.");
  if (["follow-meeting", "community-event"].includes(data.category)) {
    assert(data.eventId && data.participationMethod, 400, "Link the published event and record how you took part.");
  }
  if (["public-comment", "public-record-request"].includes(data.category)) {
    assert(["submitted", "delivered"].includes(data.completionState), 400, "Preparation alone is not a completed submission.");
  }
  const activityDate = validActivityDate(data.activityDate);
  const period = periods(activityDate);
  if (data.eventId) {
    const event = await record(data.eventId, client);
    assert(event.kind === "event" && event.status === "published" && !event.demonstration && readable(who, event), 404, "The event is unavailable.");
    assert(event.data.startsAt && new Date(event.data.startsAt) <= new Date(), 409, "A future or date-only event cannot be recorded as completed participation.");
    assert(["follow-meeting", "community-event"].includes(data.category), 400, "Only meeting or community participation can be linked to an event.");
    const eventType = String(event.data.eventType || "");
    const isGovernment = eventType === "government-meeting";
    const isCommunityEvent = ["club-social", "community-event", "training"].includes(eventType);
    assert((isGovernment && data.category === "follow-meeting") || (isCommunityEvent && data.category === "community-event"), 400,
      "Choose the civic activity category that matches the event type.");
  }
  const draft = await query(`INSERT INTO civic_contributions
      (id,user_id,category,evidence_key,event_id,participation_method,petition_key,subject_key,description,evidence_label,completion_state,status,
       activity_date,period_week,period_month,rule_version)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
    ON CONFLICT DO NOTHING RETURNING *`,
  [uid(), who.id, data.category, data.evidenceKey, data.eventId || null, data.participationMethod || null, data.petitionKey || null, data.subjectKey || null,
    data.description, data.evidenceLabel, data.completionState, rule.review ? "pending-review" : "awarded",
    activityDate, period.week, period.month, RULE_VERSION], client);
  let row = civicRow(draft[0]);
  if (!row) {
    row = (await query("SELECT * FROM civic_contributions WHERE user_id=$1 AND evidence_key=$2 FOR UPDATE", [who.id, data.evidenceKey], client))[0];
    if (!row && data.eventId) row = (await query("SELECT * FROM civic_contributions WHERE user_id=$1 AND category=$2 AND event_id=$3", [who.id, data.category, data.eventId], client))[0];
    if (!row && data.petitionKey) row = (await query("SELECT * FROM civic_contributions WHERE user_id=$1 AND category='petition-action' AND petition_key=$2 FOR UPDATE", [who.id, data.petitionKey], client))[0];
    if (!row && data.subjectKey) row = (await query("SELECT * FROM civic_contributions WHERE user_id=$1 AND subject_key=$2", [who.id, data.subjectKey], client))[0];
    assert(row, 409, "This activity already exists under another civic category.");
    if (data.category === "petition-action" && row.category === data.category
      && row.petition_key === data.petitionKey && row.status === "awarded"
      && row.completion_state === "prepared" && ["submitted", "delivered"].includes(data.completionState)) {
      // The member explicitly records a later action; this is self-report,
      // not external dispatch or an independently verified receipt.
      [row] = await query(`UPDATE civic_contributions SET completion_state=$2,
        evidence_label='self-reported',version=version+1,updated_at=now()
        WHERE id=$1 AND completion_state='prepared' RETURNING *`,
      [row.id, data.completionState], client);
      await audit(who.id, "civic-contribution.petition-stage", row.id,
        { completionState: data.completionState, evidenceLabel: "self-reported", additionalAward: 0 }, client);
    }
    return { ...civicRow(row), duplicate: true, message: contributionMessage(row, await configuredCapitalLabel(client)) };
  }
  if (rule.review) {
    await audit(who.id, "civic-contribution.submitted", row.id, { category: row.category, evidenceLabel: row.evidence_label }, client);
    return { ...row, message: contributionMessage(row, await configuredCapitalLabel(client)) };
  }
  const awarded = await awardCivicRow(row, client);
  await audit(who.id, "civic-contribution.recorded", row.id, { category: row.category, amount: awarded.awarded_amount, evidenceLabel: row.evidence_label }, client);
  return { ...awarded, message: contributionMessage(awarded, await configuredCapitalLabel(client)) };
}

async function voteAction(who: Actor, id: string, enabled: boolean) {
  requireEligibleMember(who);
  const result = await transaction(async (client) => {
    if (!enabled) {
      // Withdrawing one's own vote must not require access to text that was
      // later removed. Resolve only this voter's private state; never disclose
      // the hidden record, author, title, or other voters/counts.
      const [owned] = await query(`SELECT v.* FROM political_capital_votes v
        WHERE v.voter_id=$1 AND (v.id=$2 OR v.record_id=$2 OR v.canonical_id IN
          (SELECT c.author_id||':'||coalesce(c.data->>'canonicalContributionId',c.id)
           FROM content c WHERE c.id=$2 AND c.author_id IS NOT NULL))
        ORDER BY v.id LIMIT 1 FOR UPDATE`, [who.id, id], client);
      if (owned) {
        const delta = owned.effective && owned.author_id ? -1 : 0;
        let version = owned.version;
        if (owned.active || owned.effective) {
          const [updated] = await query(`UPDATE political_capital_votes SET active=false,effective=false,
            version=version+1,updated_at=now() WHERE id=$1 RETURNING version`, [owned.id], client);
          version = updated.version;
        }
        if (delta) {
          await writeLedger(owned.author_id, "community-recognition", delta, `vote:${owned.id}:${version}`,
            "An upvote was removed", owned.record_id, "recorded-by-site", null, validActivityDate(), client);
          if (owned.record_id) await notifyCapital(owned.author_id, owned.record_id, `capital:${owned.id}:${version}`, client);
        }
        await query(`DELETE FROM interactions WHERE user_id=$1 AND type='upvote'
          AND (record_id=$2 OR record_id IN(SELECT c.id FROM content c
            WHERE c.author_id||':'||coalesce(c.data->>'canonicalContributionId',c.id)=$3))`,
        [who.id, owned.record_id, owned.canonical_id], client);
        return { active: false, effective: false, delta, label: await configuredCapitalLabel(client) };
      }
    }
    let row = await record(id, client);
    assert(["article", "topic", "comment", "issue-update"].includes(row.kind)
      && ["published", "locked"].includes(row.status) && !row.demonstration && row.author_id,
    404, "Only another member's published contribution can receive an upvote.");
    assert(row.author_id !== who.id, 400, "You cannot upvote your own contribution.");
    assert(readable(who, row), 404, "This contribution is unavailable.");
    await query("SELECT id FROM content WHERE id=$1 FOR UPDATE", [id], client);
    // A visibility/removal transaction may have committed while this writer
    // waited. Never authorize against the earlier unlocked public snapshot.
    row = await record(id, client);
    assert(["article", "topic", "comment", "issue-update"].includes(row.kind)
      && ["published", "locked"].includes(row.status) && !row.demonstration && row.author_id
      && row.author_id !== who.id && readable(who, row),
    404, "This contribution is unavailable.");
    const canonicalKey = String(row.data?.canonicalContributionId || row.id);
    const canonicalId = `${row.author_id}:${canonicalKey}`;
    await query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`political-vote:${who.id}:${canonicalId}`], client);
    const [vote] = await query("SELECT * FROM political_capital_votes WHERE voter_id=$1 AND canonical_id=$2 FOR UPDATE", [who.id, canonicalId], client);
    let change = 0, next: any = vote;
    if (!vote && enabled) {
      const [created] = await query(`INSERT INTO political_capital_votes
          (id,voter_id,author_id,record_id,canonical_id,active,review_state,effective)
        VALUES($1,$2,$3,$4,$5,true,'clear',true) RETURNING *`,
      [uid(), who.id, row.author_id, id, canonicalId], client);
      next = created; change = 1;
    } else if (vote && vote.author_id && vote.author_id !== row.author_id) {
      assert(false, 409, "The contribution's author changed. Reload before voting.");
    } else if (vote && vote.active !== enabled) {
      const effective = enabled && vote.review_state === "clear";
      change = Number(effective) - Number(vote.effective);
      const [updated] = await query(`UPDATE political_capital_votes SET active=$2,effective=$3,
          version=version+1,updated_at=now() WHERE id=$1 RETURNING *`, [vote.id, enabled, effective], client);
      next = updated;
    }
    if (change) {
      const version = Number(next.version || 1);
      await writeLedger(row.author_id, "community-recognition", change, `vote:${next.id}:${version}`,
        change > 0 ? "Someone upvoted your contribution" : "An upvote was removed",
        id, "recorded-by-site", null, validActivityDate(), client);
      await notifyCapital(row.author_id, id, `capital:${next.id}:${version}`, client);
    }
    await query(`DELETE FROM interactions WHERE user_id=$1 AND type='upvote'
      AND record_id IN(SELECT id FROM content WHERE author_id=$2
        AND coalesce(data->>'canonicalContributionId',id)=$3)`, [who.id, row.author_id, canonicalKey], client);
    if (enabled) await query("INSERT INTO interactions(user_id,record_id,type) VALUES($1,$2,'upvote') ON CONFLICT DO NOTHING", [who.id, id], client);
    const [{ total }] = await query("SELECT count(*)::int AS total FROM political_capital_votes WHERE canonical_id=$1 AND effective", [canonicalId], client);
    return { active: !!next?.active, effective: !!next?.effective, upvotes: Number(total), delta: change, label: await configuredCapitalLabel(client) };
  });
  return { ok: true, message: result.delta > 0 ? `+1 ${result.label} for the author.` : result.delta < 0 ? `Upvote removed. The author’s ${result.label} was adjusted by −1.` : enabled ? "Upvote saved; no additional award was created." : "Upvote removed. No award changed.", data: result };
}

async function reviewVote(who: Actor, id: string, value: any) {
  privileged(who, "owner", "administrator", "moderator");
  const input = z.object({
    state: z.enum(["clear", "held", "invalidated", "reversed"]),
    version: z.number().int().positive(),
    reason: z.string().trim().min(5).max(1000),
  }).strict().parse(value);
  return transaction(async (client) => {
    const [vote] = await query("SELECT * FROM political_capital_votes WHERE id=$1 FOR UPDATE", [id], client);
    assert(vote, 404, "Upvote not found.");
    assert(vote.version === input.version, 409, "The vote changed. Reload its current state before reviewing.");
    const effective = vote.active && input.state === "clear";
    const delta = Number(effective) - Number(vote.effective);
    const [updated] = await query(`UPDATE political_capital_votes SET review_state=$2,effective=$3,reason=$4,
      version=version+1,updated_at=now() WHERE id=$1 AND version=$5 RETURNING *`,
    [id, input.state, effective, input.reason, input.version], client);
    assert(updated, 409, "The vote changed during review. Reload before trying again.");
    if (delta && vote.author_id) await writeLedger(vote.author_id, "community-recognition", delta,
      `vote:${id}:${updated.version}`, delta > 0 ? "Upvote review restored credit" : "Upvote review adjusted credit",
      vote.record_id, "recorded-by-site", null, validActivityDate(), client);
    if (delta && vote.author_id && vote.record_id) await notifyCapital(vote.author_id, vote.record_id, `capital:${id}:${updated.version}`, client);
    await audit(who.id, "political-capital.vote-reviewed", id, { state: input.state, reason: input.reason, delta }, client);
    return { ok: true, message: `${await configuredCapitalLabel(client)} review saved with an audit reason; voter identity remains private.`, data: { state: updated.review_state, effective: updated.effective, version: updated.version } };
  });
}

async function reviewContribution(who: Actor, id: string, value: any) {
  privileged(who, "owner", "administrator", "moderator", "editor");
  const input = z.object({
    decision: z.enum(["approve", "decline"]),
    version: z.number().int().positive(),
    reason: z.string().trim().min(5).max(1000),
  }).strict().parse(value);
  return transaction(async (client) => {
    const [row] = await query("SELECT * FROM civic_contributions WHERE id=$1 FOR UPDATE", [id], client);
    assert(row, 404, "Civic contribution not found.");
    assert(row.status === "pending-review" && row.version === input.version, 409, "This contribution changed or was already reviewed.");
    assert(row.user_id !== who.id, 403, "Reviewers cannot approve their own discretionary contribution.");
    if (input.decision === "decline") {
      const [updated] = await query(`UPDATE civic_contributions SET status='declined',reviewed_by=$2,review_reason=$3,
        version=version+1,updated_at=now() WHERE id=$1 AND version=$4 RETURNING *`, [id, who.id, input.reason, input.version], client);
      assert(updated, 409, "This contribution changed during review.");
      await audit(who.id, "civic-contribution.declined", id, { reason: input.reason }, client);
      return { ok: true, message: "Contribution review recorded. No award was made.", data: civicRow(updated) };
    }
    const [approved] = await query(`UPDATE civic_contributions SET status='awarded',reviewed_by=$2,review_reason=$3,
      completion_state='reviewed',evidence_label='corroborated',version=version+1,updated_at=now()
      WHERE id=$1 AND version=$4 RETURNING *`, [id, who.id, input.reason, input.version], client);
    assert(approved, 409, "This contribution changed during review.");
    const awarded = await awardCivicRow(approved, client);
    await audit(who.id, "civic-contribution.approved", id, { reason: input.reason, amount: awarded.awarded_amount }, client);
    return { ok: true, message: contributionMessage(awarded, await configuredCapitalLabel(client)), data: awarded };
  });
}

async function reviewCapitalAppeal(who: Actor, id: string, value: any) {
  privileged(who, "owner", "administrator", "moderator", "editor");
  const input = z.object({
    decision: z.enum(["confirm", "reverse-civic", "award-civic"]),
    version: z.number().int().positive(),
    reason: z.string().trim().min(5).max(1000),
  }).strict().parse(value);
  return transaction(async (client) => {
    const [appeal] = await query("SELECT * FROM political_capital_appeals WHERE id=$1 FOR UPDATE", [id], client);
    assert(appeal && appeal.status === "open" && appeal.version === input.version, 409, "This appeal changed or was already reviewed.");
    assert(appeal.user_id !== who.id, 403, "Reviewers cannot decide their own appeal.");
    // Different appeals can name the same award by contribution or ledger ID.
    // Share the award/cap lock before locking either representation.
    await query("SELECT user_id FROM membership WHERE user_id=$1 FOR UPDATE",[appeal.user_id],client);
    const ledgerAlreadyReversed=async(ledgerId:string)=>!!(await query(`SELECT adjustment.id
      FROM political_capital_ledger adjustment
      JOIN political_capital_appeals prior ON adjustment.source_key='appeal:'||prior.id||':reverse'
      WHERE prior.ledger_id=$1 AND adjustment.amount<0 LIMIT 1`,[ledgerId],client)).length;
    let adjustment = 0;
    if (input.decision === "reverse-civic") {
      if (appeal.contribution_id) {
        const [contribution] = await query("SELECT * FROM civic_contributions WHERE id=$1 FOR UPDATE", [appeal.contribution_id], client);
        assert(contribution?.status === "awarded" && Number(contribution.awarded_amount) > 0, 409, "There is no active civic award to reverse.");
        const [original]=await query("SELECT id FROM political_capital_ledger WHERE source_key=$1 FOR UPDATE",[`civic:${contribution.id}:award-v1`],client);
        assert(!original||!await ledgerAlreadyReversed(original.id),409,"This civic award was already reversed.");
        adjustment = -Number(contribution.awarded_amount);
        await query("UPDATE civic_contributions SET status='reversed',awarded_amount=0,badge_eligible=false,reviewed_by=$2,review_reason=$3,version=version+1,updated_at=now() WHERE id=$1",
          [contribution.id, who.id, input.reason], client);
        await writeLedger(contribution.user_id, "civic-contribution", adjustment, `appeal:${appeal.id}:reverse`,
          "Civic contribution appeal reversal", contribution.evidence_key, contribution.evidence_label, contribution.base_amount, contribution.activity_date, client);
      } else {
        const [entry] = await query("SELECT * FROM political_capital_ledger WHERE id=$1 FOR UPDATE", [appeal.ledger_id], client);
        assert(entry?.origin === "civic-contribution" && Number(entry.amount) > 0, 409, "Only an active civic contribution award can be reversed through this appeal.");
        assert(!await ledgerAlreadyReversed(entry.id),409,"This civic award was already reversed.");
        const [contribution]=await query("SELECT * FROM civic_contributions WHERE 'civic:'||id||':award-v1'=$1 FOR UPDATE",[entry.source_key],client);
        if(contribution){
          assert(contribution.status==="awarded"&&Number(contribution.awarded_amount)>0,409,"This civic award was already reversed.");
          await query("UPDATE civic_contributions SET status='reversed',awarded_amount=0,badge_eligible=false,reviewed_by=$2,review_reason=$3,version=version+1,updated_at=now() WHERE id=$1",
            [contribution.id,who.id,input.reason],client);
        }
        adjustment = -Number(entry.amount);
        await writeLedger(entry.user_id, "civic-contribution", adjustment, `appeal:${appeal.id}:reverse`,
          "Civic contribution appeal reversal", entry.evidence_key, entry.evidence_label, entry.base_amount, entry.activity_date, client);
      }
    } else if (input.decision === "award-civic") {
      assert(appeal.contribution_id, 400, "Only an activity contribution can receive an award decision.");
      const [contribution] = await query("SELECT * FROM civic_contributions WHERE id=$1 FOR UPDATE", [appeal.contribution_id], client);
      assert(contribution && ["pending-review", "declined"].includes(contribution.status), 409, "This activity is not eligible for a new award decision.");
      const [approved] = await query(`UPDATE civic_contributions SET status='awarded',reviewed_by=$2,review_reason=$3,
        completion_state='reviewed',evidence_label='corroborated',version=version+1,updated_at=now()
        WHERE id=$1 RETURNING *`, [contribution.id, who.id, input.reason], client);
      const awarded = await awardCivicRow(approved, client);
      adjustment = Number(awarded.awarded_amount);
    }
    const response = `${input.decision}: ${input.reason}`;
    const [updated] = await query(`UPDATE political_capital_appeals SET status='resolved',response=$2,reviewed_by=$3,
      version=version+1,updated_at=now() WHERE id=$1 AND version=$4 RETURNING *`,
    [id, response, who.id, input.version], client);
    assert(updated, 409, "This appeal changed during review.");
    await audit(who.id, "political-capital.appeal-reviewed", id, { decision: input.decision, reason: input.reason, adjustment }, client);
    return { ok: true, message: adjustment ? `Appeal resolved. The civic activity was adjusted by ${adjustment}.` : "Appeal resolved without changing the balance.", data: { id, status: updated.status, version: updated.version, adjustment } };
  });
}

export async function privateVoteHistory(who:Actor){
  requireActor(who);
  const votes=await query(`SELECT v.id AS "voteId",v.record_id AS "recordId",v.active,v.effective,
    v.version AS "voteVersion",v.created_at AS "createdAt",v.review_state AS "reviewState",c.*,p.status AS parent_status,p.kind AS parent_kind,
    p.author_id AS parent_author_id,p.data AS parent_data
    FROM political_capital_votes v LEFT JOIN content c ON c.id=v.record_id LEFT JOIN content p ON p.id=c.parent
    WHERE v.voter_id=$1 ORDER BY v.updated_at DESC`,[who.id]);
  return votes.map(v=>({id:v.voteId,active:v.active,effective:v.effective,reviewState:v.reviewState,version:v.voteVersion,createdAt:v.createdAt,
    ...(v.author_id&&["published","locked"].includes(v.status)&&(!v.parent||["published","locked","cancelled"].includes(v.parent_status))&&readable(who,v)?{recordId:v.recordId,kind:v.kind,title:v.title}
      :{unavailable:true,title:"Removed or private contribution"})}));
}
export async function capitalSummary(who: Actor) {
  requireEligibleMember(who);
  const [{ total, communityRecognition, civicContribution }] = await query(
    `SELECT coalesce(sum(amount),0)::int AS total,
      coalesce(sum(amount) FILTER(WHERE origin='community-recognition'),0)::int AS "communityRecognition",
      coalesce(sum(amount) FILTER(WHERE origin='civic-contribution'),0)::int AS "civicContribution"
     FROM political_capital_ledger WHERE user_id=$1`, [who.id]);
  const entries = await query(`SELECT id,origin,amount,reason,base_amount AS "baseAward",
      evidence_label AS "evidenceLabel",activity_date::text AS date
    FROM political_capital_ledger WHERE user_id=$1 ORDER BY created_at DESC,id DESC`, [who.id]);
  const contributions = await query(`SELECT id,category,evidence_key AS "evidenceKey",description,completion_state AS "completionState",
       evidence_label AS "evidenceLabel",status,awarded_amount AS "awardedAmount",base_amount AS "baseAward",
      activity_date::text AS date,review_reason AS "reviewReason",event_id AS "eventId",badge_eligible AS "badgeEligible",
      subject_key AS "subjectKey",participation_method AS "participationMethod"
     FROM civic_contributions WHERE user_id=$1 ORDER BY created_at DESC`, [who.id]);
  const appeals = await query(`SELECT id,ledger_id AS "ledgerId",contribution_id AS "contributionId",reason,status,response,
      version,created_at AS "createdAt",updated_at AS "updatedAt"
    FROM political_capital_appeals WHERE user_id=$1 ORDER BY created_at DESC`, [who.id]);
  const badgeProgress = await politicalCapitalBadgeProgress(who.id);
  const voteHistory=await privateVoteHistory(who);
  const [{ weeklyCivicEarned, weekStart }] = await query(`SELECT coalesce(sum(amount),0)::int AS "weeklyCivicEarned",
      date_trunc('week',(now() AT TIME ZONE 'America/Chicago')::date)::date::text AS "weekStart"
    FROM political_capital_ledger WHERE user_id=$1 AND origin='civic-contribution'
      AND date_trunc('week',activity_date::timestamp)=date_trunc('week',(now() AT TIME ZONE 'America/Chicago')::date::timestamp)`, [who.id]);
  const badges = badgeProgress.filter((badge) => badge.earned >= badge.required).map((badge) => badge.name);
  return { label:await configuredCapitalLabel(),ruleVersion:RULE_VERSION,total: Number(total), origins: { communityRecognition: Number(communityRecognition), civicContribution: Number(civicContribution) }, entries, contributions, appeals, badges, badgeProgress, voteHistory,
    civicAllowance: { weeklyCap: 40, earned: Number(weeklyCivicEarned), remaining: Math.max(0, 40 - Number(weeklyCivicEarned)), timezone: "America/Chicago", weekStart } };
}

export async function politicalCapitalBadgeProgress(userId: string) {
  const [{ firstDispatch }] = await query("SELECT count(*)::int AS \"firstDispatch\" FROM content WHERE author_id=$1 AND kind='article' AND status='published' AND coalesce(data->>'contentType','')='member'", [userId]);
  const [{ threadBuilder }] = await query(`SELECT count(DISTINCT c.parent)::int AS "threadBuilder" FROM achievement_events e
    JOIN content c ON c.id=e.evidence WHERE e.user_id=$1 AND e.event='helpful-answer'
      AND c.kind='comment' AND c.status IN('published','locked')`, [userId]);
  const [{ followingTheAgenda }] = await query(`SELECT count(DISTINCT event_id)::int AS "followingTheAgenda"
    FROM civic_contributions WHERE user_id=$1 AND category='follow-meeting' AND event_id IS NOT NULL
      AND status='awarded' AND badge_eligible`, [userId]);
  const [{ onTheRecord }] = await query(`SELECT count(*)::int AS "onTheRecord" FROM civic_contributions
    WHERE user_id=$1 AND category IN('public-comment','petition-action','public-record-request')
      AND completion_state IN('submitted','delivered') AND status='awarded' AND badge_eligible`, [userId]);
  const [{ receiptsIncluded }] = await query(`SELECT count(DISTINCT e.evidence)::int AS "receiptsIncluded"
    FROM achievement_events e JOIN revisions v ON v.id=e.evidence
    WHERE e.user_id=$1 AND e.event='accepted-source'`, [userId]);
  const [{ followThrough }] = await query(`SELECT count(DISTINCT subject_key)::int AS "followThrough"
    FROM civic_contributions WHERE user_id=$1 AND category='substantive-followup'
      AND status='awarded' AND badge_eligible`, [userId]);
  const [{ makeRoom }] = await query(`SELECT count(DISTINCT evidence_key)::int AS "makeRoom"
    FROM civic_contributions WHERE user_id=$1 AND category='accessibility-contribution'
      AND status='awarded' AND badge_eligible AND reviewed_by IS NOT NULL`, [userId]);
  return [
    { name: "First Dispatch", earned: Number(firstDispatch), required: 1 },
    { name: "Thread Builder", earned: Number(threadBuilder), required: 3 },
    { name: "Following the Agenda", earned: Number(followingTheAgenda), required: 3 },
    { name: "On the Record", earned: Number(onTheRecord), required: 1 },
    { name: "Receipts Included", earned: Number(receiptsIncluded), required: 3 },
    { name: "Follow Through", earned: Number(followThrough), required: 3 },
    { name: "Make Room", earned: Number(makeRoom), required: 3 },
  ];
}

export async function reverseVotesForDeletedVoter(userId: string, client: PoolClient) {
  const votes = await query("SELECT * FROM political_capital_votes WHERE voter_id=$1 ORDER BY id FOR UPDATE", [userId], client);
  for (const vote of votes) {
    if (vote.effective && vote.author_id) await writeLedger(vote.author_id, "community-recognition", -1,
      `vote:${vote.id}:account-deletion:${vote.version}`, "An upvote was withdrawn after account deletion",
      vote.record_id, "recorded-by-site", null, new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date()), client);
    await query(`UPDATE political_capital_votes SET voter_id=NULL,active=false,effective=false,
      version=version+1,updated_at=now() WHERE id=$1`, [vote.id], client);
  }
  await query("DELETE FROM interactions WHERE user_id=$1 AND type='upvote'", [userId], client);
}

export async function politicalCapitalAction(who: Actor, action: string, id: string, value: any) {
  requireActor(who);
  if (action === "upvote") return voteAction(who, id, z.object({ enabled: z.boolean() }).strict().parse(value).enabled);
  if (action === "political-capital-summary") return { ok: true, message: "Your private reward history.", data: await capitalSummary(who) };
  if (action === "civic-contribution") {
    const row = await insertCivicContribution(who, value);
    return { ok: true, message: row.message, data: row };
  }
  if (action === "review-political-capital-vote") return reviewVote(who, id, value);
  if (action === "review-civic-contribution") return reviewContribution(who, id, value);
  if (action === "review-political-capital-appeal") return reviewCapitalAppeal(who, id, value);
  if (action === "appeal-political-capital") {
    assert(who.emailVerified && who.approval === "approved", 403, "Verified identity and approved membership are required to request a review.");
    const input = z.object({ reason: z.string().trim().min(10).max(2000), ledgerId: z.string().optional(), contributionId: z.string().optional() }).strict().parse(value);
    assert(!!input.ledgerId !== !!input.contributionId, 400, "Choose one award or activity to appeal.");
    return transaction(async (client) => {
      const targetId=input.ledgerId||input.contributionId!;
      await query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`capital-appeal:${who.id}:${targetId}`], client);
      if (input.ledgerId) {
        const [entry] = await query("SELECT id FROM political_capital_ledger WHERE id=$1 AND user_id=$2", [input.ledgerId, who.id],client);
        assert(entry, 404, "Award not found.");
      }
      if (input.contributionId) {
        const [entry] = await query("SELECT id FROM civic_contributions WHERE id=$1 AND user_id=$2", [input.contributionId, who.id],client);
        assert(entry, 404, "Activity not found.");
      }
      const [open] = await query(`SELECT id FROM political_capital_appeals WHERE user_id=$1
        AND status IN('open','reviewing') AND (($2::text IS NOT NULL AND ledger_id=$2) OR ($3::text IS NOT NULL AND contribution_id=$3))`,
      [who.id,input.ledgerId||null,input.contributionId||null],client);
      assert(!open, 409, "A review request is already open for this item.");
      const [appeal] = await query(`INSERT INTO political_capital_appeals(id,user_id,ledger_id,contribution_id,reason)
        VALUES($1,$2,$3,$4,$5) RETURNING id,status,version,created_at AS "createdAt"`,
      [uid(), who.id, input.ledgerId || null, input.contributionId || null, input.reason],client);
      return { ok: true, message: "Your private review request is saved. No award changed.", data: appeal };
    });
  }
  assert(false, 404, "Political capital action not found.");
}

export async function recordHelpfulCommentCapital(userId: string, commentId: string, reviewerId: string, client: PoolClient) {
  const evidenceKey = `helpful-comment:${commentId}`;
  const [existing] = await query("SELECT * FROM civic_contributions WHERE user_id=$1 AND evidence_key=$2 FOR UPDATE", [userId, evidenceKey], client);
  if (existing?.status === "awarded" || existing?.status === "declined") return;
  let row = existing;
  if (!row) {
    const day = validActivityDate(), period = periods(day);
    [row] = await query(`INSERT INTO civic_contributions
        (id,user_id,category,evidence_key,description,evidence_label,completion_state,status,activity_date,period_week,period_month,rule_version)
      VALUES($1,$2,'helpful-comment',$3,'Reviewer recognized a helpful comment','corroborated','reviewed','pending-review',$4,$5,$6,$7)
      ON CONFLICT(user_id,evidence_key) DO NOTHING RETURNING *`,
    [uid(), userId, evidenceKey, day, period.week, period.month, RULE_VERSION], client);
  }
  if (!row) return;
  const [approved] = await query(`UPDATE civic_contributions SET status='awarded',reviewed_by=$2,
      review_reason='Separate moderator recognition; not an upvote threshold.',
      version=version+1,updated_at=now() WHERE id=$1 RETURNING *`, [row.id, reviewerId], client);
  const awarded = await awardCivicRow(approved, client);
  await audit(reviewerId, "civic-contribution.helpful-comment", commentId, { userId, amount: awarded.awarded_amount }, client);
}

export async function recordPublishedBlogCapital(userId: string, recordId: string, client: PoolClient) {
  const existing = await query("SELECT id FROM civic_contributions WHERE user_id=$1 AND evidence_key=$2", [userId, `article:${recordId}`], client);
  if (existing.length) return;
  const day = validActivityDate();
  const period = periods(day);
  const [row] = await query(`INSERT INTO civic_contributions
      (id,user_id,category,evidence_key,event_id,description,evidence_label,completion_state,status,base_amount,activity_date,period_week,period_month,rule_version)
    VALUES($1,$2,'publish-blog',$3,NULL,'Published an original contribution','recorded-by-site','delivered','awarded',10,$4,$5,$6,$7)
    ON CONFLICT(user_id,evidence_key) DO NOTHING RETURNING *`,
  [uid(), userId, `article:${recordId}`, day, period.week, period.month, RULE_VERSION], client);
  if (row) {
    // Reuse the same caps and versioned award path as member-submitted civic work.
    const awarded = await awardCivicRow(row, client);
    await audit(null, "civic-contribution.published-blog", recordId, { userId, amount: awarded.awarded_amount }, client);
  }
}
