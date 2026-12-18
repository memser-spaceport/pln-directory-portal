// The push service's own imports reach websocket/axios ESM; mocked as modules, as in push-notifications.service.spec.ts.
jest.mock('../websocket/websocket.service', () => ({ WebSocketService: jest.fn() }));
jest.mock('../notifications/notification-service.client', () => ({ NotificationServiceClient: jest.fn() }));
jest.mock('../pl-events/pl-event-guests.service', () => ({ PLEventGuestsService: jest.fn() }));
jest.mock('../access-control-v2/services/access-control-v2.service', () => ({ AccessControlV2Service: jest.fn() }));
jest.mock('../member-signals/member-signals.service', () => ({ MemberSignalsService: jest.fn() }));

import { PushNotificationCategory } from '@prisma/client';
import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { FollowsService } from './follows.service';

/**
 * LAB-3664 added FOCUS_AREA, CITY and EVENT_CALENDAR rows to the `Follow` table that team follows use. A focus area,
 * city or calendar follow must never count as a team follow in any team read.
 *
 * `entityUid` is free text across kinds, so the seed gives the new kinds' rows the uids of teams the members do not
 * follow (`team-3`..`team-5`) next to realistic values: a read that loses its TEAM filter then shows a wrong team.
 */
const ada = 'member-ada';
const bob = 'member-bob';
const teams = ['team-1', 'team-2', 'team-3', 'team-4', 'team-5'].map((uid) => ({
  uid,
  name: `Team ${uid.slice(-1)}`,
  logo: null,
  teamFocusAreas: [],
}));

function seed() {
  const at = (day: number) => new Date(`2026-12-0${day}T10:00:00Z`);
  const follow = (memberUid: string, entityType: string, entityUid: string, day: number) => ({
    uid: `${memberUid}-${entityType}-${entityUid}`,
    memberUid,
    entityType,
    entityUid,
    createdAt: at(day),
    updatedAt: at(day),
  });
  const extras = (memberUid: string) => [
    follow(memberUid, 'FOCUS_AREA', 'FA2', 3),
    follow(memberUid, 'FOCUS_AREA', 'team-4', 3),
    follow(memberUid, 'CITY', 'Lisbon', 4),
    follow(memberUid, 'CITY', 'team-3', 4),
    follow(memberUid, 'EVENT_CALENDAR', 'ckcalendar0001', 5),
    follow(memberUid, 'EVENT_CALENDAR', 'team-5', 5),
  ];
  return new InMemoryPrisma({
    member: [
      { uid: ada, name: 'Ada', image: null },
      { uid: bob, name: 'Bob', image: null },
    ],
    team: teams,
    follow: [
      follow(ada, 'TEAM', 'team-1', 1),
      follow(ada, 'TEAM', 'team-2', 2),
      follow(bob, 'TEAM', 'team-1', 2),
      ...extras(ada),
      ...extras(bob),
    ],
  } as any);
}

function followsService(db: InMemoryPrisma) {
  const prisma = db.client() as any;
  // `buildStatus` and `countFollowersByTeam` need groupBy counts; the fixture's groupBy returns the groups only.
  prisma.follow.groupBy = async (args: any) => {
    const rows = await prisma.follow.findMany({ where: args.where });
    const counts = new Map<string, number>();
    rows.forEach((row: any) => counts.set(row.entityUid, (counts.get(row.entityUid) ?? 0) + 1));
    return [...counts].map(([entityUid, all]) => ({ entityUid, _count: { _all: all } }));
  };
  return new FollowsService(prisma, { record: jest.fn() } as any);
}

describe('Follow rows of the calendar kinds never count as team follows (LAB-3664)', () => {
  it('followed team uids (teams list isFollowed, teams-search followingOnly/followingTotal, team news, demo days)', async () => {
    const service = followsService(seed());
    expect([...(await service.getFollowedTeamUids(ada))].sort()).toEqual(['team-1', 'team-2']);
  });

  it('followed team uids by member (team news suggestions, digest)', async () => {
    const service = followsService(seed());
    const byMember = await service.getFollowedTeamUidsByMembers([ada, bob]);
    expect([...(byMember.get(ada) ?? [])].sort()).toEqual(['team-1', 'team-2']);
    expect([...(byMember.get(bob) ?? [])]).toEqual(['team-1']);
  });

  it('follower counts per team', async () => {
    const service = followsService(seed());
    const counts = await service.countFollowersByTeam(teams.map((t) => t.uid));
    expect(Object.fromEntries(counts)).toEqual({ 'team-1': 2, 'team-2': 1 });
  });

  it('the teams-I-follow list and its total', async () => {
    const service = followsService(seed());
    const page = await service.getFollowedTeams(ada, { page: 1, limit: 50 });
    expect(page.total).toBe(2);
    expect(page.items.map((t) => [t.uid, t.followerCount])).toEqual([
      ['team-2', 1],
      ['team-1', 2],
    ]);
  });

  it("a team's followers and the follower count after a follow", async () => {
    const service = followsService(seed());
    for (const uid of ['team-3', 'team-4', 'team-5']) {
      expect((await service.getTeamFollowers(uid, { page: 1, limit: 50 }, true)).total).toBe(0);
    }
    expect((await service.unfollowTeam(bob, 'team-1')).followerCount).toBe(1);
    expect((await service.followTeam(bob, 'team-3')).followerCount).toBe(1);
  });

  it('unfollowing a team leaves the calendar follows alone', async () => {
    const db = seed();
    const service = followsService(db);
    await service.unfollowTeam(ada, 'team-3');
    await service.unfollowTeam(ada, 'team-4');
    expect(db.all('follow').filter((row) => row.memberUid === ada)).toHaveLength(8);
  });

  it('the TEAM_NEWS push copy names only the teams the member follows', async () => {
    const db = seed();
    const prisma = db.client() as any;
    const push = new PushNotificationsService(prisma, {} as any, {} as any, {} as any, {} as any);
    const notification: any = {
      category: PushNotificationCategory.TEAM_NEWS,
      description: 'stored copy',
      metadata: { teamUids: ['team-3', 'team-4', 'team-5', 'team-2'] },
    };

    await (push as any).personalizeTeamNewsCopy(ada, [notification]);

    expect(notification.metadata.followedTeamUids).toEqual(['team-2']);
    expect(notification.metadata.teamUids).toEqual(['team-2', 'team-3', 'team-4', 'team-5']);
    expect(notification.description).toBe('New updates from companies like Team 2, Team 3 + 2 more');
  });

  it('a member who follows no team but has calendar follows keeps the stored TEAM_NEWS copy', async () => {
    const db = seed();
    await db.client().follow.deleteMany({ where: { entityType: 'TEAM' } });
    const push = new PushNotificationsService(db.client() as any, {} as any, {} as any, {} as any, {} as any);
    const notification: any = {
      category: PushNotificationCategory.TEAM_NEWS,
      description: 'stored copy',
      metadata: { teamUids: ['team-3', 'team-4', 'team-5'] },
    };

    await (push as any).personalizeTeamNewsCopy(ada, [notification]);

    expect(notification.description).toBe('stored copy');
    expect(notification.metadata.followedTeamUids).toBeUndefined();
  });
});
