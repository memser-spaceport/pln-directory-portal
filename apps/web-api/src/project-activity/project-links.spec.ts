import { MAX_GITHUB_LINKS, findWebsite, parseGithubLinks } from './project-links';

const links = (...urls: unknown[]) => urls.map((url) => ({ name: 'Link', url }));

describe('parseGithubLinks', () => {
  it('reads repositories, accounts and organization pages', () => {
    expect(
      parseGithubLinks(
        links(
          'https://github.com/acme/atlas/tree/main/docs',
          'http://www.github.com/acme/tools.git',
          'github.com/solo',
          'https://github.com/orgs/acme-labs/repositories'
        )
      )
    ).toEqual([
      { owner: 'acme', repo: 'atlas' },
      { owner: 'acme', repo: 'tools' },
      { owner: 'solo', repo: null },
      { owner: 'acme-labs', repo: null },
    ]);
  });

  it('keeps each link once and at most the limit', () => {
    expect(parseGithubLinks(links('https://github.com/Acme/Atlas', 'https://github.com/acme/atlas/'))).toHaveLength(1);
    const many = Array.from({ length: MAX_GITHUB_LINKS + 5 }, (_, i) => `https://github.com/acme/repo-${i}`);
    expect(parseGithubLinks(links(...many))).toHaveLength(MAX_GITHUB_LINKS);
  });

  it('ignores other hosts, GitHub pages and unexpected characters', () => {
    expect(
      parseGithubLinks(
        links(
          'https://github.com.evil.test/acme/atlas',
          'https://gist.github.com/acme/1',
          'https://github.com/features/actions',
          'https://github.com/acme/at%2Flas',
          'https://github.com/acme/..%2f..%2fuser',
          'https://github.com/',
          'not a url',
          null
        )
      )
    ).toEqual([]);
  });

  it.each([null, undefined, {}, 'x', [null], [{}]])('returns nothing for %p', (value) => {
    expect(parseGithubLinks(value)).toEqual([]);
    expect(findWebsite(value)).toBeNull();
  });
});

describe('findWebsite', () => {
  it('takes the first link that is a site of the project', () => {
    expect(
      findWebsite(links('https://github.com/acme', 'https://x.com/acme', 'https://www.linkedin.com/a', 'atlas.example'))
    ).toBe('https://atlas.example/');
  });

  it('does not take a host that only ends like a social network', () => {
    expect(findWebsite(links('https://netflix.com'))).toBe('https://netflix.com/');
  });

  it('ignores links that are not http', () => {
    expect(findWebsite(links('ftp://atlas.example', 'mailto:a@atlas.example'))).toBeNull();
  });
});
