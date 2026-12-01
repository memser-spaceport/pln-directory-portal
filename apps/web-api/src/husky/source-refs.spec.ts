import { buildSourceRefs } from './source-refs';

const NEWS_TOOLS = `Team: Acme [TeamLink](/teams/acme)
Title: Acme raises Series A [NewsLink](/home?news=news-1)
Source: https://example.com/acme`;

describe('buildSourceRefs', () => {
  it('keeps the in-product news path when the answer cites the external source URL', () => {
    const { sourceRefs, mismatches } = buildSourceRefs({
      content: 'Acme raised a round [1](https://example.com/acme).',
      toolResults: NEWS_TOOLS,
      llmSources: ['https://example.com/acme'],
    });

    expect(sourceRefs).toEqual([
      {
        index: 1,
        title: 'Acme raises Series A',
        type: 'news',
        directoryLink: '/home?news=news-1',
        externalUrl: 'https://example.com/acme',
      },
    ]);
    expect(mismatches).toEqual(['citation [1](https://example.com/acme) resolved to /home?news=news-1']);
  });

  it('turns a citation of an event location with a space into an event ref', () => {
    // The link that `eventLocationLink('South India')` of the IRL events tool gives.
    const link = '/events/irl?location=South%20India';
    const { sourceRefs } = buildSourceRefs({
      content: `- **New Test 2027**: Dec 31 [1](${link})`,
      toolResults: `Event ID: e-1\n[EventLink](${link})\nName: New Test 2027`,
    });

    expect(sourceRefs).toEqual([
      expect.objectContaining({ index: 1, type: 'event', directoryLink: '/events/irl?location=South%20India' }),
    ]);
  });

  it('pairs a job page with its apply URL and leaves an unknown citation external', () => {
    const { sourceRefs } = buildSourceRefs({
      content: 'See [1](/jobs/openings/role-1) and [2](https://elsewhere.example/post).',
      toolResults: `- Senior Backend Engineer, Rust [JobLink](/jobs/openings/role-1) Apply: https://jobs.example/apply/123
Team: Example [TeamLink](/teams/team-1)`,
      llmSources: ['/jobs/openings/role-1'],
    });

    expect(sourceRefs).toEqual([
      {
        index: 1,
        title: 'Senior Backend Engineer, Rust',
        type: 'job',
        directoryLink: '/jobs/openings/role-1',
        externalUrl: 'https://jobs.example/apply/123',
      },
      {
        index: 2,
        title: 'https://elsewhere.example/post',
        type: 'external',
        externalUrl: 'https://elsewhere.example/post',
      },
    ]);
  });

  it('appends an LLM source that was never cited', () => {
    const { sourceRefs, mismatches } = buildSourceRefs({
      content: 'No citations here.',
      toolResults: '',
      llmSources: ['https://example.com/only-in-sources'],
    });

    expect(sourceRefs).toEqual([
      {
        index: 1,
        title: 'https://example.com/only-in-sources',
        type: 'external',
        externalUrl: 'https://example.com/only-in-sources',
      },
    ]);
    expect(mismatches).toEqual(['LLM source https://example.com/only-in-sources was not cited; appended as external']);
  });

  it('reads a team name from the following Name line and a member LinkedIn URL only when it is absolute', () => {
    const { sourceRefs } = buildSourceRefs({
      content: 'Acme [1](https://directory.example/teams/acme) and Ada [2](/members/ada).',
      toolResults: `[TeamLink](/teams/acme)
Name: Acme
Website: https://acme.example

[MemberLink](/members/ada)
Name: Ada Lovelace
LinkedIn: ada-lovelace

[MemberLink](/members/grace)
Name: Grace
LinkedIn: https://www.linkedin.com/in/grace`,
    });

    expect(sourceRefs).toEqual([
      {
        index: 1,
        title: 'Acme',
        type: 'team',
        directoryLink: '/teams/acme',
        externalUrl: 'https://acme.example',
      },
      {
        index: 2,
        title: 'Ada Lovelace',
        type: 'member',
        directoryLink: '/members/ada',
      },
    ]);
  });

  it('uses the forum path as the directory link and the absolute forum URL as fallback', () => {
    const { sourceRefs } = buildSourceRefs({
      content: 'Discussed in [1](https://directory.example/forum/topics/1/9).',
      toolResults: `**Topic:** Storage sync [ForumLink](/forum/topics/1/9)
**Forum Link:** https://directory.example/forum/topics/1/9`,
    });

    expect(sourceRefs).toEqual([
      {
        index: 1,
        title: 'Storage sync',
        type: 'forum',
        directoryLink: '/forum/topics/1/9',
        externalUrl: 'https://directory.example/forum/topics/1/9',
      },
    ]);
  });

  it('resolves investor and warm intro citations to their in-product paths even when the model makes them absolute', () => {
    const { sourceRefs } = buildSourceRefs({
      content:
        'Mira [1](https://directory.protocol.ai/investors?mode=list&investorId=inv-mira) can be reached via Shawn [2](/investors?mode=warm-intros-v2&wi2_q=Mira%20Kowalczyk).',
      toolResults: `Investor DB record: Mira Kowalczyk [InvestorLink](/investors?mode=list&investorId=inv-mira)
                Firm: Cortex Frontier Fund

Warm intro: Mira Kowalczyk (General Partner, Cortex Frontier Fund) [WarmIntroLink](/investors?mode=warm-intros-v2&wi2_q=Mira%20Kowalczyk)
                Path 1: PL+1A, score 82%, direct PL connection`,
    });

    expect(sourceRefs).toEqual([
      {
        index: 1,
        title: 'Mira Kowalczyk',
        type: 'investor',
        directoryLink: '/investors?mode=list&investorId=inv-mira',
      },
      {
        index: 2,
        title: 'Mira Kowalczyk (General Partner, Cortex Frontier Fund)',
        type: 'warm_intro',
        directoryLink: '/investors?mode=warm-intros-v2&wi2_q=Mira%20Kowalczyk',
      },
    ]);
  });

  it('names only the team in front of each marker when several teams share one line', () => {
    const teamsLine =
      'Teams: Speculative Technologies (Ancestor) [TeamLink](/teams/spec), Science (Ancestor) [TeamLink](/teams/science), Synchron (Ancestor) [TeamLink](/teams/synchron)';
    const { sourceRefs } = buildSourceRefs({
      content: 'See [1](/teams/synchron).',
      toolResults: teamsLine,
    });

    expect(sourceRefs).toEqual([
      {
        index: 1,
        title: 'Synchron (Ancestor)',
        type: 'team',
        directoryLink: '/teams/synchron',
      },
    ]);
  });

  it('splits a pasted team line into one source per team', () => {
    const teamsLine =
      'Teams: Speculative Technologies (Ancestor) [TeamLink](/teams/spec), Science (Ancestor) [TeamLink](/teams/science)';
    const { sourceRefs } = buildSourceRefs({
      content: 'These teams match the focus area.',
      toolResults: `Title: Neurotech\n${teamsLine}`,
      llmSources: [teamsLine],
    });

    expect(sourceRefs).toEqual([
      {
        index: 1,
        title: 'Speculative Technologies (Ancestor)',
        type: 'team',
        directoryLink: '/teams/spec',
      },
      {
        index: 2,
        title: 'Science (Ancestor)',
        type: 'team',
        directoryLink: '/teams/science',
      },
    ]);
  });

  it('resolves an uncited LLM source to the in-product path it names', () => {
    const { sourceRefs } = buildSourceRefs({
      content: 'Mira is reachable [1](/investors?mode=warm-intros-v2&wi2_q=Mira).',
      toolResults: `Warm intro: Mira [WarmIntroLink](/investors?mode=warm-intros-v2&wi2_q=Mira)

Warm intro: Devin Okafor [WarmIntroLink](/investors?mode=warm-intros-v2&wi2_q=Devin%20Okafor)`,
      llmSources: [
        '/investors?mode=warm-intros-v2&wi2_q=Mira',
        'https://directory.protocol.ai/investors?mode=warm-intros-v2&wi2_q=Devin%20Okafor',
      ],
    });

    expect(sourceRefs[1]).toEqual({
      index: 2,
      title: 'Devin Okafor',
      type: 'warm_intro',
      directoryLink: '/investors?mode=warm-intros-v2&wi2_q=Devin%20Okafor',
    });
    expect(sourceRefs).toHaveLength(2);
  });
});

