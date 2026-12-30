/**
 * A small in-memory stand-in for the Prisma calls `ProfileEventsService` makes (LAB-3215 specs). It evaluates the
 * real `where` / `select` / `orderBy` / `distinct` / `take` arguments, so a spec fails when a filter in the service
 * goes missing, not only when a mocked return value changes.
 *
 * Supported: equality, `not`, `in`, `gt`, `gte`, `lt`, `lte`, `contains`, `startsWith` (with `mode: 'insensitive'`),
 * `has`, `hasSome`; `OR`, `AND`, `NOT`; to-one relation filters and nested objects; `some` / `none` / `every` on
 * to-many relations; `select` with nested `select`, and `where` / `take` on a to-many relation in it; `orderBy` on a field or a to-one relation's field; `distinct`;
 * `skip`; `take`; `count`; `groupBy` with `by`.
 *
 * Writes for the event write path specs: `create`, `createMany`, `update`, `deleteMany` and `$transaction` (the callback
 * form), and `$queryRaw` as a no-op for row locks.
 * Deleting a `pLEventAssociation` removes the guest rows that point at it, as the database cascade does.
 *
 * `pLEvent` rows get the column defaults (`status: 'APPROVED'`, `isDeleted: false`) when a spec leaves them out, and
 * `member` rows get `isServiceAccount: false` (LAB-3718).
 *
 * LAB-3637: the member relations `directoryVisibleMemberWhere()` reads (`memberApproval`, `policyAssignmentsV2` down to
 * `permission`, `memberPermissionsV2`), `member.image` and `team.logo` can come from their tables, and
 * `findManyCalls(model)` counts the `findMany` calls per model, so a spec can pin how many queries a read makes.
 *
 * `equals` with `mode: 'insensitive'` on a string is Postgres `ILIKE`, as Prisma 4.4 sends it: `%` and `_` are
 * wildcards, `\` escapes the next character, and a pattern that ends in `\` throws like the database does.
 * `startsWith` and `contains` with `mode: 'insensitive'` are `ILIKE '<value>%'` and `ILIKE '%<value>%'`, also with the
 * value unescaped (checked against Prisma 4.4's own SQL and binds).
 *
 * LAB-3638: the `pLEventGuestOptOut` table ("not going" records); `createMany` with `skipDuplicates` skips a row whose
 * unique key (`eventUid` + `memberUid`) is already stored, as the database does. `pLEventAssociation` rows get the
 * column default `fromHostName: false`. `updateMany` updates every row the `where` matches.
 *
 * LAB-3681: `$transaction` rolls back: when the callback throws, every table is put back as it was before the call.
 *
 * LAB-3664: the `pLEventCalendar` and `follow` tables; a compound unique key in a `where`
 * (`memberUid_entityType_entityUid`) matches its fields; `upsert`; `update` and `updateMany` skip `undefined` values,
 * as Prisma does. `create` (and `createMany` without `skipDuplicates`) of a row whose unique key is already stored
 * throws a P2002 error, as the database does.
 *
 * LAB-3755: a JSON column filter with `path` (`{ path: ['showEmail'], equals: true }`); a missing key matches nothing.
 *
 * LAB-3751: the calendar notice tables; an `updatedAt` that is given wins over the time of the write, as in Prisma.
 *
 * LAB-3814: `teamMemberRole` has its unique key, and a row with both role marks throws, as the CHECK in the database does.
 *
 * LAB-3815: `teamAdminRequest`, with one OPEN row per team and member. The triggers that close a row are only in Postgres.
 *
 * LAB-3834: `pushNotification` with its `readStatuses`, and `isEmpty` on a list column.
 *
 * LAB-3730: `team.teamFocusAreas` and `team.industryTags`, given inline on the team row, take `some` and a nested `where`.
 */

type Row = Record<string, any>;
type Relation = { model: string; local: string; foreign: string; many?: boolean };

