/**
 * Seed `MemberActivity.lastSeenAt` from the last 90 UTC days of identified PostHog events on the production site.
 *
 *   yarn api:backfill-member-last-seen              # dry run: reads PostHog and the database, prints counts, writes nothing
 *   yarn api:backfill-member-last-seen --dry-run    # the same
 *   yarn api:backfill-member-last-seen --apply      # writes
 *
 * Loads `.env` from the current directory. Yarn runs this from the repo root, so that file is `pln-directory-portal/.env`.
 * Needs DATABASE_URL, POSTHOG_HOST (default https://us.posthog.com), POSTHOG_PROJECT_ID and a personal API key with
 * query read access (POSTHOG_PERSONAL_API_KEY, or POSTHOG_API_KEY if that key can query). Project API keys used only
 * for capture cannot run HogQL.
 *
 * Rules:
 * - `distinct_id` is the member uid. A distinct id that is not a live member (deleted included) is dropped.
 * - Events are page and product events on the production hosts. MCP events are skipped, as `LastSeenInterceptor` skips
 *   `/mcp`. Dev and localhost hosts are skipped.
 * - One stamp per member: the latest event time in the window.
 * - Idempotent: `GREATEST` keeps the later `lastSeenAt`. A rerun, or a stamp the live interceptor already wrote, never
 *   moves the time backwards. `profileUpdatedAt` is not written. `ActivationEmailSend` is not written. No email is sent.
 */
import * as dotenv from 'dotenv';
dotenv.config();

import { Prisma, PrismaClient } from '@prisma/client';
import {
  HOGQL_ROW_LIMIT,
  LAST_SEEN_WRITE_BATCH,
  LastSeenRow,
  keepMembers,
  lastSeenDays,
  lastSeenPlan,
  lastSeenQuery,
  mergeLastSeen,
  upsertLastSeenBatch,
} from './backfill-member-last-seen.util';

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

/** Member uids among `rows` that exist and are not deleted. The live `lastSeenAt` stamp uses the same member rule. */
async function loadLiveMemberUids(rows: LastSeenRow[]): Promise<Set<string>> {
  const memberUids = new Set<string>();
  for (const chunk of chunks([...new Set(rows.map((row) => row.memberUid))], UID_CHUNK)) {
    const members = await prisma.member.findMany({
      where: { uid: { in: chunk }, deletedAt: null },
      select: { uid: true },
    });
    members.forEach((member) => memberUids.add(member.uid));
  }
  return memberUids;
}

/**
 * The stored `lastSeenAt` for these members. A member with no activity row is absent.
 * Raw SQL: the generated client in this checkout has no `memberActivity` delegate.
 */
async function loadCurrentLastSeen(memberUids: string[]): Promise<Map<string, Date | null>> {
  const current = new Map<string, Date | null>();
  for (const chunk of chunks(memberUids, UID_CHUNK)) {
    const rows = await prisma.$queryRaw<Array<{ memberUid: string; lastSeenAt: Date | null }>>`
      SELECT "memberUid", "lastSeenAt"
      FROM "MemberActivity"
      WHERE "memberUid" IN (${Prisma.join(chunk)})
    `;
    rows.forEach((row) => current.set(row.memberUid, row.lastSeenAt));
  }
  return current;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply') && !process.argv.includes('--dry-run');
  const byMember = new Map<string, LastSeenRow>();
  let events = 0;

  for (const day of lastSeenDays(new Date())) {
    const results = await hogql(lastSeenQuery(day));
    if (results.length >= HOGQL_ROW_LIMIT) {
      throw new Error(`PostHog returned ${results.length} rows for ${day}, the query limit. Nothing was written.`);
    }
    const merged = mergeLastSeen(byMember, results);
    events += merged.events;
    console.log(`${day}: ${merged.members} members from ${merged.events} events`);
  }

  const candidates = [...byMember.values()];
  const liveMemberUids = await loadLiveMemberUids(candidates);
  const rows = keepMembers(candidates, liveMemberUids);
  const current = await loadCurrentLastSeen(rows.map((row) => row.memberUid));
  const plan = lastSeenPlan(rows, current);
  console.log(`PostHog: ${events} site events, ${candidates.length} members`);
  console.log(
    `Eligible: ${rows.length} live members (dropped ${candidates.length - rows.length}). ` +
      `Would set lastSeenAt for ${plan.set}. Would keep a later stamp for ${plan.kept}.`
  );

  if (!apply) {
    console.log('Dry run. Re-run with --apply to write.');
    return;
  }

  let written = 0;
  for (const batch of chunks(rows, LAST_SEEN_WRITE_BATCH)) {
    await upsertLastSeenBatch(prisma, batch);
    written += batch.length;
    console.log(`Applied ${written} of ${rows.length}`);
  }
  console.log(`Applied ${written} members. GREATEST kept any later lastSeenAt.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