describe('buildSourceRefs with web search results', () => {
  const WEB_TOOLS = `Web search results (public web, not directory data).
Summary: Saturn Grid builds grid storage software.

Web page: Saturn Grid - About [WebLink](https://saturngrid.example/about)
Web page: Saturn Grid raises seed [WebLink](https://news.example/saturn-grid-seed)`;

  it('turns a cited web page into a web source with an external URL and no directory link', () => {
    const { sourceRefs, mismatches } = buildSourceRefs({
      content:
        'Saturn Grid is a team in the directory [1](/teams/saturn). From the web: it builds grid storage software [2](https://saturngrid.example/about).',
      toolResults: `Team: Saturn Grid [TeamLink](/teams/saturn)\n\n${WEB_TOOLS}`,
      llmSources: ['/teams/saturn', 'https://saturngrid.example/about'],
    });

    expect(sourceRefs).toEqual([
      { index: 1, title: 'Saturn Grid', type: 'team', directoryLink: '/teams/saturn' },
      { index: 2, title: 'Saturn Grid - About', type: 'web', externalUrl: 'https://saturngrid.example/about' },
    ]);
    expect(mismatches).toEqual([]);
  });

  it('appends an uncited web page from the LLM sources as a web source', () => {
    const { sourceRefs } = buildSourceRefs({
      content: 'It builds grid storage software [1](https://saturngrid.example/about).',
      toolResults: WEB_TOOLS,
      llmSources: ['https://saturngrid.example/about', 'https://news.example/saturn-grid-seed'],
    });

    expect(sourceRefs).toEqual([
      { index: 1, title: 'Saturn Grid - About', type: 'web', externalUrl: 'https://saturngrid.example/about' },
      { index: 2, title: 'Saturn Grid raises seed', type: 'web', externalUrl: 'https://news.example/saturn-grid-seed' },
    ]);
  });

  it('keeps a cited URL that no tool returned as external, not web', () => {
    const { sourceRefs } = buildSourceRefs({
      content: 'See [1](https://unknown.example/page).',
      toolResults: WEB_TOOLS,
    });

    expect(sourceRefs).toEqual([
      {
        index: 1,
        title: 'https://unknown.example/page',
        type: 'external',
        externalUrl: 'https://unknown.example/page',
      },
    ]);
  });

  it('gives an answer from directory data only no web source', () => {
    const { sourceRefs } = buildSourceRefs({
      content: 'Acme is hiring [1](/jobs/openings/role-1).',
      toolResults: '- Senior Backend Engineer [JobLink](/jobs/openings/role-1)',
      llmSources: ['/jobs/openings/role-1'],
    });

    expect(sourceRefs.some((ref) => ref.type === 'web')).toBe(false);
  });

  it('matches a web page by its full URL, not by a path that another site shares', () => {
    const { sourceRefs } = buildSourceRefs({
      content: 'Foo [1](https://foo.example/). Bar [2](https://bar.example/).',
      toolResults: `Web page: Foo [WebLink](https://foo.example/)
Web page: Bar [WebLink](https://bar.example/)`,
      llmSources: ['https://foo.example/', 'https://bar.example/'],
    });

    expect(sourceRefs).toEqual([
      { index: 1, title: 'Foo', type: 'web', externalUrl: 'https://foo.example/' },
      { index: 2, title: 'Bar', type: 'web', externalUrl: 'https://bar.example/' },
    ]);
  });
});

