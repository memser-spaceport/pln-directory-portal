import { BadRequestException, HttpException, Logger } from '@nestjs/common';
import moment from 'moment-timezone';
import { z } from 'zod';
import {
  isDateOnly,
  isDateTime,
  isIanaTimezone,
  parseEventSubmitBody,
  PLEventSubmitBody,
} from 'libs/contracts/src/schema/pl-event-body';
import { ADMIN_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import type { EventsService } from '../events/events.service';
import type { ImagesService } from '../images/images.service';
import { isLocalEventSubmitEnabled } from '../pl-events/pl-event-submit.constants';
import { HostLink, hostKey, hostLinkKey, HostMatcher } from '../pl-events/pl-event-host-match';
import { readEventContacts, resolveEventDate } from '../pl-events/pl-event-write';
import type { PLEventWriteService } from '../pl-events/pl-event-write.service';
import type { PrismaService } from '../shared/prisma.service';
import { isAllowedOgPageUrl } from '../utils/og-image';
import { fetchForumImage, sniffImageType } from './mcp-forum-image-tools';
import { assertOwnEmail } from './mcp-profile-coverage-tools';
import { McpToolDef } from './mcp-tools';
import { refuseUnknown, requiredUid } from './mcp-write-tools';

export const SUBMIT_EVENT_FIELDS = [
  'event_name',
  'description',
  'start_date',
  'end_date',
  'all_day',
  'timezone',
  'format',
  'access_option',
  'tags',
  'host_name',
  'host_email',
  'host_member_uid',
  'host_team_uid',
  'co_hosts',
  'website',
  'registration_url',
  'meeting_url',
  'address',
  'city',
  'state',
  'country',
  'location_url',
  'location_instructions',
  'contact_infos',
  'logo_url',
  'agenda_text',
  'agenda_sessions',
] as const;

const CoHostSchema = z.object({
  name: z.string().optional(),
  email: z.string().optional(),
  member_uid: z.string().optional(),
  team_uid: z.string().optional(),
});
type CoHostArg = z.infer<typeof CoHostSchema>;

const AgendaSessionSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  start_date: z.string(),
  end_date: z.string(),
});

/** The directory names of the visible members and teams the args link, by `hostLinkKey` (`member:<uid>`). */
export type HostNames = Map<string, string>;
type NameLookup = Parameters<typeof HostMatcher.visibleLinkNames>[0];
type DuplicateLookup = { pLEvent: Pick<PrismaService['pLEvent'], 'findMany'> };

const LOGO_URL_REFUSED = 'logo_url must be a public https URL of a JPEG, PNG, WebP or GIF image.';
const LOGO_STORE_FAILED = 'The logo could not be stored. Try again later.';
const logger = new Logger('McpEventSubmitTool');

/** LAB-3689: an agent sends a few tags, as the form's chips are; the form's own limit is wider. */
export const AGENT_TAGS_MAX = 10;
/** LAB-3686: how far ahead an agent may place an event, and how long it may last. */
const AGENT_START_MAX_YEARS = 5;
const AGENT_DURATION_MAX_DAYS = 366;

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

function coHostsOf(args: Record<string, unknown>): CoHostArg[] {
  return Array.isArray(args.co_hosts) ? (args.co_hosts as CoHostArg[]) : [];
}

/** The member or team a host or co-host row names; both is refused before this is read. */
function linkOf(memberUid: unknown, teamUid: unknown): HostLink | undefined {
  const member = text(memberUid);
  if (member) return { kind: 'member', uid: member };
  const team = text(teamUid);
  return team ? { kind: 'team', uid: team } : undefined;
}

function sentLinks(args: Record<string, unknown>): HostLink[] {
  return [
    linkOf(args.host_member_uid, args.host_team_uid),
    ...coHostsOf(args).map((row) => linkOf(row.member_uid, row.team_uid)),
  ].filter((link): link is HostLink => !!link);
}

