/**
 * Seed `MemberProfileViewDay` from the last 30 UTC days of PostHog `$pageview` events on `/members/<uid>` (LAB-3546).
 *
 *   yarn api:backfill-member-profile-views              # dry run: reads PostHog and the database, writes nothing
 *   yarn api:backfill-member-profile-views --dry-run    # the same
 *   yarn api:backfill-member-profile-views --apply      # writes
 *
 * Needs DATABASE_URL, POSTHOG_HOST (default https://us.posthog.com), POSTHOG_PROJECT_ID and a personal API key with
 * query read access (POSTHOG_PERSONAL_API_KEY, or POSTHOG_API_KEY if that key can query).
 *
 * Rules:
 * - One row per profile, viewer and UTC day. `distinct_id` is the member uid; anonymous visits match no member and
 *   are dropped. A viewer's own profile is dropped.
 * - Only profiles that exist and are not deleted, and viewers that exist and are not deleted or `Rejected`, are
 *   written: the same rule as `POST /v1/members/:uid/views`.
 * - Events of one viewer on one profile less than 10 seconds apart count as one view.
 * - Idempotent: an existing row keeps the larger view count and the later last view.
 */
import * as dotenv from 'dotenv';
dotenv.config();

import { PrismaClient } from '@prisma/client';
import {
  BackfillRow,
  HOGQL_ROW_LIMIT,
  aggregateDayRows,
  backfillDays,
  keepEligible,
  memberProfileViewsQuery,
  upsertBackfillRow,
} from './backfill-member-profile-views.util';

const prisma = new PrismaClient();
const UID_CHUNK = 1000;

type HogQLResponse = {
  results?: unknown[][];
  error?: string;
};

async function hogql(query: string): Promise<unknown[][]> {
  const host = (process.env.POSTHOG_HOST || 'https://us.posthog.com').replace(/\/$/, '');
  const projectId = process.env.POSTHOG_PROJECT_ID;
  const apiKey = process.env.POSTHOG_PERSONAL_API_KEY || process.env.POSTHOG_API_KEY;
  if (!projectId || !apiKey) {
    throw new Error('Set POSTHOG_PROJECT_ID and POSTHOG_PERSONAL_API_KEY (or a query-capable POSTHOG_API_KEY)');
  }

  const res = await fetch(`${host}/api/projects/${projectId}/query/`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
  });
  const body = (await res.json()) as HogQLResponse;
  if (!res.ok) {
    throw new Error(`PostHog query failed (${res.status}): ${body.error || JSON.stringify(body)}`);
  }
  return body.results ?? [];
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The member uids among `uids` that the live endpoint would accept (`viewers`) or serve (profiles). */
async function liveMemberUids(uids: string[], rejectedToo: boolean): Promise<Set<string>> {
  const out = new Set<string>();
  for (const chunk of chunks([...new Set(uids)], UID_CHUNK)) {
    const members = await prisma.member.findMany({
      where: { uid: { in: chunk }, deletedAt: null },
      select: { uid: true, accessLevel: true },
    });
    members.filter((m) => rejectedToo || m.accessLevel !== 'Rejected').forEach((m) => out.add(m.uid));
  }
  return out;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply') && !process.argv.includes('--dry-run');

  const candidates: BackfillRow[] = [];
  let events = 0;
  for (const day of backfillDays(new Date())) {
    const results = await hogql(memberProfileViewsQuery(day));
    if (results.length >= HOGQL_ROW_LIMIT) {
      throw new Error(`PostHog returned ${results.length} rows for ${day}, the query limit. Nothing was written.`);
    }
    const aggregated = aggregateDayRows(day, results);
    events += aggregated.events;
    candidates.push(...aggregated.rows);
    console.log(`${day}: ${aggregated.rows.length} profile/viewer rows`);
  }

  const profileUids = await liveMemberUids(
    candidates.map((r) => r.profileUid),
    true
  );
  const viewerUids = await liveMemberUids(
    candidates.map((r) => r.viewerUid),
    false
  );
  const rows = keepEligible(candidates, profileUids, viewerUids);
  const views = rows.reduce((sum, row) => sum + row.views, 0);
  console.log(`PostHog: ${events} events, ${candidates.length} profile/viewer/day rows`);
  console.log(
    `Eligible: ${rows.length} rows, ${views} views, ${new Set(rows.map((r) => r.profileUid)).size} profiles, ` +
      `${new Set(rows.map((r) => r.viewerUid)).size} viewers (dropped ${candidates.length - rows.length} rows)`
  );

  if (!apply) {
    console.log('Dry run. Re-run with --apply to write.');
    return;
  }

  for (const row of rows) {
    await upsertBackfillRow(prisma, row);
  }
  console.log(`Applied ${rows.length} rows.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
