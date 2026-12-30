import * as cheerio from 'cheerio';
import { BROWSER_REQUEST_HEADERS } from '../team-enrichment/team-enrichment-http.util';
import { TEAM_FUNDING_FETCH_TIMEOUT_MS, TEAM_FUNDING_PAGE_TEXT_LIMIT } from './team-funding.constants';
import { isBlockedOrPrivatePage, isPublicHttpUrl } from './team-funding-verification';

export type FetchedPage = {
  url: string;
  sourceName: string;
  text: string;
  html: string;
};

export async function fetchPublicPage(url: string, sourceName: string): Promise<FetchedPage | null> {
  if (!isPublicHttpUrl(url)) {
    return null;
  }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TEAM_FUNDING_FETCH_TIMEOUT_MS);
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow' as RequestRedirect,
      headers: { ...BROWSER_REQUEST_HEADERS },
    });
    clearTimeout(timeout);
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok || !/text\/html|application\/xhtml|text\/plain/i.test(contentType)) {
      return null;
    }
    const html = await response.text();
    if (isBlockedOrPrivatePage(html, response.status)) {
      return null;
    }
    const text = htmlToText(html);
    if (!text) {
      return null;
    }
    return { url, sourceName, text, html };
  } catch {
    return null;
  }
}

export function htmlToText(html: string): string {
  const $ = cheerio.load(html);
  $('script, style, noscript').remove();
  return $('body').text().replace(/\s+/g, ' ').trim().slice(0, TEAM_FUNDING_PAGE_TEXT_LIMIT);
}

export function findPortfolioUrl(website: string, html: string): string | null {
  const $ = cheerio.load(html);
  let found: string | null = null;
  $('a[href]').each((_, el) => {
    if (found) {
      return;
    }
    const href = $(el).attr('href');
    const label = `${$(el).text()} ${href ?? ''}`.toLowerCase();
    if (!href || !/portfolio|companies|investments/.test(label)) {
      return;
    }
    try {
      found = new URL(href, website).toString();
    } catch {
      found = null;
    }
  });
  return found;
}