/**
 * The submit form body from the tool's args (snake case, as the tool always took them). LAB-3685, LAB-3690: a host or
 * co-host given as a member or a team is sent the way the form sends a picked suggestion (`hostLink`,
 * `coHosts[].link`, LAB-3655), with its directory name as the name, so the write keeps the same link the form keeps.
 */
function formBody(args: Record<string, unknown>, names: HostNames): Record<string, unknown> {
  const nameOf = (link?: HostLink) => (link ? names.get(hostLinkKey(link)) : undefined);

  const hostLink = linkOf(args.host_member_uid, args.host_team_uid);
  const coHosts = coHostsOf(args).map((row) => {
    const link = linkOf(row.member_uid, row.team_uid);
    const email = text(row.email);
    return {
      name: nameOf(link) ?? text(row.name) ?? '',
      ...(email ? { email } : {}),
      ...(link ? { link } : {}),
    };
  });

  const place = {
    address: args.address,
    city: args.city,
    state: args.state,
    country: args.country,
    locationInstructions: args.location_instructions,
  };
  const hasPlace = Object.values(place).some((value) => value !== undefined);
  const timezone = text(args.timezone);
  const sessions = Array.isArray(args.agenda_sessions)
    ? args.agenda_sessions.map((session) =>
        session && typeof session === 'object'
          ? {
              ...session,
              start_date: withZoneOffset((session as Record<string, unknown>).start_date, timezone),
              end_date: withZoneOffset((session as Record<string, unknown>).end_date, timezone),
            }
          : session
      )
    : undefined;

  return {
    name: args.event_name,
    description: args.description,
    startDate: withZoneOffset(args.start_date, timezone),
    endDate: withZoneOffset(args.end_date, timezone),
    allDay: args.all_day,
    timezone: args.timezone,
    format: args.format,
    accessOption: args.access_option,
    tags: args.tags,
    hostName: nameOf(hostLink) ?? text(args.host_name),
    ...(hostLink ? { hostLink } : {}),
    hostEmail: args.host_email,
    ...(coHosts.length ? { coHosts } : {}),
    websiteUrl: args.website,
    registrationUrl: args.registration_url,
    meetingUrl: args.meeting_url,
    locationUrl: args.location_url,
    contactInfos: args.contact_infos,
    ...(hasPlace ? { address: place } : {}),
    ...(sessions || args.agenda_text ? { agenda: { sessions: sessions ?? [], agendaSummary: args.agenda_text } } : {}),
  };
}

const WALL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/;

/** LAB-3686: a wall time with no offset (`2027-03-05T10:00`) is a time in the event's zone; it gets that offset. */
function withZoneOffset(value: unknown, timezone: string | undefined): unknown {
  if (typeof value !== 'string' || !timezone || !isIanaTimezone(timezone) || !WALL_TIME.test(value.trim()))
    return value;
  return moment.tz(value.trim(), timezone).format();
}

/** The offset of a date-time in minutes (`Z` is 0), or null for a day with no time. */
function offsetMinutes(value: string): number | null {
  if (/Z$/i.test(value)) return 0;
  const match = /([+-])(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]));
}

const formatOffset = (minutes: number) => {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
};

/**
 * LAB-3686: what an agent gets wrong and the form never sends. The form builds its dates from a day, a time and a
 * time zone; an agent writes the string itself, so it may send an offset of another zone, a past date or year 9999.
 */
