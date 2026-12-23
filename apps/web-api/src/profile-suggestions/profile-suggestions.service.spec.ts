import { stat } from 'fs/promises';
import { InMemoryPrisma, InMemoryTables } from '../pl-events/fixtures/in-memory-prisma';
import { tieBreaker } from './profile-suggestions.logic';
import {
  MEMBER_POOL_TTL_MS,
  ProfileSuggestionsService,
  RANKING_TTL_SECONDS,
  RECENT_RANKING_TTL_MS,
  RECENT_RANKINGS_MAX,
} from './profile-suggestions.service';

type Row = Record<string, any>;

const area = (uid: string, ancestorAreaUid = uid) => ({
  focusAreaUid: uid,
  ancestorAreaUid,
  focusArea: { uid, title: `Area ${uid}` },
});
const tag = (uid: string) => ({ uid, title: `Tag ${uid}` });

const team = (uid: string, over: Row = {}): Row => ({
  uid,
  name: `Team ${uid}`,
  status: 'ACTIVE',
  accessLevel: 'L1',
  shortDescription: null,
  logo: null,
  teamFocusAreas: [],
  industryTags: [],
  ...over,
});

/** A listed member: approved, verified, with a photo. */
const member = (uid: string, over: Row = {}): Row => ({
  uid,
  name: `Member ${uid}`,
  imageUid: `img-${uid}`,
  image: { url: `https://img/${uid}` },
  bio: null,
  officeHours: null,
  plnStartDate: null,
  isVerified: true,
  isServiceAccount: false,
  deletedAt: null,
  memberApproval: { state: 'APPROVED' },
  policyAssignmentsV2: [],
  memberPermissionsV2: [],
  ...over,
});

let roleId = 0;
const role = (memberUid: string, teamUid: string, over: Row = {}): Row => ({
  id: ++roleId,
  memberUid,
  teamUid,
  role: null,
  roleTags: [],
  mainTeam: false,
  ...over,
});

function setup(tables: InMemoryTables) {
  const db = new InMemoryPrisma(tables);
  const client = db.client();
  const store = new Map<string, unknown>();
  const cache = {
    get: jest.fn(async (key: string) => store.get(key)),
    set: jest.fn(async (...[key, value]: [string, unknown, unknown?]) => void store.set(key, value)),
  };
  const logger = { error: jest.fn() };
  const create = () => new ProfileSuggestionsService(client as never, cache as never, logger as never);
  return { db, client, store, cache, logger, create, service: create() };
}

/** The real one: some tests replace the timers. */
const nextTurn = setImmediate;

/** Lets everything that waits only for promises finish. */
async function settle() {
  for (let i = 0; i < 300; i++) await Promise.resolve();
}

/** The turn of the event loop after a time limit, in which a late answer is still read. Fake timers give it 1 ms. */
const lastTurn = () => jest.advanceTimersByTime(1);

const uids = (items: { uid: string }[]) => items.map((item) => item.uid);

const cacheKey = (kind: 'member' | 'team', uid: string) =>
  `${process.env.ENVIRONMENT}:profile-suggestions:v2:${kind}:${uid}`;

/** Keeps the process busy, as heavy work of other requests does. */
function block(ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end);
}

/** Everyone below is in a team that shares focus area `a` with the subject's team. */
function memberTables(others: Row[], roles?: Row[]): InMemoryTables {
  return {
    member: [member('me'), ...others],
    team: [team('mine', { teamFocusAreas: [area('a')] }), team('other', { teamFocusAreas: [area('a')] })],
    teamMemberRole: [role('me', 'mine'), ...(roles ?? others.map((row) => role(row.uid, 'other')))],
  };
}

