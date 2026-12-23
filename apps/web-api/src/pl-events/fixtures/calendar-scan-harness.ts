import { PrismaClient } from '@prisma/client';
import { InMemoryPrisma } from './in-memory-prisma';

/**
 * The two databases the calendar scan specs run on (LAB-3751). In memory always. On a real Postgres when
 * `EVENT_CALENDAR_TEST_DATABASE_URL` names a migrated throwaway database: the tables below are EMPTIED before each
 * test, so it is refused unless it is on this machine and its name ends in `_test`.
 */
export type ScanDatabase = { prisma: any; reset: () => Promise<void>; close: () => Promise<void> };

const TABLES = [
  'PLEventCalendarEmailState',
  'PLEventCalendarEmailSetting',
  'PLEventCalendarEmailItem',
  'PLEventCalendarEmail',
  'NotificationSetting',
  'PLEventCalendarScanState',
  'PLEventCalendarNotice',
  'PLEventCalendarWeeklyItem',
  'PLEventCalendarChange',
  'PLEventCalendarSnapshot',
  'PLEventCalendar',
  'Follow',
  'PLEventAssociation',
  'PLEventGuest',
  'PLEvent',
  'PLEventLocation',
  'MemberApproval',
  'Member',
  'Location',
  'ActivationEmailSend',
];

export function testDatabaseUrl(value = process.env.EVENT_CALENDAR_TEST_DATABASE_URL): string | null {
  if (!value) return null;
  const { hostname, pathname } = new URL(value);
  if (!['127.0.0.1', 'localhost'].includes(hostname) || !pathname.endsWith('_test')) {
    throw new Error('EVENT_CALENDAR_TEST_DATABASE_URL must be a local database whose name ends in _test');
  }
  return value;
}

export function postgresDatabase(url: string): ScanDatabase {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  return {
    prisma,
    reset: async () => {
      await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((table) => `"${table}"`).join(', ')} CASCADE`);
    },
    close: () => prisma.$disconnect(),
  };
}

/** The raw prefilter answers every event and snapshot: a wider list than the SQL's, which the scan narrows itself. */
export function memoryDatabase(): ScanDatabase {
  const database: ScanDatabase = { prisma: null, reset: async () => undefined, close: async () => undefined };
  database.reset = async () => {
    const store = new InMemoryPrisma({});
    const client = store.client() as any;
    client.$queryRaw = async (strings: TemplateStringsArray) => {
      if (strings.join('').includes('pg_try_advisory_xact_lock')) return [{ locked: true }];
      const uids = [
        ...store.all('pLEvent').map((row) => row.uid),
        ...store.all('pLEventCalendarSnapshot').map((row) => row.eventUid),
      ];
      return [...new Set(uids)].map((uid) => ({ uid }));
    };
    // The only raw write: `setOwnerNotified` (notified, the time, notified, uid, owner).
    client.$executeRaw = async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      const [notified, at] = values as [boolean, string];
      const [uid, ownerUid] = values.slice(-2) as [string, string];
      const rows = store.all('pLEventCalendar').filter((row) => row.uid === uid && row.ownerUid === ownerUid);
      rows.forEach((row) => {
        if (notified && !row.ownerNotified) row.ownerNotifiedAt = new Date(at);
        row.ownerNotified = notified;
      });
      return rows.length;
    };
    client.pLEvent.delete = async ({ where }: any) => client.pLEvent.deleteMany({ where });
    database.prisma = client;
  };
  return database;
}