function agentDateIssues(body: Record<string, unknown>, now: Date): Array<{ path: string; message: string }> {
  const issues: Array<{ path: string; message: string }> = [];
  const timezone = typeof body.timezone === 'string' ? body.timezone : undefined;
  const start = typeof body.startDate === 'string' ? body.startDate : undefined;
  const end = typeof body.endDate === 'string' ? body.endDate : undefined;
  const zone = timezone && isIanaTimezone(timezone) ? timezone : undefined;

  for (const [path, value] of [
    ['startDate', start],
    ['endDate', end],
  ] as const) {
    if (!value || !zone || !isDateTime(value)) continue;
    const sent = offsetMinutes(value);
    const expected = moment.tz(value, zone).utcOffset();
    if (sent !== null && sent !== expected) {
      issues.push({
        path,
        message:
          `the offset ${formatOffset(sent)} is not the offset of ${zone} on that day (${formatOffset(expected)}). ` +
          'Send the local time with no offset, for example 2027-03-05T10:00:00',
      });
    }
  }
  if (issues.length || !start || !end || !zone) return issues;
  if (!(isDateTime(start) || isDateOnly(start)) || !(isDateTime(end) || isDateOnly(end))) return issues;

  const startAt = resolveEventDate(start, 'start', zone);
  const endAt = resolveEventDate(end, 'end', zone);
  if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime())) return issues;
  if (endAt.getTime() < now.getTime()) {
    issues.push({ path: 'endDate', message: 'the event is over; submit events that have not ended yet' });
  } else if (moment(startAt).isAfter(moment(now).add(AGENT_START_MAX_YEARS, 'years'))) {
    issues.push({ path: 'startDate', message: `the event starts more than ${AGENT_START_MAX_YEARS} years from now` });
  }
  if (moment(endAt).diff(moment(startAt), 'days', true) > AGENT_DURATION_MAX_DAYS) {
    issues.push({ path: 'endDate', message: `an event lasts at most ${AGENT_DURATION_MAX_DAYS} days` });
  }
  return issues;
}

/** The tool's own parameter for each form field, so an error names what the agent sent (LAB-3692). */
const PARAM_OF_FIELD: Record<string, string> = {
  name: 'event_name',
  startDate: 'start_date',
  endDate: 'end_date',
  allDay: 'all_day',
  accessOption: 'access_option',
  hostName: 'host_name',
  hostEmail: 'host_email',
  coHosts: 'co_hosts',
  websiteUrl: 'website',
  registrationUrl: 'registration_url',
  meetingUrl: 'meeting_url',
  locationUrl: 'location_url',
  contactInfos: 'contact_infos',
  logoUid: 'logo_url',
  'agenda.sessions': 'agenda_sessions',
  'agenda.agendaSummary': 'agenda_text',
  'address.address': 'address',
  'address.city': 'city',
  'address.state': 'state',
  'address.country': 'country',
  'address.locationInstructions': 'location_instructions',
};

/** `coHosts.0.email` → `co_hosts[0].email`, `agenda.sessions.1.end_date` → `agenda_sessions[1].end_date`. */
export function toolParamPath(path: string): string {
  const prefix = Object.keys(PARAM_OF_FIELD)
    .filter((field) => path === field || path.startsWith(`${field}.`))
    .sort((a, b) => b.length - a.length)[0];
  const param = prefix ? PARAM_OF_FIELD[prefix] + path.slice(prefix.length) : path;
  return param.replace(/\.(\d+)(?=\.|$)/g, '[$1]');
}

/** The form's words for a field inside a message ("endDate is before startDate"), as the tool's parameters. */
function toolWords(message: string): string {
  return message
    .replace(/\b(name|startDate|endDate|hostName|timezone|format)\b(?= is required| is before)/g, (word) =>
      toolParamPath(word)
    )
    .replace(/\bstartDate\b/g, 'start_date')
    .replace(/\bendDate\b/g, 'end_date')
    .replace(/\ballDay\b/g, 'all_day')
    .replace(/^Required$/, 'is required');
}

/** One `param: message` line per problem, joined by "; ", for the tool's answer. */
function toolMessage(issues: Array<{ path: string; message: string }>): string {
  return issues.map((issue) => `${toolParamPath(issue.path)}: ${toolWords(issue.message)}`).join('; ');
}

/** `name: Required; tags: …` (the form's one-line message) back to its issues. */
function issuesOf(message: string): Array<{ path: string; message: string }> {
  return message.split('; ').map((part) => {
    const at = part.indexOf(': ');
    return at < 0 ? { path: '', message: part } : { path: part.slice(0, at), message: part.slice(at + 2) };
  });
}

export type EventSubmission =
  | { success: true; body: Omit<PLEventSubmitBody, 'draft'>; names: HostNames }
  | { success: false; message: string; fields: string[] };