export type InMemoryTables = {
  member?: Row[];
  pLEvent?: Row[];
  pLEventLocation?: Row[];
  image?: Row[];
  pLEventGuest?: Row[];
  pLEventAssociation?: Row[];
  pLEventLocationAssociation?: Row[];
  team?: Row[];
  teamMemberRole?: Row[];
  demoDay?: Row[];
  demoDayParticipant?: Row[];
  project?: Row[];
  deal?: Row[];
  dealSubmission?: Row[];
  activationEmailSend?: Row[];
  jobOpening?: Row[];
  location?: Row[];
  memberApproval?: Row[];
  policyAssignment?: Row[];
  policy?: Row[];
  policyPermission?: Row[];
  permission?: Row[];
  memberPermissionV2?: Row[];
  pLEventGuestOptOut?: Row[];
  pLEventCalendar?: Row[];
  follow?: Row[];
  pLEventCalendarSnapshot?: Row[];
  pLEventCalendarChange?: Row[];
  pLEventCalendarNotice?: Row[];
  pLEventCalendarWeeklyItem?: Row[];
  pLEventCalendarScanState?: Row[];
  pLEventCalendarEmailItem?: Row[];
  pLEventCalendarEmail?: Row[];
  pLEventCalendarEmailState?: Row[];
  pLEventCalendarEmailSetting?: Row[];
  notificationSetting?: Row[];
  memberExperience?: Row[];
  memberCvImport?: Row[];
  memberAiSummary?: Row[];
  memberAiSummaryCall?: Row[];
  teamAdminRequest?: Row[];
  pushNotification?: Row[];
  pushNotificationReadStatus?: Row[];
};

const RELATIONS: Record<string, Record<string, Relation>> = {
  pushNotification: {
    readStatuses: { model: 'pushNotificationReadStatus', local: 'id', foreign: 'notificationId', many: true },
  },
  pLEventGuest: {
    member: { model: 'member', local: 'memberUid', foreign: 'uid' },
    event: { model: 'pLEvent', local: 'eventUid', foreign: 'uid' },
    team: { model: 'team', local: 'teamUid', foreign: 'uid' },
  },
  pLEventAssociation: { event: { model: 'pLEvent', local: 'eventUid', foreign: 'uid' } },
  pLEventLocationAssociation: { location: { model: 'pLEventLocation', local: 'locationUid', foreign: 'uid' } },
  pLEvent: {
    location: { model: 'pLEventLocation', local: 'locationUid', foreign: 'uid' },
    logo: { model: 'image', local: 'logoUid', foreign: 'uid' },
    banner: { model: 'image', local: 'bannerUid', foreign: 'uid' },
    eventGuests: { model: 'pLEventGuest', local: 'uid', foreign: 'eventUid', many: true },
    eventAssociations: { model: 'pLEventAssociation', local: 'uid', foreign: 'eventUid', many: true },
    submitter: { model: 'member', local: 'submitterUid', foreign: 'uid' },
  },
  team: {
    maintainingProjects: { model: 'project', local: 'uid', foreign: 'maintainingTeamUid', many: true },
    vendorDeals: { model: 'deal', local: 'uid', foreign: 'vendorTeamUid', many: true },
    dealSubmissionsAsAuthor: { model: 'dealSubmission', local: 'uid', foreign: 'authorTeamUid', many: true },
    dealSubmissionsAsVendor: { model: 'dealSubmission', local: 'uid', foreign: 'vendorTeamUid', many: true },
    logo: { model: 'image', local: 'logoUid', foreign: 'uid' },
    teamFocusAreas: { model: 'teamFocusArea', local: 'uid', foreign: 'teamUid', many: true },
    industryTags: { model: 'industryTag', local: 'uid', foreign: 'teamUid', many: true },
    // Given inline on the team row (`[{ title }]`, LAB-3728).
    communityAffiliations: { model: 'communityAffiliation', local: 'uid', foreign: 'teamUid', many: true },
  },
  member: {
    teamMemberRoles: { model: 'teamMemberRole', local: 'uid', foreign: 'memberUid', many: true },
    image: { model: 'image', local: 'imageUid', foreign: 'uid' },
    location: { model: 'location', local: 'locationUid', foreign: 'uid' },
    memberApproval: { model: 'memberApproval', local: 'uid', foreign: 'memberUid' },
    notificationSetting: { model: 'notificationSetting', local: 'uid', foreign: 'memberUid' },
    // From their tables, or given inline on the member row (`[{ permission: { code } }]`,
    // `[{ policy: { policyPermissions: [...] } }]`); an inline value wins.
    policyAssignmentsV2: { model: 'policyAssignment', local: 'uid', foreign: 'memberUid', many: true },
    memberPermissionsV2: { model: 'memberPermissionV2', local: 'uid', foreign: 'memberUid', many: true },
    experiences: { model: 'memberExperience', local: 'uid', foreign: 'memberUid', many: true },
    cvImport: { model: 'memberCvImport', local: 'uid', foreign: 'memberUid' },
    aiSummary: { model: 'memberAiSummary', local: 'uid', foreign: 'memberUid' },
    aiSummaryCalls: { model: 'memberAiSummaryCall', local: 'uid', foreign: 'memberUid', many: true },
  },
  memberAiSummary: { member: { model: 'member', local: 'memberUid', foreign: 'uid' } },
  memberCvImport: { member: { model: 'member', local: 'memberUid', foreign: 'uid' } },
  policyAssignment: { policy: { model: 'policy', local: 'policyUid', foreign: 'uid' } },
  policy: { policyPermissions: { model: 'policyPermission', local: 'uid', foreign: 'policyUid', many: true } },
  policyPermission: { permission: { model: 'permission', local: 'permissionUid', foreign: 'uid' } },
  memberPermissionV2: { permission: { model: 'permission', local: 'permissionUid', foreign: 'uid' } },
  teamMemberRole: {
    member: { model: 'member', local: 'memberUid', foreign: 'uid' },
    team: { model: 'team', local: 'teamUid', foreign: 'uid' },
  },
  teamAdminRequest: {
    team: { model: 'team', local: 'teamUid', foreign: 'uid' },
    member: { model: 'member', local: 'memberUid', foreign: 'uid' },
    decidedBy: { model: 'member', local: 'decidedByUid', foreign: 'uid' },
  },
  demoDay: { participants: { model: 'demoDayParticipant', local: 'uid', foreign: 'demoDayUid', many: true } },
  pLEventCalendar: { owner: { model: 'member', local: 'ownerUid', foreign: 'uid' } },
  follow: { member: { model: 'member', local: 'memberUid', foreign: 'uid' } },
  pLEventCalendarEmailItem: { change: { model: 'pLEventCalendarChange', local: 'changeUid', foreign: 'uid' } },
  pLEventCalendarWeeklyItem: { change: { model: 'pLEventCalendarChange', local: 'changeUid', foreign: 'uid' } },
};

