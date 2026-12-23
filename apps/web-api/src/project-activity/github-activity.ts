import { GithubLink } from './project-links';
import { GithubSignal } from './project-activity-rules';

const API = 'https://api.github.com';
const TIMEOUT_MS = 10_000;
/** Commits read per repository: enough to look past a run of bot commits. */
export const COMMITS_PER_REPO = 30;
/** Most recently pushed repositories read for a link to an organization or a user. */
export const REPOS_PER_ACCOUNT = 5;

export type RepoActivity = {
  name: string;
  url: string;
  archived: boolean;
  /** ISO date of the newest default-branch commit by a person. */
  lastCommitAt: string | null;
  botOnly: boolean;
};

export type GithubActivity = GithubSignal & {
  repos: RepoActivity[];
  /** Why part of the evidence could not be read; null when all of it was. */
  error: string | null;
};

type RepoInfo = { full_name: string; html_url: string; archived: boolean; fork: boolean };
type CommitInfo = {
  author: { login?: string; type?: string } | null;
  commit: { author: { name?: string } | null; committer: { date?: string } | null };
};

/** GitHub did not give an answer: rate limit, bad key, server error or timeout. */
class GithubUnavailableError extends Error {}

const isBot = ({ author, commit }: CommitInfo) =>
  author?.type === 'Bot' || [author?.login, commit.author?.name].some((name) => !!name && /\[bot\]$/i.test(name));

/** The body, or null when GitHub says that there is nothing there (404, 451, or 409 for an empty repository). */
async function get<T>(path: string, fetchImpl: typeof fetch): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${API}${path}`, {
      signal: controller.signal,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'directory-project-activity',
        ...(process.env.GITHUB_API_KEY ? { Authorization: `Bearer ${process.env.GITHUB_API_KEY}` } : {}),
      },
    });
    if ([404, 409, 451].includes(response.status)) return null;
    if (!response.ok) throw new GithubUnavailableError(`GitHub answered ${response.status}`);
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof GithubUnavailableError) throw error;
    throw new GithubUnavailableError(controller.signal.aborted ? 'GitHub timed out' : 'GitHub could not be reached');
  } finally {
    clearTimeout(timer);
  }
}

async function readRepo(repo: RepoInfo, fetchImpl: typeof fetch): Promise<RepoActivity> {
  const commits =
    (await get<CommitInfo[]>(`/repos/${repo.full_name}/commits?per_page=${COMMITS_PER_REPO}`, fetchImpl)) ?? [];
  const byPerson = commits.find((commit) => !isBot(commit));
  return {
    name: repo.full_name,
    url: repo.html_url,
    archived: repo.archived,
    lastCommitAt: byPerson?.commit.committer?.date ?? null,
    botOnly: commits.length > 0 && !byPerson,
  };
}

/** The repositories behind a link; null when the link leads nowhere. */
async function resolveLink({ owner, repo }: GithubLink, fetchImpl: typeof fetch): Promise<RepoInfo[] | null> {
  if (repo) {
    const info = await get<RepoInfo>(`/repos/${owner}/${repo}`, fetchImpl);
    return info && [info];
  }
  // One full page, so that forks and archived repositories do not crowd out the live ones.
  const query = 'sort=pushed&direction=desc&per_page=100';
  const all =
    (await get<RepoInfo[]>(`/orgs/${owner}/repos?type=public&${query}`, fetchImpl)) ??
    (await get<RepoInfo[]>(`/users/${owner}/repos?${query}`, fetchImpl));
  if (!all) return null;
  const own = all.filter(({ fork }) => !fork);
  const live = own.filter(({ archived }) => !archived);
  return (live.length > 0 ? live : own).slice(0, REPOS_PER_ACCOUNT);
}

/** Reads the newest commit by a person across everything the project links to on GitHub. Never throws. */
export async function readGithubActivity(
  links: GithubLink[],
  fetchImpl: typeof fetch = fetch
): Promise<GithubActivity> {
  const repos: RepoActivity[] = [];
  const missing: string[] = [];
  let error: string | null = null;

  for (const link of links) {
    try {
      const infos = await resolveLink(link, fetchImpl);
      if (!infos) missing.push(link.repo ? `${link.owner}/${link.repo}` : link.owner);
      for (const info of infos ?? []) repos.push(await readRepo(info, fetchImpl));
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  const times = repos.flatMap(({ lastCommitAt }) => (lastCommitAt ? [new Date(lastCommitAt).getTime()] : []));
  const lastActivityAt = times.length > 0 ? new Date(Math.max(...times)) : null;
  const allArchived = repos.length > 0 && missing.length === 0 && repos.every(({ archived }) => archived);
  const outcome =
    links.length === 0
      ? 'NO_LINK'
      : lastActivityAt || allArchived
      ? 'FOUND'
      : repos.some(({ botOnly }) => botOnly)
      ? 'BOT_ONLY'
      : 'NOT_FOUND';
  return { outcome, lastActivityAt, allArchived, missing, repos, error };
}