function refused(issues: Array<{ path: string; message: string }>): EventSubmission {
  const fields = [...new Set(issues.map((issue) => issue.path.split('.')[0]).filter(Boolean))];
  return { success: false, message: toolMessage(issues), fields };
}

/**
 * LAB-3620: the checks of an agent submission, with no write: the submit form's body rules (the same field errors),
 * the members and teams it names, and the logo link. The LabOS Agent card runs it before the member confirms.
 * `message` names the tool's parameters (`event_name`, `host_name`, ...); `fields` are the form's field names
 * (`name`, `hostName`, ...) of the problems.
 */
export async function checkEventSubmission(
  args: Record<string, unknown>,
  prisma: NameLookup,
  now: Date = new Date()
): Promise<EventSubmission> {
  const issues: Array<{ path: string; message: string }> = [];
  if (text(args.host_member_uid) && text(args.host_team_uid)) {
    issues.push({ path: 'host_member_uid', message: 'send host_member_uid or host_team_uid, not both' });
  }
  coHostsOf(args).forEach((row, index) => {
    if (text(row.member_uid) && text(row.team_uid)) {
      issues.push({ path: `coHosts.${index}`, message: 'send member_uid or team_uid, not both' });
    }
  });
  if (issues.length) return refused(issues);

  // Only members and teams the directory shows can be linked, as in the form's suggestions.
  const names = await HostMatcher.visibleLinkNames(prisma, sentLinks(args));
  const unknownIssue = (path: string, link: HostLink | undefined) =>
    link && !names.has(hostLinkKey(link)) ? [{ path, message: `Unknown ${link.kind}: ${link.uid}` }] : [];
  const hostLinkSent = linkOf(args.host_member_uid, args.host_team_uid);
  const unknown = [
    ...unknownIssue(hostLinkSent?.kind === 'team' ? 'host_team_uid' : 'host_member_uid', hostLinkSent),
    ...coHostsOf(args).flatMap((row, index) =>
      unknownIssue(
        `coHosts.${index}.${row.member_uid ? 'member_uid' : 'team_uid'}`,
        linkOf(row.member_uid, row.team_uid)
      )
    ),
  ];
  if (unknown.length) return refused(unknown);

  // LAB-3685: the host name of a linked member or team is its directory name. Another name is refused, so no member
  // or team is shown behind a label it does not have.
  const hostLink = linkOf(args.host_member_uid, args.host_team_uid);
  const sentHostName = text(args.host_name);
  if (hostLink && sentHostName && hostKey(sentHostName) !== hostKey(names.get(hostLinkKey(hostLink)))) {
    issues.push({
      path: 'hostName',
      message: `the ${hostLink.kind}'s name is "${names.get(
        hostLinkKey(hostLink)
      )}"; leave host_name out or send that name`,
    });
  }
  coHostsOf(args).forEach((row, index) => {
    const link = linkOf(row.member_uid, row.team_uid);
    const sentName = text(row.name);
    if (link && sentName && hostKey(sentName) !== hostKey(names.get(hostLinkKey(link)))) {
      issues.push({
        path: `coHosts.${index}.name`,
        message: `the ${link.kind}'s name is "${names.get(hostLinkKey(link))}"; leave name out or send that name`,
      });
    }
  });
  if (Array.isArray(args.tags) && args.tags.length > AGENT_TAGS_MAX) {
    issues.push({ path: 'tags', message: `send at most ${AGENT_TAGS_MAX} tags` });
  }
  if (args.logo_url !== undefined && !(typeof args.logo_url === 'string' && isAllowedOgPageUrl(args.logo_url))) {
    issues.push({ path: 'logoUid', message: LOGO_URL_REFUSED });
  }
  if (issues.length) return refused(issues);

  const raw = formBody(args, names);
  const parsed = parseEventSubmitBody(raw);
  if (parsed.success === false) return refused(issuesOf(parsed.message));
  const dateIssues = agentDateIssues(raw, now);
  if (dateIssues.length) return refused(dateIssues);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { draft, ...body } = parsed.data;
  return { success: true, body, names };
}

