import { randomBytes } from 'crypto';
import { PLEventAccess, PLEventFormat, PLEventStatus, PLEventType, Prisma } from '@prisma/client';
import moment from 'moment-timezone';
import sanitizeHtml from 'sanitize-html';
import { isDateOnly, PLEventBodyFields } from 'libs/contracts/src/schema/pl-event-body';
import type { PLEventDetails } from 'libs/contracts/src/schema/pl-event-details';
import { EVENT_DETAILS_KEY, readEventDetails } from './pl-event-details.mapper';
import {
  emailKey,
  HostEmailRow,
  hostEmailRowKey,
  HostLink,
  hostKey,
  hostLinkKey,
  linkForName,
  readHostLink,
  readStoredHostLinks,
} from './pl-event-host-match';

/**
 * Pure helpers of the event write path (LAB-3325): who the caller is, which status a new event gets, the derived
 * `type`, the slug, the description sanitizer, the dates and the stored shape. `PLEventWriteService` does the
 * database work with them.
 */

/**
 * Who writes the event. One write path serves all of them:
 *
 * | Actor | Status on create | May edit | May delete |
 * |---|---|---|---|
 * | member with `forum.write`, or directory admin | `APPROVED` | own (admin: any) | own (admin: any) |
 * | other member | `PENDING` | own | own, until approved |
 * | integration key with `events:write` | `APPROVED` | any | events of its team |
 */
export type EventActor =
  | { kind: 'member'; memberUid: string; trusted: boolean; isAdmin: boolean }
  | { kind: 'integration'; teamUid: string };

/** The status a new submission gets. The caller never chooses it. */
export function statusOnSubmit(actor: EventActor): PLEventStatus {
  if (actor.kind === 'integration') return PLEventStatus.APPROVED;
  if (actor.kind === 'member' && (actor.trusted || actor.isAdmin)) return PLEventStatus.APPROVED;
  return PLEventStatus.PENDING;
}

/**
 * `PLEvent.type`, which the invite-only rules of attendance read. Derived on every write: an invite event is
 * `INVITE_ONLY`, a virtual one `VIRTUAL`, anything else `IN_PERSON`.
 */
export function deriveEventType(
  format: PLEventFormat | null | undefined,
  accessOption: PLEventAccess | null | undefined
): PLEventType {
  if (accessOption === PLEventAccess.INVITE) return PLEventType.INVITE_ONLY;
  if (format === PLEventFormat.VIRTUAL) return PLEventType.VIRTUAL;
  return PLEventType.IN_PERSON;
}

const SLUG_SUFFIX_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

function randomSuffix(length = 6): string {
  return Array.from(randomBytes(length), (byte) => SLUG_SUFFIX_ALPHABET[byte % SLUG_SUFFIX_ALPHABET.length]).join('');
}

/** `Lisbon Builders Night` → `lisbon-builders-night-x7k2mq`. The random suffix keeps two events with one name apart. */
export function eventSlug(name: string, suffix: string = randomSuffix()): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return `${base || 'event'}-${suffix}`;
}

const DESCRIPTION_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'p',
    'br',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'strong',
    'b',
    'em',
    'i',
    'u',
    's',
    'strike',
    'ul',
    'ol',
    'li',
    'a',
    'blockquote',
    'span',
    'div',
  ],
  allowedAttributes: {
    a: ['href', 'target', 'rel'],
    '*': ['style'],
  },
  // Alignment is the only style the editor writes.
  allowedStyles: { '*': { 'text-align': [/^(left|right|center|justify)$/] } },
  allowedSchemes: ['http', 'https'],
  allowedSchemesAppliedToAttributes: ['href'],
  allowProtocolRelative: false,
  transformTags: {
    a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer' }),
  },
};

/**
 * Keeps text formatting only: paragraphs, headings, bold, italic, underline, strikethrough, lists, alignment, line
 * breaks and `http` / `https` links. Every other tag and attribute is dropped. Runs on every write.
 */
export function sanitizeEventDescription(description: string | null | undefined): string | null {
  if (description === null || description === undefined) return null;
  const clean = sanitizeHtml(description, DESCRIPTION_SANITIZE_OPTIONS).trim();
  return clean || null;
}

/** The instant of a body date: a date-time as it is, a day as its first or last instant in the event's time zone. */
export function resolveEventDate(value: string, edge: 'start' | 'end', timezone: string): Date {
  if (!isDateOnly(value)) return new Date(value);
  const day = moment.tz(value, 'YYYY-MM-DD', true, timezone);
  return (edge === 'start' ? day.startOf('day') : day.endOf('day')).toDate();
}

type Party = { name: string; logo: string | null };

