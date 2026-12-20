import { GetParameterCommand, PutParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { Pool } from 'pg';
import { MongoClient } from 'mongodb';
import { Client } from '@opensearch-project/opensearch';
import { AwsSigv4Signer } from '@opensearch-project/opensearch/aws';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import sanitizeHtml from 'sanitize-html';
import { buildEventBulkBody } from './events-bulk.mjs';

const ssm = new SSMClient({});
const CHECKPOINT_PATH = process.env.CHECKPOINT_PATH;

// --- Forum checkpoints (LIGHT: ts + pid) ---
const CHECKPOINT_FORUM_TS_PATH = process.env.CHECKPOINT_FORUM_PATH;       // ISO path
const CHECKPOINT_FORUM_PID_PATH = process.env.CHECKPOINT_FORUM_PID_PATH;  // PID path

const PG_PORT = process.env.PG_PORT;
const OS_REGION = process.env.OS_REGION;
const OS_SERVICE = process.env.OS_SERVICE;
const OS_HOST = process.env.OS_HOST;
const FORUM_BASE_URL = process.env.FORUM_BASE_URL || 'https://forum.example.com';
const MONGO_URI = process.env.MONGO_URI;
const MONGO_URI_PARAM = process.env.MONGO_URI_PARAM;
const MONGO_DB_NAME = process.env.MONGO_DB_NAME || 'nodebb_forum';
const EVENTS_PUBLIC_BASE_URL = process.env.EVENTS_PUBLIC_BASE_URL || 'https://events.plnetwork.io';

let pgPool;
let pgClient;
let mongoClient;
let mongoDb;

const osClient = new Client({
  ...AwsSigv4Signer({ region: OS_REGION, service: OS_SERVICE, getCredentials: defaultProvider() }),
  node: OS_HOST
});

// ----- SSM helpers -----
async function getParameter(name, withDecryption = true) {
  const cmd = new GetParameterCommand({ Name: name, WithDecryption: withDecryption });
  const res = await ssm.send(cmd);
  return res?.Parameter?.Value;
}

async function getLastCheckpoint() {
  try {
    return await getParameter(CHECKPOINT_PATH, false);
  } catch (err) {
    if (err && err.name === 'ParameterNotFound') return '1970-01-01T00:00:00Z';
    throw err;
  }
}
async function updateCheckpoint(newTimestamp) {
  await ssm.send(new PutParameterCommand({
    Name: CHECKPOINT_PATH,
    Value: newTimestamp.toISOString(),
    Type: 'String',
    Overwrite: true
  }));
}

// ----- Forum checkpoint (ts, pid) -----
async function getForumPostCheckpoint() {
  if (!CHECKPOINT_FORUM_TS_PATH) return null;
  let ts = new Date('1970-01-01T00:00:00Z');
  let pid = 0;
  let writableTs = true;
  let writablePid = !!CHECKPOINT_FORUM_PID_PATH;

  try {
    const tsStr = await getParameter(CHECKPOINT_FORUM_TS_PATH, false);
    if (tsStr) ts = new Date(tsStr);
  } catch (err) {
    if (!(err && err.name === 'ParameterNotFound')) {
      console.warn('Forum TS checkpoint read failed:', err?.message || err);
      return null;
    }
  }
  if (CHECKPOINT_FORUM_PID_PATH) {
    try {
      const pidStr = await getParameter(CHECKPOINT_FORUM_PID_PATH, false);
      if (pidStr != null) pid = parseInt(pidStr, 10) || 0;
    } catch (err) {
      if (!(err && err.name === 'ParameterNotFound')) {
        console.warn('Forum PID checkpoint read failed:', err?.message || err);
      }
    }
  }
  return { ts, pid, writableTs, writablePid };
}

async function setForumPostCheckpoint(ts, pid, cp) {
  const ops = [];
  if (cp?.writableTs && CHECKPOINT_FORUM_TS_PATH) {
    ops.push(ssm.send(new PutParameterCommand({
      Name: CHECKPOINT_FORUM_TS_PATH,
      Value: ts.toISOString(),
      Type: 'String',
      Overwrite: true
    })));
  }
  if (cp?.writablePid && CHECKPOINT_FORUM_PID_PATH) {
    ops.push(ssm.send(new PutParameterCommand({
      Name: CHECKPOINT_FORUM_PID_PATH,
      Value: String(pid),
      Type: 'String',
      Overwrite: true
    })));
  }
  if (ops.length) await Promise.all(ops);
}

function lexNewer(aTs, aPid, bTs, bPid) {
  if (aTs > bTs) return true;
  if (aTs < bTs) return false;
  return aPid > bPid;
}

// ----- PG init -----
async function initPgPool() {
  if (!pgPool) {
    const [host, user, database, password] = await Promise.all([
      getParameter(process.env.PG_HOST, false),
      getParameter(process.env.PG_USER),
      getParameter(process.env.PG_DBNAME),
      getParameter(process.env.PG_PASSWORD)
    ]);
    pgPool = new Pool({
      host,
      user,
      database,
      password,
      port: parseInt(PG_PORT, 10),
      ssl: { rejectUnauthorized: false },
      max: 2
    });
  }
  if (!pgClient) pgClient = await pgPool.connect();
}

// ----- Mongo init -----
async function resolveMongoUri() {
  if (MONGO_URI) return MONGO_URI;
  if (MONGO_URI_PARAM) {
    try {
      return await getParameter(MONGO_URI_PARAM, true);
    } catch (err) {
      console.warn('Mongo URI fetch failed:', err?.message || err);
      return null;
    }
  }
  return null;
}
async function initMongo() {
  if (mongoDb) return mongoDb;
  const uri = await resolveMongoUri();
  if (!uri) return null;
  try {
    if (!mongoClient) {
      mongoClient = new MongoClient(uri, { serverSelectionTimeoutMS: 8000, maxPoolSize: 2 });
      await mongoClient.connect();
    }
    mongoDb = mongoClient.db(MONGO_DB_NAME);
    return mongoDb;
  } catch (err) {
    console.warn('Mongo connect failed:', err?.message || err);
    return null;
  }
}

// ----- PG helpers (unchanged) -----
async function getMaxTimestampForTable(pgClient, table) {
  const q = `
    SELECT GREATEST(
             COALESCE(MAX("createdAt"), 'epoch'),
             COALESCE(MAX("updatedAt"), 'epoch')
           ) AS max_timestamp
    FROM ${table}
  `;
  const r = await pgClient.query(q);
  return r.rows[0].max_timestamp;
}

async function getMaxTimestampForOptionalTable(pgClient, table) {
  try {
    return await getMaxTimestampForTable(pgClient, table);
  } catch (err) {
    if (['42P01', '42703'].includes(err?.code)) {
      console.warn(`Skipping optional checkpoint table ${table}: ${err.message}`);
      return null;
    }
    throw err;
  }
}

async function getMaxTimestamp() {
  const ts = await Promise.all([
    getMaxTimestampForTable(pgClient, '"Member"'),
    getMaxTimestampForTable(pgClient, '"Team"'),
    getMaxTimestampForTable(pgClient, '"Project"'),
    getMaxTimestampForTable(pgClient, '"PLEvent"'),
    getMaxTimestampForOptionalTable(pgClient, '"MemberApproval"'),
    getMaxTimestampForOptionalTable(pgClient, '"PolicyAssignment"'),
    getMaxTimestampForOptionalTable(pgClient, '"Policy"'),
    getMaxTimestampForOptionalTable(pgClient, '"Permission"'),
    getMaxTimestampForOptionalTable(pgClient, '"MemberPermissionV2"')
  ]);

  let max = null;
  for (const t of ts) {
    if (!t) continue;
    if (!max || t > max) max = t;
  }
  return max;
}

function generateSuggestInput(text) {
  if (!text) return [];
  const tokens = text.split(/\s+/).filter(Boolean);
  return Array.from(new Set([text, ...tokens]));
}
function purifyHtml(html) {
  const without = sanitizeHtml(html || '', { allowedTags: [], allowedAttributes: [] });
  return without.replaceAll('&nbsp;', ' ');
}
function stripHtml(s) {
  if (!s) return '';
  return s.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
function newerCheckpointFound(lastCheckpoint, maxTimestamp) {
  const a = new Date(maxTimestamp);
  const b = new Date(lastCheckpoint);
  return a && a > b;
}
function toDateFromNodebb(ts) {
  if (ts == null) return null;
  const n = Number(ts);
  if (!Number.isFinite(n)) return null;
  const ms = n >= 1000000000000 ? n : (n >= 1000000000 ? n * 1000 : null);
  return ms ? new Date(ms) : null;
}

/** Documents per member bulk request. Matches BULK_CHUNK in the orphan reaper. */
const MEMBER_BULK_CHUNK = 1000;

/**
 * The one definition of "this member's profile is reachable in the directory".
 *
 * Mirrors directoryVisibleMemberWhere() in
 * apps/web-api/src/members/member-visibility.ts — APPROVED, or not REJECTED and
 * holding `member.profile.visible` (granted by the `job_aspirant` policy on Job
 * Board sign-up). If you change one, change the other.
 *
 * Deliberately NOT the same rule as directoryListedMemberWhere(), which gates the
 * Members page and stays approved-only. A pending Job Aspirant is searchable and
 * reachable by direct link, but is not listed in the directory.
 *
 * Assumes `"Member" m` and a LEFT JOIN of the latest_approval CTE aliased `la`.
 *
 * COALESCE on BOTH branches is load-bearing. `la.state` is NULL for a member with
 * no MemberApproval row; a bare `la.state = 'APPROVED'` makes the whole expression
 * NULL rather than FALSE, and `NOT (NULL)` is NULL — so such a member would drop
 * out of the delete pass's result set instead of being deleted.
 */
const DIRECTORY_VISIBLE_MEMBER_SQL = `(
  m."isServiceAccount" = false
  AND (
    COALESCE(la.state, 'PENDING') = 'APPROVED'
    OR (
      COALESCE(la.state, 'PENDING') <> 'REJECTED'
      AND (
        EXISTS (
          SELECT 1
          FROM "PolicyAssignment" vpa
          JOIN "PolicyPermission" vpp ON vpp."policyUid" = vpa."policyUid"
          JOIN "Permission" vperm ON vperm.uid = vpp."permissionUid"
          WHERE vpa."memberUid" = m.uid AND vperm.code = 'member.profile.visible'
        )
        OR EXISTS (
          SELECT 1
          FROM "MemberPermissionV2" vmp
          JOIN "Permission" vperm2 ON vperm2.uid = vmp."permissionUid"
          WHERE vmp."memberUid" = m.uid AND vperm2.code = 'member.profile.visible'
        )
      )
    )
  )
)`;

// ----- OpenSearch deletions (PG) -----
/**
 * Removes every member the directory should not surface.
 *
 * The predicate is the literal negation of DIRECTORY_VISIBLE_MEMBER_SQL rather
 * than a hand-written variant, which is what makes this self-healing: a Job
 * Aspirant later set to REJECTED, or one whose `job_aspirant` PolicyAssignment is
 * revoked, stops satisfying the rule and is removed on the next run without
 * either case being enumerated here.
 */
async function deleteNonVisibleMembersFromOpenSearch() {
  const r = await pgClient.query(`
    WITH latest_approval AS (
      SELECT DISTINCT ON (ma."memberUid")
        ma."memberUid",
        ma.state
      FROM "MemberApproval" ma
      ORDER BY ma."memberUid", COALESCE(ma."updatedAt", ma."createdAt") DESC
    )
    SELECT m.uid
    FROM "Member" m
    LEFT JOIN latest_approval la ON la."memberUid" = m.uid
    WHERE NOT ${DIRECTORY_VISIBLE_MEMBER_SQL}
  `);

  const uids = r.rows.map(x => x.uid);
  if (!uids.length) return;

  const body = uids.flatMap(uid => [{ delete: { _index: 'member', _id: uid } }]);
  const resp = await osClient.bulk({ body });

  if (resp.body?.errors) {
    const failed = resp.body.items.filter(x => (x.delete && x.delete.error) || (x.index && x.index.error));
    console.error('Member deletes failed:', JSON.stringify(failed.slice(0, 10), null, 2));
  } else {
    console.log(`Deleted ${uids.length} non-visible members`);
  }
}
async function deleteDeletedProjectsFromOpenSearch() {
  const r = await pgClient.query(`SELECT uid FROM "Project" WHERE "isDeleted" = true`);
  const uids = r.rows.map(x => x.uid);
  if (!uids.length) return;
  const body = uids.flatMap(uid => [{ delete: { _index: 'project', _id: uid } }]);
  const resp = await osClient.bulk({ body });
  if (resp.body?.errors) {
    const failed = resp.body.items.filter(x => (x.delete && x.delete.error) || (x.index && x.index.error));
    console.error('Project deletes failed:', JSON.stringify(failed.slice(0, 10), null, 2));
  } else {
    console.log(`Deleted ${uids.length} deleted projects`);
  }
}

// ----- OpenSearch indexing (PG) -----
async function indexMembers(lastCheckpoint) {
  const r = await pgClient.query(`
    WITH latest_approval AS (
      SELECT DISTINCT ON (ma."memberUid")
        ma."memberUid",
        ma.state,
        COALESCE(ma."updatedAt", ma."createdAt") AS "approvalUpdatedAt"
      FROM "MemberApproval" ma
      ORDER BY ma."memberUid", COALESCE(ma."updatedAt", ma."createdAt") DESC
    )
    SELECT
      m.uid,
      m.name,
      m.bio,
      i.url,
      m."scheduleMeetingCount",
      m."officeHours",
      la.state AS "approvalState",
      COALESCE(
        jsonb_agg(
          DISTINCT jsonb_build_object(
            'uid', p.uid,
            'name', p.name,
            'role', p.role,
            'group', p."group"
          )
        ) FILTER (WHERE p.uid IS NOT NULL),
        '[]'::jsonb
      ) AS policies,
      COALESCE(
        array_agg(DISTINCT policy_perm.code) FILTER (WHERE policy_perm.code IS NOT NULL),
        ARRAY[]::text[]
      ) AS "policyPermissions",
      COALESCE(
        array_agg(DISTINCT direct_perm.code) FILTER (WHERE direct_perm.code IS NOT NULL),
        ARRAY[]::text[]
      ) AS "directPermissions"
    FROM "Member" m
      LEFT JOIN latest_approval la ON la."memberUid" = m.uid
      LEFT JOIN "Image" i ON m."imageUid" = i.uid
      LEFT JOIN "PolicyAssignment" pa ON pa."memberUid" = m.uid
      LEFT JOIN "Policy" p ON p.uid = pa."policyUid"
      LEFT JOIN "PolicyPermission" pp ON pp."policyUid" = p.uid
      LEFT JOIN "Permission" policy_perm ON policy_perm.uid = pp."permissionUid"
      LEFT JOIN "MemberPermissionV2" mpv2 ON mpv2."memberUid" = m.uid
      LEFT JOIN "Permission" direct_perm ON direct_perm.uid = mpv2."permissionUid"
    WHERE ${DIRECTORY_VISIBLE_MEMBER_SQL}
      -- These parentheses are load-bearing: SQL binds AND tighter than OR, so
      -- without them the visibility rule above would guard only the first term and
      -- every rejected/unapproved member whose policy rows happened to change would
      -- be indexed. It fails open, silently. Do not flatten this block.
      AND (
        m."createdAt" > $1
        OR m."updatedAt" > $1
        OR la."approvalUpdatedAt" > $1
        OR pa."createdAt" > $1
        OR pa."updatedAt" > $1
        OR p."createdAt" > $1
        OR p."updatedAt" > $1
        OR policy_perm."createdAt" > $1
        OR policy_perm."updatedAt" > $1
        OR mpv2."createdAt" > $1
        OR mpv2."updatedAt" > $1
        OR direct_perm."createdAt" > $1
        OR direct_perm."updatedAt" > $1
        -- Self-healing, and the reason no one-off backfill is needed: the
        -- visible-but-unapproved set (job aspirants) is small and is re-indexed
        -- unconditionally, so aspirants who signed up before this shipped get
        -- picked up on the first run. The approved population — the large one —
        -- stays checkpoint-gated. Do not "optimise" this into the checkpoint.
        OR COALESCE(la.state, 'PENDING') <> 'APPROVED'
      )
    GROUP BY
      m.uid,
      m.name,
      m.bio,
      i.url,
      m."scheduleMeetingCount",
      m."officeHours",
      la.state
  `, [lastCheckpoint]);

  console.log('Got data from Member table:', r.rows.length);
  if (!r.rows.length) return 0;

  const toBulkPair = row => {
    const officeHoursUrl = row.officeHours && String(row.officeHours).trim()
      ? String(row.officeHours).trim()
      : null;

    const permissions = Array.from(new Set([
      ...(row.policyPermissions || []),
      ...(row.directPermissions || [])
    ])).sort();

    return [
      { index: { _index: 'member', _id: row.uid } },
      {
        uid: row.uid,
        name: row.name,
        image: row.url,
        bio: purifyHtml(row.bio),
        scheduleMeetingCount: row.scheduleMeetingCount,
        officeHoursUrl,
        availableToConnect: Boolean(officeHoursUrl),
        approvalState: row.approvalState,
        policies: row.policies || [],
        permissions,
        name_suggest: { input: generateSuggestInput(row.name) }
      }
    ];
  };

  // Chunked because this query is no longer bounded by the checkpoint: the
  // visible-but-unapproved set is re-indexed on every run (see the WHERE above),
  // and these documents carry full bios, so one bulk body over the whole result
  // would grow with the job-aspirant population. Mirrors the chunking already
  // used by deleteOrphanTeamsFromOpenSearch().
  const chunks = Math.ceil(r.rows.length / MEMBER_BULK_CHUNK);
  let hadErrors = false;

  for (let i = 0; i < chunks; i++) {
    const slice = r.rows.slice(i * MEMBER_BULK_CHUNK, (i + 1) * MEMBER_BULK_CHUNK);
    const resp = await osClient.bulk({ body: slice.flatMap(toBulkPair) });

    if (resp.body?.errors) {
      hadErrors = true;
      const failed = (resp.body.items || []).filter(x => x.index && x.index.error);
      console.error(
        `Member bulk errors in chunk ${i + 1}/${chunks}:`,
        JSON.stringify(failed.slice(0, 10), null, 2)
      );
    }
  }

  // Returning 0 on any failure is the pre-existing contract, and it is load-bearing:
  // this count feeds `changedPg`, which gates the checkpoint update. Reporting a
  // partial success would let the checkpoint advance past documents that never made
  // it into the index, and nothing would ever retry them.
  if (hadErrors) return 0;

  return r.rows.length;
}

async function indexTeams(lastCheckpoint) {
  const r = await pgClient.query(`
    SELECT t.uid, t.name, t."shortDescription", t."longDescription", i.url
    FROM "Team" t
           LEFT JOIN "Image" i ON t."logoUid" = i.uid
    WHERE (t."createdAt" > $1 OR t."updatedAt" > $1) AND t."accessLevel" NOT IN ('L0', 'Rejected')
  `, [lastCheckpoint]);
  console.log('Got data from Team table:', r.rows.length);
  if (!r.rows.length) return 0;

  const body = r.rows.flatMap(row => [
    { index: { _index: 'team', _id: row.uid } },
    {
      uid: row.uid,
      name: row.name,
      image: row.url,
      shortDescription: row.shortDescription,
      longDescription: purifyHtml(row.longDescription),
      name_suggest: { input: generateSuggestInput(row.name) },
      shortDescription_suggest: { input: generateSuggestInput(row.shortDescription) }
    }
  ]);
  const resp = await osClient.bulk({ body });
  if (resp.body?.errors) {
    const failed = resp.body.items.filter(x => (x.index && x.index.error) || (x.delete && x.delete.error));
    console.error('Team bulk errors:', JSON.stringify(failed.slice(0, 10), null, 2));
  }
  return r.rows.length;
}
async function indexProjects(lastCheckpoint) {
  const r = await pgClient.query(`
    SELECT p.uid, p.name, p.tagline, p.description, p."readMe", p.tags, i.url
    FROM "Project" p
           LEFT JOIN "Image" i ON p."logoUid" = i.uid
    WHERE (p."createdAt" > $1 OR p."updatedAt" > $1) AND p."isDeleted" = false
  `, [lastCheckpoint]);
  console.log('Got data from Project table:', r.rows.length);
  if (!r.rows.length) return 0;

  const body = r.rows.flatMap(row => [
    { index: { _index: 'project', _id: row.uid } },
    {
      uid: row.uid,
      name: row.name,
      image: row.url,
      tagline: row.tagline,
      description: purifyHtml(row.description),
      readMe: row.readMe,
      tags: row.tags || [],
      name_suggest: { input: generateSuggestInput(row.name) },
      tagline_suggest: { input: generateSuggestInput(row.tagline) },
      tags_suggest: { input: row.tags || [] }
    }
  ]);
  const resp = await osClient.bulk({ body });
  if (resp.body?.errors) {
    const failed = resp.body.items.filter(x => x.index && x.index.error);
    console.error('Project bulk errors:', JSON.stringify(failed.slice(0, 10), null, 2));
    return 0;
  }
  return r.rows.length;
}
async function indexEvents(lastCheckpoint) {
  const r = await pgClient.query(`
    SELECT e.uid, e.name, e.description, e."additionalInfo", e."shortDescription", e."slugURL", e.status, e."isDeleted",
           el.location, i.url
    FROM "PLEvent" e
           LEFT JOIN "PLEventLocation" el ON e."locationUid" = el.uid
           LEFT JOIN "Image" i ON e."logoUid" = i.uid
    WHERE e."createdAt" > $1 OR e."updatedAt" > $1
  `, [lastCheckpoint]);
  if (!r.rows.length) return 0;

  // Only approved, non-deleted events are searchable; any other changed row is removed from the index.
  const body = buildEventBulkBody(r.rows, row => {
    const cleanName = (row.name || '').trim();

    // NEW: canonical slug from name; fallback to DB slug or uid
    const canonicalSlug = makeCanonicalSlug(cleanName, row.slugURL || row.uid);

    // NEW: build URL from canonical slug (NOT from DB slug)
    const eventUrl = buildEventUrl(canonicalSlug, EVENTS_PUBLIC_BASE_URL);

    return {
        uid: row.uid,
        name: cleanName,
        image: row.url,
        description: purifyHtml(row.description),
        additionalInfo: row.additionalInfo ? JSON.stringify(row.additionalInfo) : null,
        shortDescription: row.shortDescription,
        location: row.location,
        slug: row.slugURL || null,
        slugCanonical: canonicalSlug,
        eventUrl,

        name_suggest: { input: generateSuggestInput(cleanName) },
        shortDescription_suggest: { input: generateSuggestInput(row.shortDescription) },
        location_suggest: { input: generateSuggestInput(row.location) }
    };
  });

  const resp = await osClient.bulk({ body });
  if (resp.body?.errors) {
    const failed = resp.body.items.filter(x => (x.index && x.index.error) || (x.delete && x.delete.error));
    console.error('Event bulk errors:', JSON.stringify(failed.slice(0, 10), null, 2));
    return 0;
  }
  return r.rows.length;
}

// ----- Forum: build forum_thread (one doc per tid) with LIGHT checkpoint -----
async function indexForumThreadsWithCheckpoint() {
  const db = await initMongo();
  if (!db) return null;
  const coll = db.collection('objects');

  const cp = await getForumPostCheckpoint();
  if (!cp) {
    console.log('Forum: skipped (no forum checkpoint paths configured)');
    return null;
  }
  console.log('Forum checkpoint (ts, pid):', cp.ts.toISOString(), cp.pid);

  // find changed posts since (ts, pid)
  const pipelineNew = [
    { $match: { _key: { $regex: /^post:\d+$/ } } },
    { $addFields: {
        pid: { $toInt: { $arrayElemAt: [{ $split: ['$_key', ':'] }, 1] } },
        tidInt: { $cond: [{ $isNumber: '$tid' }, '$tid', { $toInt: '$tid' }] },
        _tsMs: {
          $cond: [
            { $gte: ['$timestamp', 1000000000000] }, '$timestamp',
            { $cond: [{ $gte: ['$timestamp', 1000000000] }, { $multiply: ['$timestamp', 1000] }, null] }
          ]
        }
      }
    },
    { $addFields: { tsDate: { $cond: [{ $ifNull: ['$_tsMs', false] }, { $toDate: '$_tsMs' }, null] } } },
    { $match: { $or: [{ deleted: { $exists: false } }, { deleted: false }, { deleted: 0 }] } },
    { $match: {
        $or: [
          { tsDate: { $gt: cp.ts } },
          { $and: [ { tsDate: cp.ts }, { pid: { $gt: cp.pid } } ] }
        ]
      }
    },
    { $project: { _id: 0, tidInt: 1, pid: 1, tsDate: 1 } },
    { $sort: { tsDate: 1, pid: 1 } }
  ];

  const cursorNew = coll.aggregate(pipelineNew, { allowDiskUse: true });
  const changedTids = new Set();
  let maxTs = cp.ts;
  let maxPid = cp.pid;

  for await (const p of cursorNew) {
    changedTids.add(p.tidInt);
    if (lexNewer(p.tsDate, p.pid, maxTs, maxPid)) {
      maxTs = p.tsDate; maxPid = p.pid;
    }
  }

  if (!changedTids.size) {
    console.log('Forum: no new posts since checkpoint');
    return { changed: 0, maxTs, maxPid };
  }

  // rebuild each changed thread fully
  const body = [];
  let changed = 0;

  for (const tid of changedTids) {
    // topic with cid
    const topic = await coll.findOne(
      { _key: `topic:${tid}` },
      { projection: { _id: 0, title: 1, slug: 1, cid: 1 } }
    );
    const topicTitle = topic?.title || '';
    const topicSlug  = topic?.slug  || null;
    const topicCid   = topic?.cid   ?? null;

    // category slug (optional, but handy for redirects)
    let categorySlug = null;
    if (topicCid != null) {
      const category = await coll.findOne(
        { _key: `category:${topicCid}` },
        { projection: { _id: 0, slug: 1 } }
      );
      categorySlug = category?.slug || null;
    }

    const topicUrl = topicSlug ? `${FORUM_BASE_URL}/topic/${topicSlug}` : null;
    const categoryUrl = categorySlug ? `${FORUM_BASE_URL}/category/${categorySlug}` : null;

    const postPipe = [
      { $match: { _key: { $regex: /^post:\d+$/ } } },
      { $addFields: {
          pid: { $toInt: { $arrayElemAt: [{ $split: ['$_key', ':'] }, 1] } },
          tidInt: { $cond: [{ $isNumber: '$tid' }, '$tid', { $toInt: '$tid' }] },
          _tsMs: {
            $cond: [
              { $gte: ['$timestamp', 1000000000000] }, '$timestamp',
              { $cond: [{ $gte: ['$timestamp', 1000000000] }, { $multiply: ['$timestamp', 1000] }, null] }
            ]
          }
        }
      },
      { $addFields: { tsDate: { $cond: [{ $ifNull: ['$_tsMs', false] }, { $toDate: '$_tsMs' }, null] } } },
      { $match: { $and: [
            { $or: [{ deleted: { $exists: false } }, { deleted: false }, { deleted: 0 }] },
            { tidInt: tid }
          ] } },
      { $addFields: { uidKey: { $concat: ['user:', { $toString: '$uid' }] } } },
      { $lookup: { from: 'objects', localField: 'uidKey', foreignField: '_key', as: 'user' } },
      { $addFields: { user: { $first: '$user' } } },
      { $sort: { pid: 1 } },
      { $project: {
          _id: 0, pid: 1, uid: 1, content: 1, tsDate: 1,
          'user.username': 1, 'user.fullname': 1, 'user.userslug': 1,
          'user.picture': 1, 'user.uploadedpicture': 1, 'user.gravatarpicture': 1
        } }
    ];

    const postsCur = coll.aggregate(postPipe, { allowDiskUse: true });
    const posts = [];
    for await (const x of postsCur) posts.push(x);
    if (!posts.length) continue;

    const first = posts[0];
    const firstPid = first.pid;

    const toAuthor = (u) => ({
      name: u?.fullname || u?.username || null,
      username: u?.username || null,
      slug: u?.userslug || null,
      image: u?.picture ?? u?.uploadedpicture ?? u?.gravatarpicture ?? null
    });

    const makeUrl = (pid) =>
      topicUrl ? (pid === firstPid ? topicUrl : `${topicUrl}#pid${pid}`) : null;

    const rootPost = {
      pid: first.pid,
      uidAuthor: first.uid ?? null,
      author: toAuthor(first.user),
      timestamp: posts[0].tsDate || null,
      url: makeUrl(first.pid),
      content: stripHtml(first.content),
      cid: topicCid
    };

    const replies = posts.slice(1).map(p => ({
      pid: p.pid,
      uidAuthor: p.uid ?? null,
      author: toAuthor(p.user),
      timestamp: p.tsDate || null,
      url: makeUrl(p.pid),
      content: stripHtml(p.content),
      cid: topicCid
    }));

    const doc = {
      uid: String(tid),
      tid,
      cid: topicCid,
      topicTitle,
      topicSlug,
      topicUrl,
      categorySlug,
      categoryUrl,
      rootPost,
      replies,
      replyCount: replies.length,
      lastReplyAt: replies.length ? replies[replies.length - 1].timestamp : rootPost.timestamp,
      name: topicTitle || (rootPost.content || '').slice(0, 80),
      image: null,
      name_suggest: { input: generateSuggestInput(topicTitle) }
    };

    body.push({ index: { _index: 'forum_thread', _id: String(tid) } });
    body.push(doc);
    changed++;
  }

  if (!body.length) {
    console.log('Forum: threads changed, but nothing to upsert');
    return { changed: 0, maxTs, maxPid };
  }

  const resp = await osClient.bulk({ body });
  if (resp.body?.errors) {
    const failed = resp.body.items.filter(x => (x.index && x.index.error));
    console.error('[forum_thread] bulk errors count:', failed.length);
    console.error('[forum_thread] sample errors:', JSON.stringify(failed.slice(0, 10), null, 2));
    return { changed: 0, maxTs: cp.ts, maxPid: cp.pid };
  }

  console.log(`Indexed/updated ${changed} thread docs into forum_thread`);
  return { changed, maxTs, maxPid };
}

// ----- Lambda handler -----
export const handler = async () => {
  const lastCheckpoint = await getLastCheckpoint();
  console.log('PG checkpoint:', lastCheckpoint);

  await initPgPool();

  try {
    // PG side
    await deleteNonVisibleMembersFromOpenSearch();
    await deleteDeletedProjectsFromOpenSearch();
    await deleteOrphanTeamsFromOpenSearch();

    const m = await indexMembers(lastCheckpoint);
    const t = await indexTeams(lastCheckpoint);
    const p = await indexProjects(lastCheckpoint);
    const e = await indexEvents(lastCheckpoint);
    const changedPg = m + t + p + e;

    if (changedPg > 0) {
      console.log(`Found ${changedPg} PG changes`);
      const maxTs = await getMaxTimestamp();
      console.log('Max timestamp in all the tables:', maxTs);
      if (newerCheckpointFound(lastCheckpoint, maxTs)) {
        await updateCheckpoint(maxTs);
        console.log('PG checkpoint updated');
      } else {
        console.log('There is no newer PG checkpoint to update');
      }
    } else {
      console.log('PG: no new data to update');
    }

    // Forum side (only forum_thread)
    const forumRes = await indexForumThreadsWithCheckpoint();
    if (forumRes && forumRes.changed > 0) {
      const cp = await getForumPostCheckpoint(); // reread to know writability
      if (cp) {
        await setForumPostCheckpoint(forumRes.maxTs, forumRes.maxPid, cp);
        console.log('Forum checkpoint updated ->', forumRes.maxTs.toISOString(), forumRes.maxPid);
      }
    } else if (forumRes) {
      console.log('Forum: no new data to update');
    } else {
      console.log('Forum: skipped (no checkpoint or no permissions/uri)');
    }

    console.log('All indexing finished');
  } finally {
    try { if (pgClient) pgClient.release(); } catch {}
    pgClient = null;
    try { if (mongoClient) await mongoClient.close(); } catch {}
    mongoClient = null;
    mongoDb = null;
  }
};
/**
 * Create a canonical, URL-safe slug from an event name.
 * - NFKD normalize + strip diacritics (á → a, ü → u)
 * - Replace "&" → " and ", "+" → " plus "
 * - Strip apostrophes
 * - Non [a-z0-9] → "-"
 * - Collapse multiple "-" and trim edges
 * - Fallback to provided value (e.g., DB slug or uid) if empty
 */
function makeCanonicalSlug(name, fallback) {
  if (!name) return fallback || null;

  // Normalize and remove diacritics (works in Node 18+)
  let s = name.normalize('NFKD')
    // Remove combining marks (safe across engines)
    .replace(/[\u0300-\u036f]/g, '');

  s = s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\+/g, ' plus ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  return s || (fallback || null);
}

/**
 * Build public event URL from canonical slug.
 * Example: buildEventUrl('my-event', 'https://dev.events.plnetwork.io')
 * → 'https://dev.events.plnetwork.io/program/#my-event'
 */
function buildEventUrl(canonicalSlug, base) {
  if (!canonicalSlug) return null;
  const b = (base || '').replace(/\/+$/, '');
  return `${b}/program/#${canonicalSlug}`;
}

// ----- OpenSearch cleanup: delete orphans for Team
async function deleteOrphanTeamsFromOpenSearch() {
  const INDEX = 'team';
  const PAGE_SIZE = 1000;
  const BULK_CHUNK = 1000;

  function safeJson(obj, max = 4000) {
    try {
      const s = JSON.stringify(obj, null, 2);
      return s.length > max ? s.slice(0, max) + '…(truncated)' : s;
    } catch {
      return String(obj);
    }
  }

  async function getAllIdsViaSearchAfterAoss(index, pageSize) {
    const ids = [];
    let searchAfter = undefined;
    let page = 0;

    while (true) {
      const resp = await osClient.search({
        index,
        size: pageSize,
        _source: false,
        body: {
          query: { match_all: {} },
          sort: [{ "_id": "asc" }],
          ...(searchAfter ? { search_after: searchAfter } : {})
        }
      });

      const hits = resp?.body?.hits?.hits ?? [];
      page++;
      console.log(`[${index}] page ${page}: got ${hits.length} hits`);

      if (!hits.length) break;

      for (const h of hits) ids.push(String(h._id));
      searchAfter = hits[hits.length - 1].sort;
    }
    return ids;
  }

  console.log(`[${INDEX}] orphan cleanup: start`);

  let dbUids = new Set();
  try {
    const r = await pgClient.query(
      `SELECT uid FROM "Team" WHERE "accessLevel" NOT IN ('L0','Rejected')`
    );
    dbUids = new Set(r.rows.map((x) => String(x.uid)));
    console.log(`[${INDEX}] DB active count: ${dbUids.size}`);
  } catch (err) {
    console.error(`[${INDEX}] failed to read DB uids:`, err?.message || err);
    return { scanned: 0, dbActive: 0, toDelete: 0, deleted: 0, failed: 0, error: 'db_read_failed' };
  }

  let osIds = [];
  try {
    osIds = await getAllIdsViaSearchAfterAoss(INDEX, PAGE_SIZE);
    console.log(`[${INDEX}] OS docs scanned: ${osIds.length}`);
  } catch (err) {
    const status = err?.statusCode || err?.status || 'n/a';
    const body = err?.meta?.body;
    console.error(
      `[${INDEX}] search_after failed: status=${status} name=${err?.name || 'n/a'} reason=${body?.error?.reason || 'n/a'}`
    );
    if (body?.error) console.error(`[${INDEX}] body.error=`, safeJson(body.error));
    if (err?.stack) console.error(`[${INDEX}] stack:\n` + String(err.stack).split('\n').slice(0, 8).join('\n'));
    return { scanned: 0, dbActive: dbUids.size, toDelete: 0, deleted: 0, failed: 0, error: 'search_after_failed' };
  }

  const orphanIds = osIds.filter(id => !dbUids.has(id));
  if (!orphanIds.length) {
    console.log(`[${INDEX}] no orphan documents found — in sync ✅`);
    return { scanned: osIds.length, dbActive: dbUids.size, toDelete: 0, deleted: 0, failed: 0 };
  }
  console.log(
    `[${INDEX}] orphan docs to delete: ${orphanIds.length}` +
    (orphanIds.length <= 10 ? ` → [${orphanIds.join(', ')}]` : ` (sample: ${orphanIds.slice(0, 10).join(', ')})`)
  );

  let deleted = 0;
  let failed = 0;
  const chunks = Math.ceil(orphanIds.length / BULK_CHUNK);

  for (let i = 0; i < chunks; i++) {
    const slice = orphanIds.slice(i * BULK_CHUNK, (i + 1) * BULK_CHUNK);
    const body = slice.flatMap(id => [{ delete: { _index: INDEX, _id: id } }]);

    try {
      const resp = await osClient.bulk({ body, refresh: false });
      if (resp?.body?.errors) {
        const items = resp.body.items || [];
        const failedItems = items.filter(it => it.delete && it.delete.error);
        failed += failedItems.length;
        deleted += slice.length - failedItems.length;

        if (failedItems.length) {
          console.error(
            `[${INDEX}] bulk delete errors in chunk ${i + 1}/${chunks}: ${failedItems.length} (sample 5):`,
            safeJson(failedItems.slice(0, 5))
          );
        }
      } else {
        deleted += slice.length;
      }
      console.log(`[${INDEX}] bulk ${i + 1}/${chunks}: processed=${slice.length}, deleted=${deleted}, failed=${failed}`);
    } catch (err) {
      const status = err?.statusCode || err?.status || 'n/a';
      const body = err?.meta?.body;
      console.error(
        `[${INDEX}] bulk delete failed on chunk ${i + 1}/${chunks}: status=${status} name=${err?.name || 'n/a'} reason=${body?.error?.reason || 'n/a'}`
      );
      if (body?.error) console.error(`[${INDEX}] body.error=`, safeJson(body.error));
      if (err?.stack) console.error(`[${INDEX}] stack:\n` + String(err.stack).split('\n').slice(0, 8).join('\n'));
      failed += slice.length;
    }
  }

  console.log(
    `[${INDEX}] orphan cleanup completed: scanned=${osIds.length}, dbActive=${dbUids.size}, ` +
    `toDelete=${orphanIds.length}, deleted=${deleted}, failed=${failed}` +
    (failed ? ' ⚠️' : ' ✅')
  );

  return { scanned: osIds.length, dbActive: dbUids.size, toDelete: orphanIds.length, deleted, failed };
}