/**
 * LAB-3687: the event this member already submitted with the same name, start, end, host and city, if any. An agent
 * that retries a call (after a timeout or an error) gets that event back instead of a second one.
 */
async function sameSubmission(
  memberUid: string,
  body: Omit<PLEventSubmitBody, 'draft'>,
  prisma: DuplicateLookup
): Promise<{ uid: string; status: string } | null> {
  const timezone = body.timezone ?? 'UTC';
  // pl-event-visibility: the caller's own submissions, pending or published, found to answer a retried call.
  const rows = await prisma.pLEvent.findMany({
    where: {
      submitterUid: memberUid,
      isDeleted: false,
      status: { in: ['PENDING', 'APPROVED'] },
      startDate: resolveEventDate(body.startDate, 'start', timezone),
      endDate: resolveEventDate(body.endDate ?? body.startDate, 'end', timezone),
    },
    orderBy: { createdAt: 'asc' },
    select: { uid: true, status: true, name: true, hostName: true, privateDetails: true },
  });
  const same = rows.find(
    (row) =>
      hostKey(row.name) === hostKey(body.name) &&
      hostKey(row.hostName) === hostKey(body.hostName) &&
      hostKey(readEventContacts(row.privateDetails).address.city) === hostKey(body.address?.city)
  );
  return same ? { uid: same.uid, status: same.status } : null;
}

/** The logo the agent linked, stored as an image the way the form stores an uploaded logo. */
async function storeLogo(url: string, images: Pick<ImagesService, 'upload'>): Promise<string> {
  let bytes: Buffer;
  try {
    bytes = await fetchForumImage(url);
  } catch (error) {
    // LAB-3692: the fetch error ("The image URL answered 404.") names the parameter, as every other error does.
    if (error instanceof HttpException) throw new BadRequestException(`logo_url: ${error.message}`);
    throw error;
  }
  const mimeType = sniffImageType(bytes);
  if (!mimeType) throw new BadRequestException(`logo_url: ${LOGO_URL_REFUSED}`);
  let uid: string | undefined;
  try {
    const file = {
      fieldname: 'file',
      originalname: `event-logo.${mimeType.split('/')[1]}`,
      encoding: '7bit',
      mimetype: mimeType,
      size: bytes.length,
      buffer: bytes,
    } as Express.Multer.File;
    uid = (await images.upload(file))?.image?.uid;
  } catch (error) {
    logger.error(`Event logo store failed: ${String((error as Error)?.message ?? error)}`);
  }
  if (!uid) throw new BadRequestException(`logo_url: ${LOGO_STORE_FAILED}`);
  return uid;
}

/** LAB-3620: what the answer and the agent card say about the status the server decided. */
export function eventStatusMessage(status: string): string {
  return status === 'APPROVED'
    ? 'The event is published on LabOS.'
    : 'The event waits for admin approval. It shows in My Submissions with its status.';
}

/**
 * `submit_event`: the member submits an event through the same write path as the submit form, with themselves as
 * the submitter. While `EVENTS_LOCAL_SUBMIT_ENABLED` is off the events service still owns submissions, and the tool
 * sends the event there.
 */
