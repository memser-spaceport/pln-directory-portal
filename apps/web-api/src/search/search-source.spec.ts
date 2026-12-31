import { OpenSearchService } from '../opensearch/opensearch.service';
import { PrismaService } from '../shared/prisma.service';
import { SearchService } from './search.service';

const reply = (pid: number, content: string) => ({
  pid,
  uidAuthor: pid + 100,
  content,
  timestamp: `2026-12-0${pid}T10:00:00.000Z`,
  url: `/post/${pid}`,
  author: { name: `Author ${pid}`, image: `https://img/${pid}.png`, username: `author${pid}`, slug: `author-${pid}` },
});

/** One made-up document per index, with what the real index keeps beside the fields the results show. */
const DOCS: Record<string, Array<{ _source: Record<string, unknown>; highlight?: Record<string, string[]> }>> = {
  event: [
    {
      _source: {
        uid: 'e1',
        name: 'Kite Day',
        image: 'https://img/e1.png',
        eventUrl: 'https://events.example/kite-day',
        description: 'A long description',
        additionalInfo: '{"tags":["kites"]}',
        name_suggest: { input: ['Kite'] },
        slug: 'kite-day',
      },
    },
  ],
  project: [{ _source: { uid: 'p1', name: 'Kite Kit', image: '', readMe: 'A long read me', tags: ['kites'] } }],
  team: [{ _source: { uid: 't1', name: 'Kite Works', image: '', longDescription: 'A long description' } }],
  member: [
    {
      _source: {
        uid: 'm1',
        name: 'Kit Moss',
        image: 'https://img/m1.png',
        bio: 'A long bio',
        officeHoursUrl: 'https://cal.example/kit',
        scheduleMeetingCount: 3,
        availableToConnect: true,
        internalNote: 'only for the index',
      },
    },
  ],
  forum_thread: [
    {
      _source: {
        uid: 'f1',
        tid: 7,
        cid: 2,
        name: 'Kites',
        topicTitle: 'Kites',
        topicSlug: 'kites',
        topicUrl: '/topic/7',
        replyCount: 4,
        lastReplyAt: '2026-12-04T10:00:00.000Z',
        rootPost: reply(1, 'The first post about kites'),
        replies: [reply(2, 'A kite needs wind'), reply(3, 'No match here'), reply(4, 'My kite is red')],
      },
      highlight: { 'replies.content': ['A <em>kite</em> needs wind', 'My <em>kite</em> is red'] },
    },
  ],
};

describe('the source of a search result (LAB-3835)', () => {
  const prisma = { team: { findMany: jest.fn().mockResolvedValue([]) } } as unknown as PrismaService;
  const openSearch = {
    searchWithLimit: async (index: string) => ({
      body: { hits: { hits: DOCS[index].map((doc) => ({ _id: doc._source.uid, _score: 1, ...doc })) } },
    }),
  } as unknown as OpenSearchService;
  const search = (isAuthenticated = true) =>
    new SearchService(openSearch, prisma).fetchAllIndices('kite', { canReadForum: true, isAuthenticated });

  it('of an event has only the link that the result opens', async () => {
    const { events } = await search();
    expect(events[0]).toMatchObject({ uid: 'e1', name: 'Kite Day', image: 'https://img/e1.png' });
    expect(events[0].source).toEqual({ eventUrl: 'https://events.example/kite-day' });
  });

  it('is not sent for teams, projects and members: the item itself has what the row shows', async () => {
    const { teams, projects, members } = await search();
    for (const item of [teams[0], projects[0], members[0]]) expect(item).not.toHaveProperty('source');
    expect(members[0]).toEqual({
      uid: 'm1',
      name: 'Kit Moss',
      image: 'https://img/m1.png',
      index: 'members',
      matches: [],
      scheduleMeetingCount: 3,
      officeHoursUrl: 'https://cal.example/kit',
      availableToConnect: true,
    });
  });

  it('of a forum thread has the topic ids, the author of the first post and only the replies that match', async () => {
    const { forumThreads } = await search();
    const author = (pid: number) => ({ name: `Author ${pid}`, image: `https://img/${pid}.png` });
    expect(forumThreads[0].source).toEqual({
      tid: 7,
      cid: 2,
      rootPost: { timestamp: '2026-12-01T10:00:00.000Z', author: author(1) },
      replies: [
        { pid: 2, timestamp: '2026-12-02T10:00:00.000Z', author: author(2) },
        { pid: 4, timestamp: '2026-12-04T10:00:00.000Z', author: author(4) },
      ],
    });
    expect(forumThreads[0].matches.map(({ pid }) => pid)).toEqual([2, 4]);
  });

  it('is the same in the top results', async () => {
    const { top, events, forumThreads } = await search();
    expect(top).toHaveLength(5);
    expect(top.find(({ index }) => index === 'events')).toEqual(events[0]);
    expect(top.find(({ index }) => index === 'forumThreads')).toEqual(forumThreads[0]);
  });

  it.each([true, false])('sends nothing else of an index document (signed in: %s)', async (isAuthenticated) => {
    const text = JSON.stringify(await search(isAuthenticated));
    for (const unused of ['A long', 'internalNote', '_suggest', 'additionalInfo', 'readMe', 'username', '/post/']) {
      expect(text).not.toContain(unused);
    }
  });

  it('still hides the booking link from a signed-out visitor', async () => {
    const { members, top } = await search(false);
    expect(members[0].officeHoursUrl).toBeNull();
    expect(JSON.stringify(top)).not.toContain('cal.example');
  });

  it('takes a thread with no replies and no author', async () => {
    const [thread] = DOCS.forum_thread;
    const old = { ...thread };
    thread._source = { ...thread._source, rootPost: undefined, replies: undefined };
    thread.highlight = {};
    const { forumThreads } = await search();
    Object.assign(thread, old);
    expect(forumThreads[0].source).toEqual({ tid: 7, cid: 2, replies: [] });
  });
});