describe('ProfileSuggestionsService.forMember', () => {
  const NOW = new Date('2026-12-21T12:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers('modern').setSystemTime(NOW);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns the 3 best members, best first, in the contract shape', async () => {
    const { service } = setup({
      member: [member('me'), member('one'), member('three'), member('two'), member('none')],
      team: [
        team('mine', { teamFocusAreas: [area('a')], industryTags: [tag('t')] }),
        team('area', { teamFocusAreas: [area('a')] }),
        team('both', { name: 'Both Labs', teamFocusAreas: [area('a')], industryTags: [tag('t')] }),
        team('unrelated', { teamFocusAreas: [area('z')], industryTags: [tag('y')] }),
      ],
      teamMemberRole: [
        role('me', 'mine', { role: 'CTO' }),
        role('one', 'area'),
        role('two', 'both'),
        role('three', 'both', { role: 'CTO' }),
        role('none', 'unrelated', { role: 'Designer' }),
      ],
    });
    const items = await service.forMember('me');
    expect(uids(items)).toEqual(['three', 'two', 'one']);
    expect(items[0]).toEqual({
      uid: 'three',
      name: 'Member three',
      image: 'https://img/three',
      subtitle: 'CTO · Both Labs',
    });
  });

  it('needs one match: office hours and a new join date are none', async () => {
    const newcomer = member('newcomer', { officeHours: 'https://cal/x', plnStartDate: new Date('2026-12-20') });
    const tables = memberTables([newcomer]);
    tables.team = [team('mine', { teamFocusAreas: [area('a')] }), team('other', { teamFocusAreas: [area('b')] })];
    expect(await setup(tables).service.forMember('me')).toEqual([]);
  });

  it.each([
    ['office hours', { officeHours: 'https://cal/x' }],
    ['a new join date', { plnStartDate: new Date('2026-12-20') }],
  ])('does not change the order for %s', async (_name, over) => {
    const others = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
    const plain = uids(await setup(memberTables(others.map((uid) => member(uid)))).service.forMember('me'));
    const last = others.find((uid) => !plain.includes(uid)) as string;
    const changed = others.map((uid) => member(uid, uid === last ? over : {}));
    expect(uids(await setup(memberTables(changed)).service.forMember('me'))).toEqual(plain);
  });

  it('matches a role on its own', async () => {
    const tables = memberTables([member('peer')], [role('peer', 'other', { role: 'cto ' })]);
    tables.team = [team('mine'), team('other')];
    tables.teamMemberRole?.splice(0, 1, role('me', 'mine', { role: 'CTO' }));
    expect(uids(await setup(tables).service.forMember('me'))).toEqual(['peer']);
  });

  it('matches a role tag on its own', async () => {
    const tables = memberTables([member('peer')], [role('peer', 'other', { role: 'Boss', roleTags: ['CTO'] })]);
    tables.team = [team('mine'), team('other')];
    tables.teamMemberRole?.splice(0, 1, role('me', 'mine', { role: 'Head', roleTags: ['CTO'] }));
    expect(uids(await setup(tables).service.forMember('me'))).toEqual(['peer']);
  });

  it('does not count funding stage, technologies or shared events', async () => {
    const extra = { fundingStage: { title: 'Seed' }, technologies: [{ title: 'IPFS' }] };
    const event = { eventGuests: [{ eventUid: 'e' }] };
    const tables = memberTables([member('peer', event)]);
    tables.member = [member('me', event), member('peer', event)];
    tables.team = [team('mine', extra), team('other', extra)];
    expect(await setup(tables).service.forMember('me')).toEqual([]);
  });

  it('never suggests the profile itself or a duplicate', async () => {
    const tables = memberTables([member('twice')], [role('twice', 'other'), role('twice', 'third')]);
    tables.team?.push(team('third', { teamFocusAreas: [area('a')] }));
    expect(uids(await setup(tables).service.forMember('me'))).toEqual(['twice']);
  });

  it('never suggests a teammate, also one with matching tags, areas and role, here and in another team', async () => {
    const shares = { teamFocusAreas: [area('a')], industryTags: [tag('t')] };
    const { service, store } = setup({
      member: [member('me'), member('mate'), member('mate-elsewhere-too'), member('stranger')],
      team: [team('mine', shares), team('other', shares)],
      teamMemberRole: [
        role('me', 'mine', { role: 'CTO' }),
        role('mate', 'mine', { role: 'CTO' }),
        role('mate-elsewhere-too', 'mine', { role: 'CTO' }),
        role('mate-elsewhere-too', 'other', { role: 'CTO', mainTeam: true }),
        role('stranger', 'other'),
      ],
    });
    expect(uids(await service.forMember('me'))).toEqual(['stranger']);
    // Not in the ranking either, where they would take the places of others.
    expect([...store.values()]).toEqual([['stranger']]);
  });

  it.each([
    ['a service account', { isServiceAccount: true }],
    ['a pending member', { memberApproval: { state: 'PENDING' } }],
    ['a rejected member', { memberApproval: { state: 'REJECTED' } }],
    ['an unverified member', { isVerified: false }],
    ['a deleted member', { deletedAt: new Date('2026-12-01') }],
    ['a member with no photo and no bio', { imageUid: null, image: null, bio: null }],
    ['a member with no photo and an empty bio', { imageUid: null, image: null, bio: '<p>&nbsp;</p>' }],
  ])('leaves out %s, in the ranking and in the live read', async (_name, over) => {
    const { service, store, create } = setup(memberTables([member('shown'), member('hidden', over)]));
    expect(uids(await service.forMember('me'))).toEqual(['shown']);
    const [key] = [...store.keys()];
    expect(store.get(key)).toEqual(['shown']);
    store.set(key, ['hidden', 'shown']);
    expect(uids(await create().forMember('me'))).toEqual(['shown']);
  });

  it('keeps a member with bio text and no photo, with a null image', async () => {
    const { service } = setup(memberTables([member('writer', { imageUid: null, image: null, bio: '<p>Hi.</p>' })]));
    expect(await service.forMember('me')).toEqual([
      { uid: 'writer', name: 'Member writer', image: null, subtitle: 'Team other' },
    ]);
  });

  it('ignores a deleted team, and matches through an L0 team without naming it', async () => {
    const gone = { status: 'INACTIVE', teamFocusAreas: [area('a')] };
    const { service } = setup({
      member: [member('me'), member('via-deleted'), member('via-l0'), member('moved')],
      team: [
        team('mine', { teamFocusAreas: [area('a')] }),
        team('gone', gone),
        team('quiet', { accessLevel: 'L0', teamFocusAreas: [area('a')] }),
      ],
      teamMemberRole: [
        role('me', 'mine'),
        role('via-deleted', 'gone'),
        role('via-l0', 'quiet'),
        role('moved', 'gone', { mainTeam: true, role: 'Old role' }),
        role('moved', 'quiet', { role: 'New role' }),
      ],
    });
    const items = await service.forMember('me');
    expect(uids(items).sort()).toEqual(['moved', 'via-l0']);
    expect(items.find((item) => item.uid === 'moved')?.subtitle).toBe('New role');
    expect(items.find((item) => item.uid === 'via-l0')?.subtitle).toBe('');
  });

  it('names the next team that is neither L0 nor deleted, also one with no access level', async () => {
    const { service } = setup({
      member: [member('me'), member('peer')],
      team: [
        team('mine', { teamFocusAreas: [area('a')] }),
        team('quiet', { accessLevel: 'L0', teamFocusAreas: [area('a')] }),
        team('gone', { status: 'INACTIVE' }),
        team('open', { accessLevel: null }),
      ],
      teamMemberRole: [
        role('me', 'mine'),
        role('peer', 'quiet', { mainTeam: true, role: 'CEO' }),
        role('peer', 'gone', { role: 'Old role' }),
        role('peer', 'open', { role: 'Advisor' }),
      ],
    });
    expect((await service.forMember('me'))[0].subtitle).toBe('Advisor · Team open');
  });

  it("does not match through the profile's own deleted team", async () => {
    const tables = memberTables([member('peer')]);
    tables.team = [
      team('mine', { status: 'INACTIVE', teamFocusAreas: [area('a')] }),
      team('other', { teamFocusAreas: [area('a')] }),
    ];
    expect(await setup(tables).service.forMember('me')).toEqual([]);
  });

  it.each([
    ['unknown', null],
    ['deleted', { deletedAt: new Date('2026-12-01') }],
    ['pending', { memberApproval: { state: 'PENDING' } }],
    ['rejected', { memberApproval: { state: 'REJECTED' } }],
    ['a service account', { isServiceAccount: true }],
  ])('answers an empty list when the profile is %s, also with a cached ranking', async (_name, over) => {
    const tables = memberTables([member('peer')]);
    tables.member = [...(over ? [member('me', over)] : []), member('peer')];
    const { service, store, cache } = setup(tables);
    store.set(`${process.env.ENVIRONMENT}:profile-suggestions:v2:member:me`, ['peer']);
    expect(await service.forMember('me')).toEqual([]);
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('answers for an approved member who is not verified: that page is public', async () => {
    const tables = memberTables([member('peer')]);
    tables.member = [member('me', { isVerified: false }), member('peer')];
    expect(uids(await setup(tables).service.forMember('me'))).toEqual(['peer']);
  });

  it('answers an empty list for a member with no team, and when nobody matches', async () => {
    const noTeam = memberTables([member('peer')]);
    noTeam.teamMemberRole = [role('peer', 'other')];
    expect(await setup(noTeam).service.forMember('me')).toEqual([]);
    expect(await setup(memberTables([])).service.forMember('me')).toEqual([]);
  });

  it('is not changed by email settings, bookings or attendance, and does not read them', async () => {
    const others = ['p1', 'p2', 'p3', 'p4'];
    const plain = await setup(memberTables(others.map((uid) => member(uid)))).service.forMember('me');
    const privateSignals = {
      notificationSetting: { subscribed: false, recommendationsEnabled: false, byFocusArea: false },
      interactions: [{ targetMemberUid: 'me', type: 'OFFICE_HOURS', createdAt: NOW }],
      targetInteractions: [{ sourceMemberUid: 'me', type: 'OFFICE_HOURS', createdAt: NOW }],
      eventGuests: [{ eventUid: 'e' }],
    };
    const tables = memberTables(others.map((uid) => member(uid, privateSignals)));
    tables.member?.splice(0, 1, member('me', privateSignals));
    const { service, client } = setup(tables);
    const findMany = jest.spyOn(client.member, 'findMany');
    const findUnique = jest.spyOn(client.member, 'findUnique');
    expect(await service.forMember('me')).toEqual(plain);
    expect(plain).toHaveLength(3);

    const selected = [...findMany.mock.calls, ...findUnique.mock.calls].map(([args]) => Object.keys(args?.select));
    expect(selected.length).toBeGreaterThan(3);
    // Contact columns, office hours and the join date are never loaded either.
    expect([...new Set(selected.flat())].sort()).toEqual([
      'bio',
      'image',
      'imageUid',
      'name',
      'teamMemberRoles',
      'uid',
    ]);
  });

  describe('cache', () => {
    it('ranks once per profile, keeps more than 3 uids for 6 hours, and separates profiles', async () => {
      const others = Array.from({ length: 14 }, (_, i) => member(`p${i}`));
      const { service, cache, store } = setup(memberTables(others));
      const first = await service.forMember('me');
      expect(await service.forMember('me')).toEqual(first);
      await service.forMember('p0');
      expect(cache.set).toHaveBeenCalledTimes(2);
      expect(cache.set.mock.calls[0][2]).toEqual({ ttl: RANKING_TTL_SECONDS });
      expect(RANKING_TTL_SECONDS).toBe(21600);
      const [mine, theirs] = [...store.values()] as string[][];
      expect(mine).toHaveLength(10);
      expect(theirs).not.toEqual(mine);
    });

    it('uses the ranking another process stored', async () => {
      const { service, cache, create } = setup(memberTables(['p1', 'p2', 'p3', 'p4'].map((uid) => member(uid))));
      const first = await service.forMember('me');
      expect(await create().forMember('me')).toEqual(first);
      expect(cache.set).toHaveBeenCalledTimes(1);
    });

    it('drops a cached member hidden since the ranking and shows the next one', async () => {
      const { service, db, cache } = setup(memberTables(['p1', 'p2', 'p3', 'p4'].map((uid) => member(uid))));
      const [first, second, third] = uids(await service.forMember('me'));
      const hidden = db.all('member').find((row) => row.uid === first) as Row;
      hidden.memberApproval = { state: 'REJECTED' };
      const after = uids(await service.forMember('me'));
      expect(after.slice(0, 2)).toEqual([second, third]);
      expect(after).toHaveLength(3);
      expect(after).not.toContain(first);
      expect(cache.set).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['with the cached ranking', false],
      ['after the cache was cleared, from candidates loaded before', true],
    ])('drops a member who joined a team of the profile since, %s', async (_name, cleared) => {
      expect(RECENT_RANKING_TTL_MS).toBeLessThan(MEMBER_POOL_TTL_MS);
      const { service, db, store, cache } = setup(memberTables(['p1', 'p2', 'p3', 'p4'].map((uid) => member(uid))));
      const [first, second, third] = uids(await service.forMember('me'));
      db.all('teamMemberRole').push(role(first, 'mine'));
      if (cleared) {
        store.clear();
        jest.setSystemTime(new Date(NOW.getTime() + RECENT_RANKING_TTL_MS));
      }
      const after = uids(await service.forMember('me'));
      expect(cache.set).toHaveBeenCalledTimes(cleared ? 2 : 1);
      expect(after.slice(0, 2)).toEqual([second, third]);
      expect(after).toHaveLength(3);
      expect(after).not.toContain(first);
    });

    it('drops a member who joined an L0 team of the profile', async () => {
      const tables = memberTables([member('peer')]);
      tables.team?.push(team('quiet', { accessLevel: 'L0' }));
      tables.teamMemberRole?.push(role('me', 'quiet'));
      const { service, db } = setup(tables);
      expect(uids(await service.forMember('me'))).toEqual(['peer']);
      db.all('teamMemberRole').push(role('peer', 'quiet'));
      expect(await service.forMember('me')).toEqual([]);
    });

    it('keeps a member who shares only a deleted team with the profile', async () => {
      const tables = memberTables([member('peer')]);
      tables.team?.push(team('gone', { status: 'INACTIVE' }));
      tables.teamMemberRole?.push(role('me', 'gone'), role('peer', 'gone'));
      expect(uids(await setup(tables).service.forMember('me'))).toEqual(['peer']);
    });

    it('waits 200 ms for a cache read that never answers, then ranks', async () => {
      const { service, cache, logger } = setup(memberTables([member('peer')]));
      cache.get.mockReturnValue(new Promise(() => undefined));
      const answered = jest.fn();
      service.forMember('me').then((items) => answered(uids(items)));
      await settle();
      jest.advanceTimersByTime(199);
      await settle();
      expect(answered).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      lastTurn();
      await settle();
      expect(answered).toHaveBeenCalledWith(['peer']);
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it('does not wait for a cache write that never answers', async () => {
      const { service, cache } = setup(memberTables([member('peer')]));
      cache.set.mockReturnValue(new Promise(() => undefined) as never);
      const answered = jest.fn();
      service.forMember('me').then((items) => answered(uids(items)));
      await settle();
      expect(cache.set).toHaveBeenCalledTimes(1);
      expect(answered).toHaveBeenCalledWith(['peer']);
    });

    // An unhandled rejection fails this test: Jest reports it as an error of the running test.
    it('has no unhandled rejection when the read or the write fails after the answer', async () => {
      const { service, cache, logger } = setup(memberTables([member('peer')]));
      const failures: ((error: Error) => void)[] = [];
      const pending = () => new Promise<never>((_resolve, reject) => failures.push(reject));
      cache.get.mockImplementation(pending);
      cache.set.mockImplementation(pending);
      const answered = jest.fn();
      service.forMember('me').then((items) => answered(uids(items)));
      await settle();
      jest.advanceTimersByTime(200);
      lastTurn();
      await settle();
      expect(answered).toHaveBeenCalledWith(['peer']);
      expect(failures).toHaveLength(2);
      failures.forEach((fail) => fail(new Error('late')));
      await new Promise((resolve) => nextTurn(resolve));
      await new Promise((resolve) => nextTurn(resolve));
      // The time limit, then the failed write.
      expect(logger.error).toHaveBeenCalledTimes(2);
    });

    it('leaves no timer behind when the cache answers', async () => {
      const { service } = setup(memberTables([member('peer')]));
      await service.forMember('me');
      expect(jest.getTimerCount()).toBe(0);
    });

    it('does not mix a member and a team with the same uid', async () => {
      const tables = memberTables([member('peer')]);
      tables.team?.push(team('me', { teamFocusAreas: [area('a')] }));
      const { service } = setup(tables);
      expect(uids(await service.forMember('me'))).toEqual(['peer']);
      expect(uids(await service.forTeam('me')).sort()).toEqual(['mine', 'other']);
    });

    it('still answers when the cache is down', async () => {
      const { service, cache, logger } = setup(memberTables([member('peer')]));
      cache.get.mockRejectedValue(new Error('redis down'));
      cache.set.mockRejectedValue(new Error('redis down'));
      expect(uids(await service.forMember('me'))).toEqual(['peer']);
      expect(logger.error).toHaveBeenCalledTimes(2);
    });

    it('loads the candidates once for many profiles, and again after 5 minutes', async () => {
      const { service, client } = setup(memberTables([member('p1'), member('p2')]));
      const teams = jest.spyOn(client.team, 'findMany');
      await Promise.all([service.forMember('me'), service.forMember('p1')]);
      expect(teams).toHaveBeenCalledTimes(1);
      jest.setSystemTime(new Date(NOW.getTime() + MEMBER_POOL_TTL_MS));
      await service.forMember('p2');
      expect(teams).toHaveBeenCalledTimes(2);
    });

    // Node runs due timers before it reads what arrived, so the time limit fires first when the process was busy.
    it('uses a known ranking that arrived while the process was busy', async () => {
      jest.useRealTimers();
      const { service, client, store, cache, logger } = setup(memberTables([member('p1'), member('p2')]));
      store.set(cacheKey('member', 'me'), ['p2']);
      cache.get.mockImplementation((key: string) => {
        // Real input, as from a socket: ready long before the block ends, and read only after it.
        const answer = stat(__filename).then(() => store.get(key));
        queueMicrotask(() => block(300));
        return answer;
      });
      const teams = jest.spyOn(client.team, 'findMany');
      expect(uids(await service.forMember('me'))).toEqual(['p2']);
      expect(teams).not.toHaveBeenCalled();
      expect(cache.set).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });

    it.each([
      ['member', 'forMember'],
      ['team', 'forTeam'],
    ] as const)('ranks a %s once for parallel first reads', async (_kind, read) => {
      const tables = memberTables([member('peer')]);
      tables.team?.push(team('me', { teamFocusAreas: [area('a')] }));
      const { service, cache } = setup(tables);
      const [first, second] = await Promise.all([service[read]('me'), service[read]('me')]);
      expect(first.length).toBeGreaterThan(0);
      expect(second).toEqual(first);
      expect(cache.get).toHaveBeenCalledTimes(1);
      expect(cache.set).toHaveBeenCalledTimes(1);
    });

    it('keeps a ranking in the process for 1 minute, so a cleared cache is not ignored for longer', async () => {
      const { service, db, store, cache } = setup(memberTables([member('peer')]));
      expect(uids(await service.forMember('me'))).toEqual(['peer']);
      store.set(cacheKey('member', 'me'), []);
      jest.setSystemTime(new Date(NOW.getTime() + 59_999));
      expect(uids(await service.forMember('me'))).toEqual(['peer']);
      expect(cache.get).toHaveBeenCalledTimes(1);
      jest.setSystemTime(new Date(NOW.getTime() + 60_000));
      expect(await service.forMember('me')).toEqual([]);
      expect(cache.get).toHaveBeenCalledTimes(2);
      // The new answer is kept for a minute of its own.
      jest.setSystemTime(new Date(NOW.getTime() + 119_999));
      store.clear();
      expect(await service.forMember('me')).toEqual([]);
      expect(cache.get).toHaveBeenCalledTimes(2);
      expect(db.all('member')).toHaveLength(2);
    });

    it('keeps at most 1000 rankings in the process and drops the oldest', async () => {
      const { service, client, cache } = setup({ team: [] });
      jest.spyOn(client.team, 'findFirst').mockImplementation(async (args) => ({ uid: args?.where?.AND?.[0]?.uid }));
      expect(RECENT_RANKINGS_MAX).toBe(1000);
      for (let i = 0; i < 1000; i++) await service.forTeam(`t${i}`);
      await service.forTeam('t0');
      expect(cache.get).toHaveBeenCalledTimes(1000);
      await service.forTeam('t1000');
      await service.forTeam('t1');
      await service.forTeam('t1000');
      expect(cache.get).toHaveBeenCalledTimes(1001);
      await service.forTeam('t0');
      expect(cache.get).toHaveBeenCalledTimes(1002);
    });

    it('logs a failing cache once a minute, with the number of failures left out', async () => {
      const { service, cache, logger } = setup(memberTables(['p1', 'p2', 'p3', 'p4'].map((uid) => member(uid))));
      cache.get.mockRejectedValue(new Error('redis down'));
      cache.set.mockRejectedValue(new Error('redis full'));
      const lines = () => logger.error.mock.calls.map(([line]) => line);
      await Promise.all(['me', 'p1', 'p2'].map((uid) => service.forMember(uid)));
      await settle();
      expect(lines()).toEqual([
        expect.stringMatching(/cache read failed for .*:member:me: redis down$/),
        expect.stringMatching(/cache write failed for .*: redis full$/),
      ]);
      jest.setSystemTime(new Date(NOW.getTime() + 59_999));
      await service.forMember('p3');
      await settle();
      expect(lines()).toHaveLength(2);
      jest.setSystemTime(new Date(NOW.getTime() + 60_000));
      await service.forMember('p4');
      await settle();
      expect(lines().slice(2)).toEqual([
        expect.stringMatching(/cache read failed for .*:member:p4: redis down \(3 more since the last line\)$/),
        expect.stringMatching(/cache write failed for .*:member:p4: redis full \(3 more since the last line\)$/),
      ]);
    });

    it('does not keep a failed load of the candidates', async () => {
      const { service, client } = setup(memberTables([member('peer')]));
      jest.spyOn(client.team, 'findMany').mockRejectedValueOnce(new Error('db down'));
      await expect(service.forMember('me')).rejects.toThrow('db down');
      expect(uids(await service.forMember('me'))).toEqual(['peer']);
    });
  });
});

describe('ProfileSuggestionsService.forTeam', () => {
  const subject = team('me', {
    teamFocusAreas: [area('a'), area('b')],
    industryTags: [tag('s'), tag('t'), tag('u')],
  });

  it('ranks by overlap of focus areas, then by overlap of tags', async () => {
    const { service } = setup({
      team: [
        subject,
        team('tags-only', { industryTags: [tag('s'), tag('t'), tag('u')] }),
        team('one-area', { teamFocusAreas: [area('a')] }),
        team('one-area-one-tag', { teamFocusAreas: [area('b')], industryTags: [tag('t'), tag('zzz')] }),
        team('two-areas', {
          teamFocusAreas: [area('a'), area('b')],
          logo: { url: 'https://img/two' },
          shortDescription: ' <p>Storage &amp; <b>compute</b></p> ',
        }),
        team('unrelated', { teamFocusAreas: [area('q')], industryTags: [tag('q')] }),
      ],
    });
    expect(await service.forTeam('me')).toEqual([
      { uid: 'two-areas', name: 'Team two-areas', image: 'https://img/two', subtitle: 'Storage & compute' },
      { uid: 'one-area-one-tag', name: 'Team one-area-one-tag', image: null, subtitle: '' },
      { uid: 'one-area', name: 'Team one-area', image: null, subtitle: '' },
    ]);
  });

  it('puts a team with a similar focus above one that ticks many areas or tags', async () => {
    const { service, store } = setup({
      team: [
        subject,
        team('many-areas', { teamFocusAreas: ['a', 'x', 'y', 'z'].map((uid) => area(uid)) }),
        team('many-tags', { teamFocusAreas: [area('a')], industryTags: ['s', 'x', 'y', 'z'].map(tag) }),
        team('two-tags', { teamFocusAreas: [area('a')], industryTags: [tag('s'), tag('t')] }),
        // Shares both areas and all tags, and has 9 more of each: 2 of 11 areas, against 1 of 2 for the others.
        team('everything', {
          teamFocusAreas: ['a', 'b', ...'123456789'].map((uid) => area(uid)),
          industryTags: ['s', 't', 'u', ...'123456789'].map(tag),
        }),
      ],
    });
    await service.forTeam('me');
    expect([...store.values()]).toEqual([['two-tags', 'many-tags', 'many-areas', 'everything']]);
  });

  it('counts all tags of a team, also those the profile does not have', async () => {
    const { service } = setup({
      team: [
        subject,
        team('two-of-three', { teamFocusAreas: [area('a')], industryTags: ['s', 't'].map(tag) }),
        team('all-and-six-more', {
          teamFocusAreas: [area('a')],
          industryTags: ['s', 't', 'u', ...'123456'].map(tag),
        }),
      ],
    });
    expect(uids(await service.forTeam('me'))).toEqual(['two-of-three', 'all-and-six-more']);
  });

  it('does not use a ranking cached by the version before this rule', async () => {
    const { service, store } = setup({ team: [subject, team('peer', { teamFocusAreas: [area('a')] })] });
    store.set(`${process.env.ENVIRONMENT}:profile-suggestions:v1:team:me`, []);
    expect(uids(await service.forTeam('me'))).toEqual(['peer']);
  });

  it('counts a focus area once, not once per ancestor', async () => {
    const { service } = setup({
      team: [
        subject,
        team('one-area-three-rows', { teamFocusAreas: [area('a'), area('a', 'root'), area('a', 'root2')] }),
        team('one-area-one-tag', { teamFocusAreas: [area('b')], industryTags: [tag('t')] }),
      ],
    });
    expect(uids(await service.forTeam('me'))).toEqual(['one-area-one-tag', 'one-area-three-rows']);
  });

  it('suggests a team that shares only a tag, or only a focus area', async () => {
    const { service } = setup({
      team: [
        subject,
        team('tag', { industryTags: [tag('t')] }),
        team('area', { teamFocusAreas: [area('a')] }),
        team('none'),
      ],
    });
    expect(uids(await service.forTeam('me'))).toEqual(['area', 'tag']);
  });

  it.each([
    ['an L0 team', { accessLevel: 'L0' }],
    ['a deleted team', { status: 'INACTIVE' }],
  ])('leaves out %s, in the ranking and in the live read', async (_name, over) => {
    const shares = { teamFocusAreas: [area('a')] };
    const { service, store, create } = setup({
      team: [subject, team('shown', { ...shares, accessLevel: null }), team('hidden', { ...shares, ...over })],
    });
    // `shown` has no access level: such a team is public.
    expect(uids(await service.forTeam('me'))).toEqual(['shown']);
    const [key] = [...store.keys()];
    expect(store.get(key)).toEqual(['shown']);
    store.set(key, ['hidden', 'shown']);
    expect(uids(await create().forTeam('me'))).toEqual(['shown']);
  });

  it.each([
    ['unknown', null],
    ['L0', { accessLevel: 'L0' }],
    ['deleted', { status: 'INACTIVE' }],
  ])('answers an empty list when the profile is %s, also with a cached ranking', async (_name, over) => {
    const { service, store, cache } = setup({
      team: [...(over ? [{ ...subject, ...over }] : []), team('peer', { teamFocusAreas: [area('a')] })],
    });
    store.set(`${process.env.ENVIRONMENT}:profile-suggestions:v2:team:me`, ['peer']);
    expect(await service.forTeam('me')).toEqual([]);
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('answers an empty list for a team with no focus area and no tag', async () => {
    const { service } = setup({ team: [team('me'), team('peer'), team('peer2', { industryTags: [tag('t')] })] });
    expect(await service.forTeam('me')).toEqual([]);
  });

  it('orders ties the same for every service instance, and differently for another profile', async () => {
    const shares = { teamFocusAreas: [area('a')] };
    const peers = Array.from({ length: 8 }, (_, i) => team(`p${i}`, shares));
    const tables = () => ({ team: [team('me', shares), team('you', shares), ...peers] });
    const mine = uids(await setup(tables()).service.forTeam('me'));
    expect(uids(await setup(tables()).service.forTeam('me'))).toEqual(mine);
    const others = [...peers.map((row) => row.uid), 'you'];
    const byHash = others.sort((a, b) => (tieBreaker('me', a) < tieBreaker('me', b) ? -1 : 1));
    expect(mine).toEqual(byHash.slice(0, 3));
    expect(uids(await setup(tables()).service.forTeam('you'))).not.toEqual(mine);
  });
});
