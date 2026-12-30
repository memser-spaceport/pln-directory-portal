// The real services pull in most of the app, which overflows ts-jest's type check; they are stubbed. Prisma is
// replaced by InMemoryPrisma, which evaluates the service's real query arguments.
jest.mock('../shared/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../shared/log.service', () => ({ LogService: class {} }));
jest.mock('../teams/teams.service', () => ({ TeamsService: class {} }));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class {} }));
jest.mock('../push-notifications/push-notifications.service', () => ({ PushNotificationsService: class {} }));
jest.mock('../activation-emails/profile-activity.service', () => ({ ProfileActivityService: class {} }));
jest.mock('./pl-event-locations.service', () => ({ PLEventLocationsService: class {} }));
jest.mock('./push/irl-gathering-push-candidates.service', () => ({ IrlGatheringPushCandidatesService: class {} }));

import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { InMemoryPrisma, InMemoryTables } from './fixtures/in-memory-prisma';
import { diffTeamEventAttendance } from './team-event-attendance-diff';
import { opensTeamRight, TeamRight, teamStanding } from '../team-roles/team-rights';
import { TeamEventAttendanceService } from './team-event-attendance.service';
import type { TeamEventAttendanceRequester } from './team-event-attendance.types';

const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(Date.now() + days * DAY);

const LEAD: TeamEventAttendanceRequester = { uid: 'lead', name: 'Lena Lead', email: 'lead@x.io', isAdmin: false };
const ADMIN: TeamEventAttendanceRequester = { uid: 'admin', name: 'Ada Admin', email: 'admin@x.io', isAdmin: true };
const MEMBER: TeamEventAttendanceRequester = { uid: 'm1', name: 'Max', email: 'm1@x.io', isAdmin: false };
const OTHER_LEAD: TeamEventAttendanceRequester = { uid: 'olead', name: 'Olga', email: 'o@x.io', isAdmin: false };

function role(memberUid: string, teamUid: string, extra: Record<string, unknown> = {}) {
  return { memberUid, teamUid, teamLead: false, endDate: null, ...extra };
}

function member(uid: string, name: string, extra: Record<string, unknown> = {}) {
  return { uid, name, image: { url: `https://img/${uid}.png` }, deletedAt: null, ...extra };
}

let guestSeq = 0;
function guest(memberUid: string, eventUid: string, extra: Record<string, unknown> = {}) {
  guestSeq += 1;
  return {
    uid: `g${guestSeq}`,
    memberUid,
    eventUid,
    locationUid: 'loc',
    teamUid: null,
    showOnProfile: true,
    isHost: false,
    isSpeaker: false,
    isSponsor: false,
    associationUid: null,
    ...extra,
  };
}

function tables(extra: Partial<InMemoryTables> = {}): InMemoryTables {
  return {
    team: [
      { uid: 't1', name: 'Team One' },
      { uid: 't2', name: 'Team Two' },
    ],
    member: [
      member('lead', 'Lena Lead'),
      member('m1', 'Max', { image: null }),
      member('m2', 'Bea'),
      member('former', 'Fred'),
      member('gone', 'Gus', { deletedAt: at(-2) }),
      member('olead', 'Olga'),
      member('outsider', 'Otto'),
    ],
    teamMemberRole: [
      role('lead', 't1', { teamLead: true }),
      role('m1', 't1'),
      role('m2', 't1'),
      role('former', 't1', { endDate: at(-30) }),
      role('gone', 't1'),
      role('olead', 't2', { teamLead: true }),
      role('outsider', 't2'),
    ],
    pLEvent: [
      { uid: 'ev', name: 'Summit', endDate: at(5), locationUid: 'loc' },
      { uid: 'other', name: 'Other', endDate: at(6), locationUid: 'loc' },
      { uid: 'past', name: 'Past', endDate: at(-1), locationUid: 'loc' },
      { uid: 'draft', name: 'Draft', endDate: at(5), locationUid: 'loc', status: 'PENDING' },
      { uid: 'nowhere', name: 'Nowhere', endDate: at(5), locationUid: null },
    ],
    pLEventGuest: [],
    ...extra,
  };
}

function setup(data: InMemoryTables = tables()) {
  const db = new InMemoryPrisma(data);
  const teams = {
    hasTeamRight: jest.fn(async (teamUid: string, memberUid: string, right: TeamRight) =>
      opensTeamRight(
        teamStanding((data.teamMemberRole ?? []).find((row) => row.teamUid === teamUid && row.memberUid === memberUid)),
        right
      )
    ),
  };
  const locations = { subscribeLocationByUid: jest.fn(async () => null) };
  const pushCandidates = {
    refreshCandidatesForEventsAndUpdateNotifications: jest.fn(async () => undefined),
    refreshNotificationsForLocation: jest.fn(async () => undefined),
  };
  const cache = { reset: jest.fn(async () => undefined) };
  const notifications = { create: jest.fn(async () => ({})) };
  const profileActivity = { teamEdited: jest.fn(async () => undefined) };
  const logger = { error: jest.fn(), info: jest.fn() };
  const service = new TeamEventAttendanceService(
    db.client() as any,
    teams as any,
    locations as any,
    pushCandidates as any,
    cache as any,
    notifications as any,
    profileActivity as any,
    logger as any
  );
  return { db, service, locations, pushCandidates, cache, notifications, profileActivity, logger };
}