describe('buildSourceRefs matching of absolute URLs', () => {
  const TEAM_WITH_SITE = (website: string) => `Team: Saturn Grid [TeamLink](/teams/t1)
Website: ${website}`;

  it('does not link a cited site root to a team whose website is another site', () => {
    const { sourceRefs } = buildSourceRefs({
      content:
        'Saturn Grid is in the directory [1](/teams/t1). From the web: it ships storage [2](https://example.org/).',
      toolResults: `${TEAM_WITH_SITE('https://saturngrid.io')}\n\nWeb page: Example [WebLink](https://example.org/)`,
    });

    expect(sourceRefs).toEqual([
      {
        index: 1,
        title: 'Saturn Grid',
        type: 'team',
        directoryLink: '/teams/t1',
        externalUrl: 'https://saturngrid.io',
      },
      { index: 2, title: 'Example', type: 'web', externalUrl: 'https://example.org/' },
    ]);
  });

  it('keeps a URL on another site with the same path as a team website external', () => {
    const { sourceRefs } = buildSourceRefs({
      content: 'See [1](https://other.org/about).',
      toolResults: TEAM_WITH_SITE('https://saturngrid.io/about'),
    });

    expect(sourceRefs).toEqual([
      { index: 1, title: 'https://other.org/about', type: 'external', externalUrl: 'https://other.org/about' },
    ]);
  });

  it('still links the team when the answer cites its own website with www and a trailing slash', () => {
    const { sourceRefs } = buildSourceRefs({
      content: 'Saturn Grid [1](https://www.saturngrid.io/).',
      toolResults: TEAM_WITH_SITE('https://saturngrid.io'),
    });

    expect(sourceRefs).toEqual([
      {
        index: 1,
        title: 'Saturn Grid',
        type: 'team',
        directoryLink: '/teams/t1',
        externalUrl: 'https://saturngrid.io',
      },
    ]);
  });

  it('still links the directory page when the answer cites it as an absolute directory URL', () => {
    const { sourceRefs } = buildSourceRefs({
      content: 'Saturn Grid [1](https://directory.example/teams/t1).',
      toolResults: TEAM_WITH_SITE('https://saturngrid.io'),
    });

    expect(sourceRefs).toEqual([
      {
        index: 1,
        title: 'Saturn Grid',
        type: 'team',
        directoryLink: '/teams/t1',
        externalUrl: 'https://saturngrid.io',
      },
    ]);
  });

  it('does not treat an uncited LLM source on another site as already represented by a team website', () => {
    const { sourceRefs } = buildSourceRefs({
      content: 'Saturn Grid [1](/teams/t1).',
      toolResults: TEAM_WITH_SITE('https://saturngrid.io'),
      llmSources: ['https://example.org/'],
    });

    expect(sourceRefs[1]).toEqual({
      index: 2,
      title: 'https://example.org/',
      type: 'external',
      externalUrl: 'https://example.org/',
    });
  });
});
