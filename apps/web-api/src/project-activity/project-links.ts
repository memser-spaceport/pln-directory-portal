export type GithubLink = { owner: string; repo: string | null };

/** At most this many GitHub links of one project are read. */
export const MAX_GITHUB_LINKS = 10;

const GITHUB_HOSTS = new Set(['github.com', 'www.github.com']);
/** First path segments of github.com pages that are not an account. */
const GITHUB_PAGES = new Set([
  'about',
  'apps',
  'collections',
  'enterprise',
  'explore',
  'features',
  'login',
  'marketplace',
  'orgs',
  'pricing',
  'search',
  'settings',
  'sponsors',
  'topics',
]);
const NAME = /^[\w.-]+$/;

/** Sites that say nothing about whether the project itself still runs. */
const NOT_A_WEBSITE = [
  'github.com',
  'x.com',
  'twitter.com',
  'discord.com',
  'discord.gg',
  't.me',
  'telegram.me',
  'linkedin.com',
  'linktr.ee',
  'bit.ly',
  'lnkd.in',
  'tinyurl.com',
];

function toUrls(projectLinks: unknown): URL[] {
  if (!Array.isArray(projectLinks)) return [];
  return projectLinks.flatMap((link) => {
    const raw = typeof link?.url === 'string' ? link.url.trim() : '';
    if (!raw) return [];
    try {
      const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
      return url.protocol === 'http:' || url.protocol === 'https:' ? [url] : [];
    } catch {
      return [];
    }
  });
}

/** Repositories and accounts the project links to, each once. */
export function parseGithubLinks(projectLinks: unknown): GithubLink[] {
  const links = new Map<string, GithubLink>();
  for (const url of toUrls(projectLinks)) {
    if (!GITHUB_HOSTS.has(url.hostname)) continue;
    const segments = url.pathname.split('/').filter(Boolean);
    const isOrgPage = segments[0]?.toLowerCase() === 'orgs';
    const owner = isOrgPage ? segments[1] : segments[0];
    const repo = isOrgPage ? null : segments[1]?.replace(/\.git$/, '') || null;
    if (!owner || !NAME.test(owner) || GITHUB_PAGES.has(owner.toLowerCase())) continue;
    if (repo && (!NAME.test(repo) || /^\.+$/.test(repo))) continue;
    links.set(`${owner}/${repo ?? ''}`.toLowerCase(), { owner, repo });
  }
  return [...links.values()].slice(0, MAX_GITHUB_LINKS);
}

/** The project's own website: its first link that is not a code host, a social network or a URL shortener. */
export function findWebsite(projectLinks: unknown): string | null {
  const website = toUrls(projectLinks).find(
    ({ hostname }) => !NOT_A_WEBSITE.some((host) => hostname === host || hostname.endsWith(`.${host}`))
  );
  return website?.toString() ?? null;
}