/** Compound unique keys a `where` may name, with their fields. */
const COMPOUND_KEYS: Record<string, Record<string, string[]>> = {
  teamMemberRole: { memberUid_teamUid: ['memberUid', 'teamUid'] },
  follow: { memberUid_entityType_entityUid: ['memberUid', 'entityType', 'entityUid'] },
  pLEventCalendarNotice: { memberUid_dedupeKey: ['memberUid', 'dedupeKey'] },
  pLEventCalendarEmailSetting: {
    memberUid_calendarKind_calendarValue: ['memberUid', 'calendarKind', 'calendarValue'],
  },
};

const OPERATORS = [
  'equals',
  'not',
  'in',
  'notIn',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'startsWith',
  'mode',
  'path',
  'has',
  'hasSome',
  'isEmpty',
];

const EVENT_DEFAULTS = { status: 'APPROVED', isDeleted: false };

/** Column defaults a spec row or a `create` may leave out. */
const MODEL_DEFAULTS: Record<string, Row> = {
  member: { isServiceAccount: false },
  pLEvent: EVENT_DEFAULTS,
  pLEventAssociation: { fromHostName: false },
  pLEventCalendar: { ownerNotified: true },
  pLEventCalendarEmailSetting: { frequency: 'WEEKLY', frequencyBeforeStop: null },
  pLEventCalendarEmailItem: {
    instantEmailUid: null,
    instantHeldAt: null,
    instantClosedAt: null,
    weeklyEmailUid: null,
    weeklyClosedAt: null,
  },
  pLEventCalendarWeeklyItem: { closedAt: null },
  memberAiSummary: { attempts: 0, providerFailures: 0 },
  teamAdminRequest: { status: 'OPEN', decidedByUid: null, decidedAt: null },
};