export function submitEventTool(deps: {
  events: Pick<EventsService, 'submitPLEvent'>;
  eventWrite: Pick<PLEventWriteService, 'memberActor' | 'createEvent'>;
  prisma: NameLookup & DuplicateLookup;
  images: Pick<ImagesService, 'upload'>;
}): McpToolDef {
  return {
    name: 'submit_event',
    description:
      'Submit a new event, the same as the event submit form. A member with forum access is published at once; ' +
      'every other submission waits for admin approval and shows in My Submissions. The answer says which. ' +
      'Required: event_name, start_date and end_date (the local time in timezone with no offset, for example ' +
      '2027-03-05T10:00:00, or YYYY-MM-DD with all_day), timezone (IANA), format, one to ten tags, and a host: ' +
      'host_name, or host_member_uid / host_team_uid for a LabOS member or team (its directory name is the host ' +
      'name). Optional: co_hosts (name and email, or member_uid / team_uid), logo_url (a public https image), ' +
      'agenda_sessions (inside the event) and agenda_text, an address, links and contact_infos. Plain text only, ' +
      'except description. Send only what the member gave. Sending the same event again returns the first one.',
    visibility: 'always',
    keepUnknownArgs: true,
    // LAB-3620: the required fields are optional here, so a missing one gets the form's field error, not the MCP
    // SDK's own validation message. The description says which are required.
    inputSchema: {
      event_name: z.string().optional(),
      description: z.string().optional(),
      start_date: z.string().optional(),
      end_date: z.string().optional(),
      all_day: z.boolean().optional(),
      timezone: z.string().optional(),
      // LAB-3692: strings here, so a wrong value gets the form's error in the same style as every other field.
      format: z.string().optional().describe('IN_PERSON, VIRTUAL or HYBRID'),
      access_option: z.string().optional().describe('OPEN, INVITE or PAID'),
      tags: z.array(z.string()).optional(),
      host_name: z.string().optional(),
      host_email: z.string().optional(),
      host_member_uid: z.string().optional().describe('A LabOS member who hosts the event'),
      host_team_uid: z.string().optional().describe('A LabOS team that hosts the event'),
      co_hosts: z.array(CoHostSchema).optional(),
      website: z.string().optional(),
      registration_url: z.string().optional(),
      meeting_url: z.string().optional(),
      address: z.string().optional().describe('The venue line, for example "Avenida da Liberdade 10"'),
      city: z.string().optional(),
      state: z.string().optional(),
      country: z.string().optional(),
      location_url: z.string().optional().describe('A link that opens the venue on a map'),
      location_instructions: z.string().optional(),
      contact_infos: z
        .record(z.array(z.string()))
        .optional()
        .describe(
          'Addresses by platform (twitter, discord, bluesky, mastodon, telegram, email), for example ' +
            '{ "twitter": ["https://x.com/pl"] }'
        ),
      logo_url: z.string().optional().describe('A public https URL of the logo image'),
      agenda_text: z.string().optional().describe('The agenda as the member wrote it'),
      agenda_sessions: z.array(AgendaSessionSchema).optional(),
    },
    execute: async (ctx, args = {}) => {
      refuseUnknown(args, [...SUBMIT_EVENT_FIELDS]);

      // Until the cutover the events service owns submissions.
      if (!isLocalEventSubmitEnabled()) {
        const event_name = requiredUid(args, 'event_name');
        const event = {
          event_name,
          description: args.description,
          start_date: args.start_date,
          end_date: args.end_date,
          website: args.website,
          timezone: args.timezone,
          address_info: { city: args.city, country: args.country },
        };
        const result = await deps.events.submitPLEvent(event, assertOwnEmail(ctx));
        return { submitted: true, event: result ?? { event_name } };
      }

      const checked = await checkEventSubmission(args, deps.prisma);
      if (checked.success === false) throw new BadRequestException(checked.message);
      const body = { ...checked.body };
      const earlier = await sameSubmission(ctx.memberUid, body, deps.prisma);
      if (earlier) {
        return {
          submitted: false,
          already_submitted: true,
          published: earlier.status === 'APPROVED',
          message: `You already submitted this event; nothing new was stored. ${eventStatusMessage(earlier.status)}`,
          event: { uid: earlier.uid, status: earlier.status, event_name: body.name },
        };
      }
      if (typeof args.logo_url === 'string') body.logoUid = await storeLogo(args.logo_url, deps.images);

      const actor = await deps.eventWrite.memberActor({
        uid: ctx.memberUid,
        isDirectoryAdmin: ctx.permissions.has(ADMIN_PERMISSIONS.DIRECTORY_FULL),
      });
      const result = await deps.eventWrite.createEvent(body, actor);
      return {
        submitted: true,
        published: result.status === 'APPROVED',
        message: eventStatusMessage(result.status),
        event: { ...result, event_name: body.name },
      };
    },
  };
}