const save = (service: TeamEventAttendanceService, memberUids: string[], extra: Record<string, unknown> = {}) =>
  service.saveAttendance({ teamUid: 't1', eventUid: 'ev', requester: LEAD, memberUids, ...extra });

const read = (service: TeamEventAttendanceService, extra: Record<string, unknown> = {}) =>
  service.getAttendance({ teamUid: 't1', eventUid: 'ev', requester: LEAD, ...extra });

const rowsOf = (db: InMemoryPrisma) => db.all('pLEventGuest').map((row) => `${row.memberUid}:${row.eventUid}`);

describe('TeamEventAttendanceService (LAB-3488)', () => {
  describe('access', () => {
    it('refuses a member who is not a lead with 403', async () => {
      const { service } = setup();
      await expect(save(service, ['m1'], { requester: MEMBER })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(read(service, { requester: MEMBER })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("refuses another team's lead with 403, for a read and a save", async () => {
      const { service, db } = setup();
      await expect(read(service, { requester: OTHER_LEAD })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(save(service, ['m1'], { requester: OTHER_LEAD })).rejects.toBeInstanceOf(ForbiddenException);
      expect(db.all('pLEventGuest')).toHaveLength(0);
    });

    it('LAB-3814: lets an admin of the team read and save, until the role ends', async () => {
      const data = tables();
      const own = data.teamMemberRole!.find((row) => row.memberUid === 'm1')!;
      own.teamAdmin = true;
      const { service, db } = setup(data);
      await expect(read(service, { requester: MEMBER })).resolves.toBeDefined();
      await save(service, ['m2'], { requester: MEMBER });
      expect(rowsOf(db)).toEqual(['m2:ev']);
      own.endDate = at(-1);
      await expect(save(service, [], { requester: MEMBER })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lets a directory admin who is not on the team save', async () => {
      const { service, db } = setup();
      const result = await save(service, ['m1'], { requester: ADMIN });
      expect(result.added).toEqual(['m1']);
      expect(db.all('pLEventGuest')).toHaveLength(1);
    });

    it('answers 404 for an unknown team or event', async () => {
      const { service } = setup();
      await expect(save(service, [], { teamUid: 'nope' })).rejects.toBeInstanceOf(NotFoundException);
      await expect(save(service, [], { eventUid: 'nope' })).rejects.toBeInstanceOf(NotFoundException);
      await expect(read(service, { eventUid: 'nope' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('validation', () => {
    it('refuses a uid that is not a current member of the team with 400', async () => {
      const { service, db } = setup();
      for (const uid of ['outsider', 'former', 'gone']) {
        await expect(save(service, ['m1', uid])).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(db.all('pLEventGuest')).toHaveLength(0);
    });

    it('refuses a past, hidden or gathering-less event with 400', async () => {
      const { service } = setup();
      for (const eventUid of ['past', 'draft', 'nowhere']) {
        await expect(save(service, ['m1'], { eventUid })).rejects.toBeInstanceOf(BadRequestException);
      }
    });

    it('refuses to drop a member with a role or an association row with 400, and deletes nothing', async () => {
      const data = tables({
        pLEventGuest: [guest('m1', 'ev', { isHost: true }), guest('m2', 'ev', { associationUid: 'a1' })],
      });
      const { service, db } = setup(data);
      await expect(save(service, ['m2'])).rejects.toThrow(/cannot be removed here: m1/);
      await expect(save(service, ['m1'])).rejects.toBeInstanceOf(BadRequestException);
      expect(rowsOf(db)).toEqual(['m1:ev', 'm2:ev']);
    });
  });

  describe('save', () => {
    it('adds rows with the team and no roles, and notifies the added members except the requester', async () => {
      const { service, db, notifications, locations, pushCandidates, cache, profileActivity } = setup();
      const result = await save(service, ['lead', 'm1']);
      expect(result).toEqual({ memberUids: ['lead', 'm1'], added: ['lead', 'm1'], removed: [] });
      expect(db.all('pLEventGuest')).toEqual([
        expect.objectContaining({ memberUid: 'lead', eventUid: 'ev', locationUid: 'loc', teamUid: 't1' }),
        expect.objectContaining({ memberUid: 'm1', eventUid: 'ev', locationUid: 'loc', teamUid: 't1' }),
      ]);
      expect(db.all('pLEventGuest').every((row) => !row.isHost && !row.isSpeaker && !row.isSponsor)).toBe(true);
      expect(notifications.create).toHaveBeenCalledTimes(1);
      expect(notifications.create).toHaveBeenCalledWith({
        category: 'EVENT',
        recipientUid: 'm1',
        isPublic: false,
        title: 'Lena Lead added you to Summit',
        description: 'Going with Team One.',
        link: '/events?event=ev',
        linkText: 'View event',
        metadata: { eventUid: 'ev', teamUid: 't1' },
      });
      expect(locations.subscribeLocationByUid).toHaveBeenCalledWith('loc', 'm1');
      expect(pushCandidates.refreshCandidatesForEventsAndUpdateNotifications).toHaveBeenCalledWith(['ev']);
      expect(pushCandidates.refreshNotificationsForLocation).not.toHaveBeenCalled();
      expect(cache.reset).toHaveBeenCalledWith({ service: 'PLEventGuest' });
      expect(profileActivity.teamEdited).toHaveBeenCalledWith('t1', 'lead@x.io');
    });

    it("removes only that event's rows of the unchecked members and refreshes the location's pushes", async () => {
      const data = tables({
        pLEventGuest: [
          guest('m1', 'ev'),
          guest('m1', 'ev'),
          guest('m1', 'other'),
          guest('m2', 'ev'),
          guest('outsider', 'ev'),
        ],
      });
      const { service, db, notifications, pushCandidates } = setup(data);
      const result = await save(service, ['m2']);
      expect(result).toEqual({ memberUids: ['m2'], added: [], removed: ['m1'] });
      expect(rowsOf(db)).toEqual(['m1:other', 'm2:ev', 'outsider:ev']);
      expect(notifications.create).not.toHaveBeenCalled();
      expect(pushCandidates.refreshNotificationsForLocation).toHaveBeenCalledWith('loc');
    });

    it('keeps a locked member when the body keeps them', async () => {
      const { service, db } = setup(tables({ pLEventGuest: [guest('m1', 'ev', { isSpeaker: true })] }));
      expect(await save(service, ['m1', 'm2'])).toEqual({ memberUids: ['m1', 'm2'], added: ['m2'], removed: [] });
      expect(rowsOf(db)).toEqual(['m1:ev', 'm2:ev']);
    });

    it('changes nothing when the selection matches', async () => {
      const { service, db, cache } = setup(tables({ pLEventGuest: [guest('m1', 'ev')] }));
      expect(await save(service, ['m1'])).toEqual({ memberUids: ['m1'], added: [], removed: [] });
      expect(db.all('pLEventGuest')).toHaveLength(1);
      expect(cache.reset).not.toHaveBeenCalled();
    });

    it('keeps the save when a notification fails, and logs it', async () => {
      const { service, db, notifications, logger } = setup();
      notifications.create.mockRejectedValueOnce(new Error('socket down'));
      const result = await save(service, ['m1', 'm2']);
      expect(result.added).toEqual(['m1', 'm2']);
      expect(db.all('pLEventGuest')).toHaveLength(2);
      expect(notifications.create).toHaveBeenCalledTimes(2);
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('socket down'));
    });

    it('keeps a committed save when a follow-up fails, notifies first and runs the other follow-ups', async () => {
      const { service, db, notifications, locations, cache, profileActivity, logger } = setup();
      locations.subscribeLocationByUid.mockRejectedValue(new Error('subscription down'));
      const result = await save(service, ['m1']);
      expect(result).toEqual({ memberUids: ['m1'], added: ['m1'], removed: [] });
      expect(db.all('pLEventGuest')).toHaveLength(1);
      expect(notifications.create).toHaveBeenCalledTimes(1);
      expect(notifications.create.mock.invocationCallOrder[0]).toBeLessThan(
        locations.subscribeLocationByUid.mock.invocationCallOrder[0]
      );
      expect(cache.reset).toHaveBeenCalled();
      expect(profileActivity.teamEdited).toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('subscription down'));
    });
  });

  describe('get', () => {
    it("returns the team's current members by name, those going (hidden ones too) and the locked ones", async () => {
      const data = tables({
        pLEventGuest: [
          guest('m1', 'ev', { showOnProfile: false }),
          guest('m2', 'ev', { isSponsor: true }),
          guest('former', 'ev'),
          guest('outsider', 'ev'),
          guest('lead', 'other'),
        ],
      });
      const { service } = setup(data);
      expect(await read(service)).toEqual({
        members: [
          { uid: 'm2', name: 'Bea', imageUrl: 'https://img/m2.png' },
          { uid: 'lead', name: 'Lena Lead', imageUrl: 'https://img/lead.png' },
          { uid: 'm1', name: 'Max', imageUrl: null },
        ],
        memberUids: ['m1', 'm2'],
        lockedUids: ['m2'],
      });
    });

    it('lets an admin read', async () => {
      const { service } = setup();
      expect((await read(service, { requester: ADMIN })).members).toHaveLength(3);
    });
  });
});

describe('diffTeamEventAttendance', () => {
  it('adds the wanted who are not going and removes the going who are not wanted', () => {
    expect(diffTeamEventAttendance(['a', 'b'], ['b', 'c'])).toEqual({ added: ['c'], removed: ['a'] });
  });
});