/** The compound unique keys `createMany({ skipDuplicates: true })` checks. */
const UNIQUE_KEYS: Record<string, string[]> = {
  pLEventGuestOptOut: ['eventUid', 'memberUid'],
  teamMemberRole: ['memberUid', 'teamUid'],
  follow: ['memberUid', 'entityType', 'entityUid'],
  pLEventCalendarSnapshot: ['eventUid'],
  pLEventCalendarNotice: ['memberUid', 'dedupeKey'],
  pLEventCalendarWeeklyItem: ['memberUid', 'changeUid'],
  pLEventCalendarEmailItem: ['memberUid', 'changeUid'],
  pLEventCalendarEmail: ['memberUid', 'sendKey'],
  pLEventCalendarEmailSetting: ['memberUid', 'calendarKind', 'calendarValue'],
  memberAiSummary: ['memberUid'],
  pushNotificationReadStatus: ['notificationId', 'memberUid'],
  memberAiSummaryCall: ['memberUid', 'slot'],
};

/** Prisma leaves a field alone when its value is `undefined`. */
const defined = (data: Row): Row => Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));

function isPlainObject(value: unknown): value is Row {
  return !!value && typeof value === 'object' && !(value instanceof Date) && !Array.isArray(value);
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) {
    return a != null && b != null && new Date(a as any).getTime() === new Date(b as any).getTime();
  }
  // A column that a spec row leaves out reads as null, as in the database.
  return (a ?? null) === (b ?? null);
}

function compare(a: unknown, b: unknown): number {
  const x = a instanceof Date ? a.getTime() : (a as any);
  const y = b instanceof Date ? b.getTime() : (b as any);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Postgres `value ILIKE pattern` with the default escape `\\` (LAB-3637 review). */
function ilike(value: string, pattern: string): boolean {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === '\\') {
      if (i + 1 >= pattern.length) throw new Error('LIKE pattern must not end with escape character');
      source += escapeRegExp(pattern[++i]);
    } else if (char === '%') {
      source += '[\\s\\S]*';
    } else if (char === '_') {
      source += '[\\s\\S]';
    } else {
      source += escapeRegExp(char);
    }
  }
  return new RegExp(`^${source}$`, 'i').test(value);
}

