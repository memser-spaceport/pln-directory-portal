/**
 * Seed `TeamPageViewDay` from the last 60 UTC days of PostHog. A view is a team profile page, a team subpage
 * (`/teams/<uid>/...`), a job opening page (stored on that job's team), or an opened team news item.
 *
 *   yarn api:backfill-team-page-views              # dry run: reads PostHog and the database, prints counts, writes nothing
 *   yarn api:backfill-team-page-views --dry-run    # the same
 *   yarn api:backfill-team-page-views --apply      # writes
 *
 * Loads `.env` from the current directory. Yarn runs this from the repo root, so that file is `pln-directory-portal/.env`.
 * Needs DATABASE_URL, POSTHOG_HOST (default https://us.posthog.com), POSTHOG_PROJECT_ID and a personal API key with
 * query read access (POSTHOG_PERSONAL_API_KEY, or POSTHOG_API_KEY if that key can query). Project API keys used only
 * for capture cannot run HogQL.
 *
 * Rules:
 * - One row per team, member and UTC day. `distinct_id` is the member uid (the web app identifies members by uid);
 *   anonymous visits match no member and are dropped.
 * - Only teams that exist and are not deleted (status INACTIVE), and members that exist and are not deleted or
 *   `Rejected`, are written: the same rule as `POST /v1/teams/:uid/views`.
 * - Events of one member on one team page less than 10 seconds apart count as one view (a full page load sends two).
 * - Idempotent: an existing row keeps the larger view count and the later last view, so a rerun, or a day that the
 *   live endpoint already counted, never counts twice. Own-team views are kept here and excluded when F1 reads.
 */
import * as dotenv from 'dotenv';
dotenv.config();

import { PrismaClient, TeamStatus } from '@prisma/client';
import {
  BackfillRow,
  HOGQL_ROW_LIMIT,
  aggregateDayRows,
  backfillDays,
  groupedViewRows,
  jobOpeningViewsQuery,
  keepEligible,
  mergeViewRows,
  newsItemViewsQuery,
  teamPageViewsQuery,
  upsertBackfillRow,
} from './backfill-team-page-views.util';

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

/** The team and member uids among `rows` that the live endpoint would accept. */
async function loadEligibleUids(rows: BackfillRow[]): Promise<{ teamUids: Set<string>; memberUids: Set<string> }> {
  const teamUids = new Set<string>();
  const memberUids = new Set<string>();
  for (const chunk of chunks([...new Set(rows.map((row) => row.teamUid))], UID_CHUNK)) {
    const teams = await prisma.team.findMany({
      where: { uid: { in: chunk }, status: { not: TeamStatus.INACTIVE } },
      select: { uid: true },
    });
    teams.forEach((team) => teamUids.add(team.uid));
  }
  for (const chunk of chunks([...new Set(rows.map((row) => row.memberUid))], UID_CHUNK)) {
    const members = await prisma.member.findMany({
      where: { uid: { in: chunk }, deletedAt: null },
      select: { uid: true, accessLevel: true },
    });
    members.filter((member) => member.accessLevel !== 'Rejected').forEach((member) => memberUids.add(member.uid));
  }
  return { teamUids, memberUids };
}

/** Replaces each job uid with that job's team. A job with no team is dropped. */
async function mapJobRows(rows: BackfillRow[]): Promise<BackfillRow[]> {
  const teamsByJob = new Map<string, string>();
  for (const chunk of chunks([...new Set(rows.map((row) => row.teamUid))], UID_CHUNK)) {
    const jobs = await prisma.jobOpening.findMany({
      where: { uid: { in: chunk }, teamUid: { not: null } },
      select: { uid: true, teamUid: true },
    });
    jobs.forEach((job) => {
      if (job.teamUid) teamsByJob.set(job.uid, job.teamUid);
    });
  }
  return rows.flatMap((row) => {
    const teamUid = teamsByJob.get(row.teamUid);
    return teamUid ? [{ ...row, teamUid }] : [];
  });
}

async function dayRows(day: string, label: string, load: () => Promise<unknown[][]>): Promise<unknown[][]> {
  const results = await load();
  if (results.length >= HOGQL_ROW_LIMIT) {
    throw new Error(`PostHog returned ${results.length} ${label} rows for ${day}, the query limit. Nothing was written.`);
  }
  return results;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply') && !process.argv.includes('--dry-run');

  const pageRows: BackfillRow[] = [];
  const jobRows: BackfillRow[] = [];
  const newsRows: BackfillRow[] = [];
  let events = 0;
  for (const day of backfillDays(new Date())) {
    const [pages, jobs, news] = await Promise.all([
      dayRows(day, 'team page', () => hogql(teamPageViewsQuery(day))),
      dayRows(day, 'job opening', () => hogql(jobOpeningViewsQuery(day))),
      dayRows(day, 'news item', () => hogql(newsItemViewsQuery(day))),
    ]);
    const aggregated = aggregateDayRows(day, pages);
    const jobAggregated = groupedViewRows(day, jobs);
    const newsAggregated = groupedViewRows(day, news);
    events += aggregated.events + jobAggregated.events + newsAggregated.events;
    pageRows.push(...aggregated.rows);
    jobRows.push(...jobAggregated.rows);
    newsRows.push(...newsAggregated.rows);
    console.log(
      `${day}: ${aggregated.rows.length} team pages, ${jobAggregated.rows.length} job pages, ${newsAggregated.rows.length} news items`
    );
  }

  const mappedJobs = await mapJobRows(jobRows);
  const candidates = mergeViewRows([...pageRows, ...mappedJobs, ...newsRows]);
  const { teamUids, memberUids } = await loadEligibleUids(candidates);
  const rows = keepEligible(candidates, teamUids, memberUids);
  const views = rows.reduce((sum, row) => sum + row.views, 0);
  console.log(`PostHog: ${events} events, ${candidates.length} team/member/day rows`);
  console.log(
    `Eligible: ${rows.length} rows, ${views} views, ${new Set(rows.map((row) => row.teamUid)).size} teams, ` +
      `${new Set(rows.map((row) => row.memberUid)).size} members (dropped ${candidates.length - rows.length} rows)`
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
