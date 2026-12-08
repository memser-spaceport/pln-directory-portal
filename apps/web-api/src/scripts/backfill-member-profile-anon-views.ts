/**
 * Seed `MemberProfileAnonViewDay` from the last 30 UTC days of PostHog `$pageview` events on `/members/<uid>`
 * whose `distinct_id` is not a member uid.
 *
 *   yarn api:backfill-member-profile-anon-views              # dry run: reads PostHog and the database, writes nothing
 *   yarn api:backfill-member-profile-anon-views --dry-run    # the same
 *   yarn api:backfill-member-profile-anon-views --apply      # writes
 *
 * Needs DATABASE_URL, POSTHOG_HOST (default https://us.posthog.com), POSTHOG_PROJECT_ID, a personal API key with
 * query read access (POSTHOG_PERSONAL_API_KEY, or POSTHOG_API_KEY if that key can query), and the production
 * VISITOR_ID_HASH_SALT. The hash is of the PostHog distinct id. PostHog has no `plVisitorId` cookie, so these rows
 * do not merge with visits the site records after this deploy.
 *
 * Rules:
 * - One row per profile, hashed visitor and UTC day. A distinct id that matches any member uid is dropped: the
 *   signed-in backfill already stored that visit.
 * - Only profiles that exist and are not deleted are written.
 * - Events of one visitor on one profile less than 10 seconds apart count as one view.
 * - At most 100 visitors per profile per UTC day, the same cap as the live endpoint. The kept ids are stable.
 * - Idempotent: an existing row keeps the larger view count and the later last view.
 * - The raw distinct id is never stored or logged.
 */
import * as dotenv from 'dotenv';
dotenv.config();

import { PrismaClient } from '@prisma/client';
import { hashVisitorId } from '../anon-views/anon-views.util';
import {
  BackfillRow,
  HOGQL_ROW_LIMIT,
  aggregateDayRows,
  backfillDays,
  memberProfileViewsQuery,
} from './backfill-member-profile-views.util';
import { anonymousCandidates, capAnonVisitors, upsertAnonBackfillRow } from './backfill-member-profile-anon-views.util';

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

/** Every member uid among `uids`, including deleted and rejected members. Those ids are signed-in viewers. */
async function memberUids(uids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const chunk of chunks([...new Set(uids)], UID_CHUNK)) {
    const members = await prisma.member.findMany({
      where: { uid: { in: chunk } },
      select: { uid: true },
    });
    members.forEach((member) => out.add(member.uid));
  }
  return out;
}

/** Profile uids that exist and are not deleted. */
async function liveProfileUids(uids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const chunk of chunks([...new Set(uids)], UID_CHUNK)) {
    const members = await prisma.member.findMany({
      where: { uid: { in: chunk }, deletedAt: null },
      select: { uid: true },
    });
    members.forEach((member) => out.add(member.uid));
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
    console.log(`${day}: ${aggregated.rows.length} profile/visitor rows before the member filter`);
  }

  const knownMembers = await memberUids(candidates.map((row) => row.viewerUid));
  const profiles = await liveProfileUids(candidates.map((row) => row.profileUid));
  const anon = anonymousCandidates(candidates, knownMembers, profiles);
  const rows = capAnonVisitors(anon);
  const views = rows.reduce((sum, row) => sum + row.views, 0);
  console.log(`PostHog: ${events} events, ${candidates.length} profile/visitor/day rows`);
  console.log(
    `Anonymous: ${rows.length} rows, ${views} views, ${new Set(rows.map((row) => row.profileUid)).size} profiles ` +
      `(dropped ${candidates.length - anon.length} signed-in or unknown profiles, capped ${anon.length - rows.length})`
  );

  if (!apply) {
    console.log('Dry run. Re-run with --apply to write.');
    return;
  }

  for (const row of rows) {
    await upsertAnonBackfillRow(prisma, {
      profileUid: row.profileUid,
      visitorHash: hashVisitorId(row.viewerUid),
      day: row.day,
      views: row.views,
      lastViewedAt: row.lastViewedAt,
    });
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