/**
 * `PLEvent.privateDetails`: contact data returned only to the submitter and a directory admin. It is a column of
 * its own, not a key of `additionalInfo`, because several older reads return `additionalInfo` as it is.
 */
export type EventContacts = {
  hostEmail: string | null;
  /**
   * LAB-3655: the member or team the host was picked as, with the host name it was saved for. Kept here, not in the
   * details, because older reads return `additionalInfo` as it is and the link must not reveal a hidden member.
   */
  hostLink: (HostLink & { name: string }) | null;
  /**
   * LAB-3755: the member or team `hostEmail` was found to be on save, with the host name it was found for. Apart from
   * `hostLink`, which the form reads and sends back. No member, partner or public route returns it.
   */
  hostEmailMatch: (HostLink & { name: string }) | null;
  /** Co-hosts as the form sent them: their emails, saved links (LAB-3655) and email matches (LAB-3755). */
  coHosts: Array<{ name: string; email: string | null; link: HostLink | null; emailMatch: HostLink | null }>;
  /** The address parts the gathering was resolved from. */
  address: { city: string | null; state: string | null; country: string | null };
};

export function emptyEventContacts(): EventContacts {
  return {
    hostEmail: null,
    hostLink: null,
    hostEmailMatch: null,
    coHosts: [],
    address: { city: null, state: null, country: null },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

export function readEventContacts(stored: unknown): EventContacts {
  if (!isPlainObject(stored)) return emptyEventContacts();
  const address = isPlainObject(stored.address) ? stored.address : {};
  const links = readStoredHostLinks(stored);
  return {
    hostEmail: text(stored.hostEmail),
    hostLink: links.host,
    hostEmailMatch: links.hostEmailMatch,
    coHosts: Array.isArray(stored.coHosts)
      ? stored.coHosts
          .filter(isPlainObject)
          .map((item) => ({
            name: text(item.name) ?? '',
            email: text(item.email),
            link: readHostLink(item.link),
            emailMatch: readHostLink(item.emailMatch),
          }))
          .filter((item) => item.name)
      : [],
    address: { city: text(address.city), state: text(address.state), country: text(address.country) },
  };
}

/** A body value: `undefined` keeps what is stored, `null` clears it. */
function pick<T>(incoming: T | null | undefined, stored: T): T | null {
  return incoming === undefined ? stored : incoming;
}

/** The typed columns and JSON a body writes, merged over what the event already has (an edit sends a subset). */
export type EventStoredFields = {
  description: string | null;
  format: PLEventFormat | null;
  accessOption: PLEventAccess | null;
  tags: string[];
  hostName: string | null;
  venueAddress: string | null;
  latitude: number | null;
  longitude: number | null;
  registrationUrl: string | null;
  meetingUrl: string | null;
  websiteURL: string | null;
  logoUid: string | null;
  bannerUid: string | null;
  additionalInfo: unknown;
  privateDetails: unknown;
};

type EventBodyPatch = Partial<PLEventBodyFields>;

/**
 * LAB-3655: the link a host or co-host row is saved with.
 * - `sent` missing: the link the event already has for this name (`stored`), so an edit by a client that does not
 *   know links keeps it, and a changed name drops it.
 * - `sent` null: none.
 * - `sent` a link: kept only when its member or team is visible (`linkNames`, the directory names of the visible sent
 *   links) and either its directory name is the row's name (trimmed, ignoring case) or the event already has this
 *   name with this link (a member renamed since keeps their link on edit). Otherwise none: a client cannot put
 *   someone's face on any name.
 * A row with no name has no link.
 */
export function keptHostLink(
  name: string | null | undefined,
  sent: HostLink | null | undefined,
  stored: HostLink | null,
  linkNames: ReadonlyMap<string, string>
): HostLink | null {
  if (!hostKey(name)) return null;
  if (sent === undefined) return stored;
  if (sent === null) return null;
  const directoryName = linkNames.get(hostLinkKey(sent));
  if (directoryName === undefined) return null;
  const sameAsStored = !!stored && stored.kind === sent.kind && stored.uid === sent.uid;
  return hostKey(directoryName) === hostKey(name) || sameAsStored ? { kind: sent.kind, uid: sent.uid } : null;
}

/**
 * LAB-3655: the stored link `keptHostLink` compares a sent co-host row with. Rows have no id and may be removed or
 * moved, so a place says nothing about which row was sent:
 * - `sent` missing: the link of the one stored row with this name; null when no row or several rows have it.
 * - `sent` a link: that link, when a stored row has this name with it.
 */
function storedCoHostLinkOnWrite(
  stored: EventContacts['coHosts'],
  name: string,
  sent: HostLink | null | undefined
): HostLink | null {
  const rows = stored.filter((row) => hostKey(row.name) === hostKey(name));
  if (sent === undefined) return rows.length === 1 ? rows[0].link : null;
  if (sent === null) return null;
  return rows.find((row) => row.link && hostLinkKey(row.link) === hostLinkKey(sent))?.link ?? null;
}

/** The links a body sends (host and co-hosts), for `HostMatcher.visibleLinkNames`. */
export function sentHostLinks(body: EventBodyPatch): HostLink[] {
  return [body.hostLink, ...(body.coHosts ?? []).map((coHost) => coHost.link)].filter(
    (link): link is HostLink => !!link
  );
}

/**
 * A host or co-host row of a write, and where its email match comes from (LAB-3755): `kept` when the write does not
 * change the row's name or email, or changes the name and sends no email; undefined when the email is to be looked up.
 */
type EmailMatchRow = { name: string | null; email: string | null; kept: HostLink | null | undefined };

/**
 * LAB-3755: an email is looked up only when its row is new or has another name (trimmed, ignoring case) or another
 * email than the event has. So an edit of something else keeps the match, also by someone who could not make it, and an
 * event saved before this rule stays as it is. A new host name sent with no email has no match: the stored email was
 * typed for the old name. Co-host rows have no id, so a row is the stored one with the same name and email.
 */
function emailMatchRows(
  body: EventBodyPatch,
  stored: Pick<EventStoredFields, 'hostName' | 'privateDetails'> | null
): { host: EmailMatchRow; coHosts: EmailMatchRow[] } {
  const contacts = readEventContacts(stored?.privateDetails);
  const same = (a: { name: string | null; email: string | null }, b: { name: string | null; email: string | null }) =>
    hostKey(a.name) === hostKey(b.name) && emailKey(a.email) === emailKey(b.email);

  const name = text(pick(body.hostName, stored?.hostName ?? null));
  const email = pick(body.hostEmail, contacts.hostEmail);
  const hostKept = () => {
    if (same({ name, email }, { name: stored?.hostName ?? null, email: contacts.hostEmail })) {
      return linkForName(contacts.hostEmailMatch, name);
    }
    return body.hostEmail === undefined ? null : undefined;
  };
  const coHosts = (body.coHosts ?? []).map((coHost) => {
    const row = { name: coHost.name, email: coHost.email ?? null };
    return { ...row, kept: contacts.coHosts.find((old) => same(row, old))?.emailMatch };
  });
  return { host: { name, email, kept: hostKept() }, coHosts };
}

/** LAB-3755: the rows of a write whose email is to be looked up, for `HostMatcher.matchEmails`. */
export function hostEmailRowsToMatch(
  body: EventBodyPatch,
  stored: Pick<EventStoredFields, 'hostName' | 'privateDetails'> | null
): HostEmailRow[] {
  const { host, coHosts } = emailMatchRows(body, stored);
  return [host, ...coHosts].flatMap(({ name, email, kept }) =>
    kept === undefined && name && email ? [{ name, email }] : []
  );
}

/**
 * The `data` of an event write, without the dates, the gathering and the status (the service owns those).
 * `additionalInfo.details` holds the public part that is not a column; `privateDetails` the private part.
 * `emailMatches` is the `HostMatcher.matchEmails` result of `hostEmailRowsToMatch` for the same body and event.
 */
export function eventWriteData(
  body: EventBodyPatch,
  stored: EventStoredFields | null,
  linkNames: ReadonlyMap<string, string> = new Map(),
  emailMatches: ReadonlyMap<string, HostLink> = new Map()
): Omit<EventStoredFields, 'additionalInfo' | 'privateDetails'> & {
  type: PLEventType;
  resources: Prisma.InputJsonValue[];
  additionalInfo: Prisma.InputJsonObject;
  privateDetails: Prisma.InputJsonObject;
} {
  const details = readEventDetails(stored?.additionalInfo);
  const contacts = readEventContacts(stored?.privateDetails);
  const address = body.address;

  const format = pick(body.format, stored?.format ?? null);
  const accessOption = pick(body.accessOption, stored?.accessOption ?? null);
  // LAB-3689: one tag per spelling, ignoring case ("QA", "qa"); the first spelling is kept, as the form does.
  const tags = (pick(body.tags, stored?.tags ?? []) ?? []).filter(
    (tag, index, all) => all.findIndex((other) => other.toLowerCase() === tag.toLowerCase()) === index
  );
  const hostName = text(pick(body.hostName, stored?.hostName ?? null));
  const registrationUrl = pick(body.registrationUrl, stored?.registrationUrl ?? null);
  const websiteURL = pick(body.websiteUrl, stored?.websiteURL ?? null);

  const emailRows = emailMatchRows(body, stored);
  const emailMatchOf = ({ name, email, kept }: EmailMatchRow): HostLink | null => {
    if (kept !== undefined) return kept;
    return (name && email && emailMatches.get(hostEmailRowKey({ name, email }))) || null;
  };
  const hostEmailMatch = emailMatchOf(emailRows.host);
  const coHosts =
    body.coHosts === undefined
      ? contacts.coHosts
      : (body.coHosts ?? []).map((coHost, index) => ({
          name: coHost.name,
          email: coHost.email ?? null,
          link: keptHostLink(
            coHost.name,
            coHost.link,
            storedCoHostLinkOnWrite(contacts.coHosts, coHost.name, coHost.link),
            linkNames
          ),
          emailMatch: emailMatchOf(emailRows.coHosts[index]),
        }));
  const hostLink = keptHostLink(hostName, body.hostLink, linkForName(contacts.hostLink, hostName), linkNames);
  const coHostParties: Party[] =
    body.coHosts === undefined
      ? details.coHosts
      : coHosts.map((coHost) => ({
          name: coHost.name,
          logo: details.coHosts.find((party) => party.name === coHost.name)?.logo ?? null,
        }));

  const nextDetails: PLEventDetails & Record<string, unknown> = {
    ...details,
    tags: tags.map((name) => ({ name, color: details.tags.find((tag) => tag.name === name)?.color ?? null })),
    format,
    accessOption,
    host: hostName ? { name: hostName, logo: details.host?.logo ?? null } : null,
    coHosts: coHostParties,
    agenda: body.agenda === undefined ? details.agenda : body.agenda ? { ...body.agenda } : null,
    locationUrl: pick(body.locationUrl, details.locationUrl ?? null),
    contactInfos: pick(body.contactInfos, details.contactInfos ?? null),
    locationInstructions:
      address === undefined
        ? details.locationInstructions ?? null
        : address === null
        ? null
        : pick(address.locationInstructions, details.locationInstructions ?? null),
  };

  const nextContacts: EventContacts = {
    hostEmail: pick(body.hostEmail, contacts.hostEmail),
    hostLink: hostLink && hostName ? { ...hostLink, name: hostName } : null,
    hostEmailMatch: hostEmailMatch && hostName ? { ...hostEmailMatch, name: hostName } : null,
    coHosts,
    address:
      address === undefined
        ? contacts.address
        : address === null
        ? emptyEventContacts().address
        : {
            city: text(pick(address.city, contacts.address.city)),
            state: text(pick(address.state, contacts.address.state)),
            country: text(pick(address.country, contacts.address.country)),
          },
  };

  const existing = isPlainObject(stored?.additionalInfo) ? stored?.additionalInfo ?? {} : {};
  // The drawer and the older event reads show links from `resources`, as the events sync wrote them.
  const resources: Prisma.InputJsonValue[] = [];
  if (registrationUrl) resources.push({ name: 'Registration', description: 'Registration URL', link: registrationUrl });
  if (websiteURL) resources.push({ name: 'Website', description: 'Website URL', link: websiteURL });

  return {
    description:
      body.description === undefined ? stored?.description ?? null : sanitizeEventDescription(body.description),
    type: deriveEventType(format, accessOption),
    format,
    accessOption,
    tags,
    hostName,
    venueAddress:
      address === undefined
        ? stored?.venueAddress ?? null
        : address === null
        ? null
        : text(pick(address.address, stored?.venueAddress ?? null)),
    latitude:
      address === undefined
        ? stored?.latitude ?? null
        : address === null
        ? null
        : pick(address.latitude, stored?.latitude ?? null),
    longitude:
      address === undefined
        ? stored?.longitude ?? null
        : address === null
        ? null
        : pick(address.longitude, stored?.longitude ?? null),
    registrationUrl,
    meetingUrl: pick(body.meetingUrl, stored?.meetingUrl ?? null),
    websiteURL,
    logoUid: pick(body.logoUid, stored?.logoUid ?? null),
    bannerUid: pick(body.bannerUid, stored?.bannerUid ?? null),
    resources,
    additionalInfo: { ...existing, [EVENT_DETAILS_KEY]: nextDetails } as unknown as Prisma.InputJsonObject,
    privateDetails: nextContacts as unknown as Prisma.InputJsonObject,
  };
}

/** Association role → the guest flags of a named member, as the events sync set them. */
export function guestFlagsOfRole(role: string): { isHost: boolean; isSpeaker: boolean; isSponsor: boolean } {
  return {
    isHost: role === 'HOST' || role === 'CO_HOST',
    isSpeaker: role === 'SPEAKER',
    isSponsor: role === 'SPONSOR',
  };
}