/** The CHECK `TeamMemberRole_one_mark_check` (LAB-3814). */
function assertRowAllowed(model: string, row: Row): void {
  if (model === 'teamMemberRole' && row.teamLead && row.teamAdmin) {
    throw new Error('new row for relation "TeamMemberRole" violates check constraint "TeamMemberRole_one_mark_check"');
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class InMemoryPrisma {
  private tables: InMemoryTables;

  constructor(tables: InMemoryTables) {
    const withDefaults = Object.fromEntries(
      Object.entries(tables).map(([model, rows]) => [
        model,
        MODEL_DEFAULTS[model] ? rows?.map((row) => ({ ...MODEL_DEFAULTS[model], ...row })) : rows,
      ])
    );
    this.tables = withDefaults as InMemoryTables;
  }

  private rows(model: string): Row[] {
    return (this.tables as Record<string, Row[]>)[model] ?? [];
  }

  private related(model: string, row: Row, key: string): unknown {
    const relation = RELATIONS[model]?.[key];
    // A row may carry a related record inline (`location: { ... }`); that wins over the table lookup.
    if (!relation || row[key] !== undefined) {
      return row[key];
    }
    const candidates = this.rows(relation.model).filter((other) => same(other[relation.foreign], row[relation.local]));
    return relation.many ? candidates : candidates[0] ?? null;
  }

  private modelOf(model: string, key: string): string {
    return RELATIONS[model]?.[key]?.model ?? `${model}.${key}`;
  }

  private matchesValue(value: unknown, filter: unknown): boolean {
    if (!isPlainObject(filter)) {
      return same(value, filter);
    }
    if ('path' in filter) {
      const { path, ...rest } = filter;
      const inside = (path as string[]).reduce((node: unknown, key) => (isPlainObject(node) ? node[key] : null), value);
      return this.matchesValue(inside, rest);
    }
    const fold = (text: unknown) =>
      typeof text === 'string' && filter.mode === 'insensitive' ? text.toLowerCase() : text;
    return Object.entries(filter).every(([op, arg]) => {
      switch (op) {
        case 'mode':
          return true;
        case 'equals':
          if (filter.mode === 'insensitive' && typeof value === 'string' && typeof arg === 'string') {
            return ilike(value, arg);
          }
          return same(fold(value), fold(arg));
        case 'contains':
          if (filter.mode === 'insensitive' && typeof value === 'string' && typeof arg === 'string') {
            return ilike(value, `%${arg}%`);
          }
          return typeof value === 'string' && (fold(value) as string).includes(fold(arg) as string);
        case 'startsWith':
          if (filter.mode === 'insensitive' && typeof value === 'string' && typeof arg === 'string') {
            return ilike(value, `${arg}%`);
          }
          return typeof value === 'string' && (fold(value) as string).startsWith(fold(arg) as string);
        case 'has':
          return Array.isArray(value) && value.includes(arg);
        case 'hasSome':
          return Array.isArray(value) && (arg as unknown[]).some((item) => value.includes(item));
        case 'isEmpty':
          return Array.isArray(value) && (value.length === 0) === arg;
        case 'not':
          return !this.matchesValue(value, arg);
        case 'in':
          return (arg as unknown[]).some((item) => same(value, item));
        case 'notIn':
          return !(arg as unknown[]).some((item) => same(value, item));
        case 'gt':
          return value != null && compare(value, arg) > 0;
        case 'gte':
          return value != null && compare(value, arg) >= 0;
        case 'lt':
          return value != null && compare(value, arg) < 0;
        case 'lte':
          return value != null && compare(value, arg) <= 0;
        default:
          throw new Error(`InMemoryPrisma: unsupported operator ${op}`);
      }
    });
  }

  matches(model: string, row: Row | null, where: Row | undefined): boolean {
    if (!where) return true;
    if (!row) return false;
    return Object.entries(where).every(([key, filter]) => {
      if (filter === undefined) return true;
      if (key === 'OR') return (filter as Row[]).some((part) => this.matches(model, row, part));
      if (key === 'AND') return [filter].flat().every((part: Row) => this.matches(model, row, part));
      if (key === 'NOT') return ![filter].flat().some((part: Row) => this.matches(model, row, part));
      const compound = COMPOUND_KEYS[model]?.[key];
      if (compound) return compound.every((field) => same(row[field], (filter as Row)[field]));
      const value = this.related(model, row, key);
      if (Array.isArray(value) && isPlainObject(filter) && RELATIONS[model]?.[key]?.many) {
        const child = this.modelOf(model, key);
        if ('some' in filter) return value.some((item) => this.matches(child, item, filter.some));
        if ('none' in filter) return !value.some((item) => this.matches(child, item, filter.none));
        if ('every' in filter) return value.every((item) => this.matches(child, item, filter.every));
      }
      if (isPlainObject(filter) && !Object.keys(filter).some((op) => OPERATORS.includes(op))) {
        return this.matches(this.modelOf(model, key), value as Row | null, filter);
      }
      return this.matchesValue(value, filter);
    });
  }

  private project(model: string, row: Row | null, select: Row | undefined): Row | null {
    if (!row) return null;
    if (!select) return { ...row };
    const out: Row = {};
    for (const [key, spec] of Object.entries(select)) {
      if (!spec) continue;
      const value = this.related(model, row, key);
      if (isPlainObject(spec) && spec.select) {
        const child = this.modelOf(model, key);
        out[key] = Array.isArray(value)
          ? value
              .filter((item) => this.matches(child, item, spec.where))
              .slice(0, spec.take)
              .map((item) => this.project(child, item, spec.select))
          : this.project(child, value as Row | null, spec.select);
      } else {
        out[key] = value;
      }
    }
    return out;
  }

  private sortKey(model: string, row: Row, orderBy: Row): { value: unknown; direction: string } {
    const [key, spec] = Object.entries(orderBy)[0];
    if (typeof spec === 'string') return { value: row[key], direction: spec };
    return this.sortKey(this.modelOf(model, key), this.related(model, row, key) as Row, spec);
  }

  findMany(model: string, args: Row = {}): Row[] {
    let found = this.rows(model).filter((row) => this.matches(model, row, args.where));
    if (args.orderBy) {
      const orders = [args.orderBy].flat();
      found = [...found].sort((a, b) => {
        for (const order of orders) {
          const x = this.sortKey(model, a, order);
          const y = this.sortKey(model, b, order);
          const result = compare(x.value, y.value) * (x.direction === 'desc' ? -1 : 1);
          if (result) return result;
        }
        return 0;
      });
    }
    if (args.distinct) {
      const seen = new Set<string>();
      found = found.filter((row) => {
        const key = JSON.stringify(args.distinct.map((field: string) => row[field]));
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    if (args.skip) found = found.slice(args.skip);
    if (args.take !== undefined) found = found.slice(0, args.take);
    return found.map((row) => this.project(model, row, args.select) as Row);
  }

  groupBy(model: string, args: Row): Row[] {
    const groups = new Map<string, Row>();
    for (const row of this.rows(model).filter((item) => this.matches(model, item, args.where))) {
      const picked = Object.fromEntries(args.by.map((field: string) => [field, row[field]]));
      groups.set(JSON.stringify(picked), picked);
    }
    return [...groups.values()];
  }

  private sequence = 0;

  private findManyCount: Record<string, number> = {};

  /** How many times the service called `findMany` on this model. */
  findManyCalls(model: string): number {
    return this.findManyCount[model] ?? 0;
  }

  /** The current rows of a table, for assertions. */
  all(model: string): Row[] {
    return this.table(model);
  }

  private table(model: string): Row[] {
    const tables = this.tables as Record<string, Row[] | undefined>;
    if (!tables[model]) tables[model] = [];
    return tables[model] as Row[];
  }

  create(model: string, args: Row): Row {
    this.sequence += 1;
    const now = new Date();
    const row: Row = {
      uid: `${model}-${this.sequence}`,
      createdAt: now,
      updatedAt: now,
      ...(MODEL_DEFAULTS[model] ?? {}),
      ...(model === 'pLEventLocation' || model === 'pLEventLocationAssociation' ? { isDeleted: false } : {}),
      ...args.data,
    };
    const key = UNIQUE_KEYS[model];
    if (key && this.table(model).some((other) => key.every((field) => same(other[field], row[field])))) {
      throw Object.assign(new Error(`Unique constraint failed on the fields: (${key.join(', ')})`), { code: 'P2002' });
    }
    const isOpenTwice = (other: Row) =>
      other.status === 'OPEN' && other.teamUid === row.teamUid && other.memberUid === row.memberUid;
    if (model === 'teamAdminRequest' && row.status === 'OPEN' && this.table(model).some(isOpenTwice)) {
      throw Object.assign(new Error('Unique constraint failed: TeamAdminRequest_open_key'), { code: 'P2002' });
    }
    assertRowAllowed(model, row);
    this.table(model).push(row);
    return this.project(model, row, args.select) as Row;
  }

  update(model: string, args: Row): Row {
    const row = this.table(model).find((item) => this.matches(model, item, args.where));
    if (!row) throw new Error(`InMemoryPrisma: no ${model} to update for ${JSON.stringify(args.where)}`);
    assertRowAllowed(model, { ...row, ...defined(args.data) });
    Object.assign(row, { updatedAt: new Date() }, defined(args.data));
    return this.project(model, row, args.select) as Row;
  }

  /** `upsert`: updates the row the `where` finds, else creates `create`. */
  upsert(model: string, args: Row): Row {
    const found = this.table(model).some((item) => this.matches(model, item, args.where));
    return found
      ? this.update(model, { where: args.where, data: args.update, select: args.select })
      : this.create(model, { data: args.create, select: args.select });
  }

  /** `createMany`; with `skipDuplicates` a row whose unique key is already stored is left out, as in the database. */
  createMany(model: string, args: Row): { count: number } {
    const key = UNIQUE_KEYS[model];
    let count = 0;
    for (const data of args.data as Row[]) {
      const duplicate =
        args.skipDuplicates &&
        key &&
        this.table(model).some((row) => key.every((field) => same(row[field], data[field])));
      if (duplicate) continue;
      this.create(model, { data });
      count += 1;
    }
    return { count };
  }

  updateMany(model: string, args: Row): { count: number } {
    const rows = this.table(model).filter((row) => this.matches(model, row, args.where));
    rows.forEach((row) => Object.assign(row, { updatedAt: new Date() }, defined(args.data)));
    return { count: rows.length };
  }

  deleteMany(model: string, args: Row = {}): { count: number } {
    const rows = this.table(model);
    const removed = rows.filter((row) => this.matches(model, row, args.where));
    (this.tables as Record<string, Row[]>)[model] = rows.filter((row) => !removed.includes(row));
    if (model === 'pLEventAssociation' && removed.length) {
      const uids = removed.map((row) => row.uid);
      (this.tables as Record<string, Row[]>).pLEventGuest = this.table('pLEventGuest').filter(
        (guest) => !uids.includes(guest.associationUid)
      );
    }
    return { count: removed.length };
  }

  /** The delegates the service calls. No jest globals here: this file is inside the build's type check. */
  delegate(model: string) {
    return {
      create: async (args: Row) => this.create(model, args),
      createMany: async (args: Row) => this.createMany(model, args),
      update: async (args: Row) => this.update(model, args),
      upsert: async (args: Row) => this.upsert(model, args),
      updateMany: async (args: Row) => this.updateMany(model, args),
      deleteMany: async (args?: Row) => this.deleteMany(model, args),
      findMany: async (args?: Row) => {
        this.findManyCount[model] = (this.findManyCount[model] ?? 0) + 1;
        return this.findMany(model, args);
      },
      findUnique: async (args: Row) => this.findMany(model, { ...args, take: 1 })[0] ?? null,
      findFirst: async (args: Row) => this.findMany(model, { ...args, take: 1 })[0] ?? null,
      groupBy: async (args: Row) => this.groupBy(model, args),
      count: async (args?: Row) => this.findMany(model, { where: args?.where }).length,
    };
  }

  client() {
    const client = {
      ...this.delegates(),
      // A callback that throws rolls back every write it made, as the database does (LAB-3681 dry runs).
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => {
        const restore = this.snapshot();
        try {
          return await run(client);
        } catch (error) {
          restore();
          throw error;
        }
      },
      // Row locks (`SELECT ... FOR UPDATE`) have nothing to lock here.
      $queryRaw: async () => [],
    };
    return client;
  }

  /**
   * Saves every table and every row's values; the returned function puts them back. The row objects stay the same, so
   * a row a spec holds still reads the table after a rollback.
   */
  private snapshot(): () => void {
    const tables = this.tables as Record<string, Row[] | undefined>;
    const saved = Object.entries(tables).map(([model, rows]) => ({
      model,
      rows: (rows ?? []).map((row) => ({ row, values: { ...row } })),
    }));
    return () => {
      for (const model of Object.keys(tables)) delete tables[model];
      for (const { model, rows } of saved) {
        tables[model] = rows.map(({ row, values }) => {
          for (const key of Object.keys(row)) delete row[key];
          return Object.assign(row, values);
        });
      }
    };
  }

  private delegates() {
    return {
      member: this.delegate('member'),
      pushNotification: this.delegate('pushNotification'),
      pushNotificationReadStatus: this.delegate('pushNotificationReadStatus'),
      location: this.delegate('location'),
      team: this.delegate('team'),
      image: this.delegate('image'),
      pLEventLocation: this.delegate('pLEventLocation'),
      pLEventLocationAssociation: this.delegate('pLEventLocationAssociation'),
      pLEvent: this.delegate('pLEvent'),
      pLEventGuest: this.delegate('pLEventGuest'),
      pLEventAssociation: this.delegate('pLEventAssociation'),
      pLEventGuestOptOut: this.delegate('pLEventGuestOptOut'),
      teamMemberRole: this.delegate('teamMemberRole'),
      demoDay: this.delegate('demoDay'),
      activationEmailSend: this.delegate('activationEmailSend'),
      jobOpening: this.delegate('jobOpening'),
      deal: this.delegate('deal'),
      dealSubmission: this.delegate('dealSubmission'),
      pLEventCalendar: this.delegate('pLEventCalendar'),
      follow: this.delegate('follow'),
      memberApproval: this.delegate('memberApproval'),
      pLEventCalendarSnapshot: this.delegate('pLEventCalendarSnapshot'),
      pLEventCalendarChange: this.delegate('pLEventCalendarChange'),
      pLEventCalendarNotice: this.delegate('pLEventCalendarNotice'),
      pLEventCalendarWeeklyItem: this.delegate('pLEventCalendarWeeklyItem'),
      pLEventCalendarScanState: this.delegate('pLEventCalendarScanState'),
      pLEventCalendarEmailItem: this.delegate('pLEventCalendarEmailItem'),
      pLEventCalendarEmail: this.delegate('pLEventCalendarEmail'),
      pLEventCalendarEmailState: this.delegate('pLEventCalendarEmailState'),
      pLEventCalendarEmailSetting: this.delegate('pLEventCalendarEmailSetting'),
      notificationSetting: this.delegate('notificationSetting'),
      memberCvImport: this.delegate('memberCvImport'),
      memberAiSummary: this.delegate('memberAiSummary'),
      memberAiSummaryCall: this.delegate('memberAiSummaryCall'),
      teamAdminRequest: this.delegate('teamAdminRequest'),
    };
  }
}
