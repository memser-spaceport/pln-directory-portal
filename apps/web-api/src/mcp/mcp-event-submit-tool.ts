import { BadRequestException, Logger } from '@nestjs/common';
import { z } from 'zod';
import {
  parseEventSubmitBody,
  PLEventBodyAssociation,
  PLEventSubmitBody,
} from 'libs/contracts/src/schema/pl-event-body';
import { ADMIN_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import type { EventsService } from '../events/events.service';
import type { ImagesService } from '../images/images.service';
import { isLocalEventSubmitEnabled } from '../pl-events/pl-event-submit.constants';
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

export type HostNames = { members: Map<string, string>; teams: Map<string, string> };
type NameLookup = { member: Pick<PrismaService['member'], 'findMany'>; team: Pick<PrismaService['team'], 'findMany'> };

const LOGO_URL_REFUSED = 'logo_url must be a public https URL of a JPEG, PNG, WebP or GIF image.';
const LOGO_STORE_FAILED = 'The logo could not be stored. Try again later.';
const logger = new Logger('McpEventSubmitTool');

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

function coHostsOf(args: Record<string, unknown>): CoHostArg[] {
  return Array.isArray(args.co_hosts) ? (args.co_hosts as CoHostArg[]) : [];
}

function linkedUids(args: Record<string, unknown>) {
  const coHosts = coHostsOf(args);
  const present = (uids: Array<string | undefined>) => [...new Set(uids.filter((uid): uid is string => !!uid))];
  return {
    memberUids: present([text(args.host_member_uid), ...coHosts.map((row) => text(row.member_uid))]),
    teamUids: present([text(args.host_team_uid), ...coHosts.map((row) => text(row.team_uid))]),
  };
}

/** The names of the members and teams the args name as host or co-host, so a host given by uid needs no name. */
async function hostNames(args: Record<string, unknown>, prisma: NameLookup): Promise<HostNames> {
  const { memberUids, teamUids } = linkedUids(args);
  const [members, teams] = await Promise.all([
    memberUids.length
      ? prisma.member.findMany({ where: { uid: { in: memberUids } }, select: { uid: true, name: true } })
      : [],
    teamUids.length
      ? prisma.team.findMany({ where: { uid: { in: teamUids } }, select: { uid: true, name: true } })
      : [],
  ]);
  return {
    members: new Map((members as Array<{ uid: string; name: string }>).map((row) => [row.uid, row.name])),
    teams: new Map((teams as Array<{ uid: string; name: string }>).map((row) => [row.uid, row.name])),
  };
}

/**
 * The submit form body from the tool's args (snake case, as the tool always took them). A host or co-host given as a
 * member or a team is stored as a link to it, and its name fills the host name when the agent gave none.
 */
function formBody(args: Record<string, unknown>, names: HostNames): Record<string, unknown> {
  const associations: PLEventBodyAssociation[] = [];
  const link = (role: 'HOST' | 'CO_HOST', memberUid?: string, teamUid?: string) => {
    if (memberUid) associations.push({ role, memberUid });
    if (teamUid) associations.push({ role, teamUid });
  };
  const nameOf = (memberUid?: string, teamUid?: string) =>
    (memberUid && names.members.get(memberUid)) || (teamUid && names.teams.get(teamUid)) || undefined;

  const hostMember = text(args.host_member_uid);
  const hostTeam = text(args.host_team_uid);
  link('HOST', hostMember, hostTeam);
  const coHosts = coHostsOf(args).map((row) => {
    link('CO_HOST', text(row.member_uid), text(row.team_uid));
    const email = text(row.email);
    return {
      name: text(row.name) ?? nameOf(text(row.member_uid), text(row.team_uid)) ?? '',
      ...(email ? { email } : {}),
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
  const sessions = Array.isArray(args.agenda_sessions) ? args.agenda_sessions : undefined;

  return {
    name: args.event_name,
    description: args.description,
    startDate: args.start_date,
    endDate: args.end_date,
    allDay: args.all_day,
    timezone: args.timezone,
    format: args.format,
    accessOption: args.access_option,
    tags: args.tags,
    hostName: text(args.host_name) ?? nameOf(hostMember, hostTeam),
    hostEmail: args.host_email,
    ...(coHosts.length ? { coHosts } : {}),
    websiteUrl: args.website,
    registrationUrl: args.registration_url,
    meetingUrl: args.meeting_url,
    locationUrl: args.location_url,
    contactInfos: args.contact_infos,
    ...(hasPlace ? { address: place } : {}),
    ...(sessions || args.agenda_text ? { agenda: { sessions: sessions ?? [], agendaSummary: args.agenda_text } } : {}),
    ...(associations.length ? { associations } : {}),
  };
}

export type EventSubmission =
  | { success: true; body: Omit<PLEventSubmitBody, 'draft'>; names: HostNames }
  | { success: false; message: string; fields: string[] };

/**
 * LAB-3620: the checks of an agent submission, with no write: the submit form's body rules (the same field errors),
 * the members and teams it names, and the logo link. The LabOS Agent card runs it before the member confirms.
 * `fields` are the form's field names (`name`, `hostName`, ...) of the problems.
 */
export async function checkEventSubmission(
  args: Record<string, unknown>,
  prisma: NameLookup
): Promise<EventSubmission> {
  const names = await hostNames(args, prisma);
  const { memberUids, teamUids } = linkedUids(args);
  const unknown = [
    ...memberUids.filter((uid) => !names.members.has(uid)).map((uid) => `Unknown member: ${uid}`),
    ...teamUids.filter((uid) => !names.teams.has(uid)).map((uid) => `Unknown team: ${uid}`),
  ];
  if (unknown.length) return { success: false, message: unknown.join('; '), fields: ['hostName'] };
  if (args.logo_url !== undefined && !(typeof args.logo_url === 'string' && isAllowedOgPageUrl(args.logo_url))) {
    return { success: false, message: LOGO_URL_REFUSED, fields: ['logoUid'] };
  }
  const parsed = parseEventSubmitBody(formBody(args, names));
  if (parsed.success === false) {
    const fields = [...new Set(parsed.message.split('; ').map((issue) => issue.split(':')[0].split('.')[0]))];
    return { success: false, message: parsed.message, fields };
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { draft, ...body } = parsed.data;
  return { success: true, body, names };
}

/** The logo the agent linked, stored as an image the way the form stores an uploaded logo. */
async function storeLogo(url: string, images: Pick<ImagesService, 'upload'>): Promise<string> {
  const bytes = await fetchForumImage(url);
  const mimeType = sniffImageType(bytes);
  if (!mimeType) throw new BadRequestException(LOGO_URL_REFUSED);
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
  if (!uid) throw new BadRequestException(LOGO_STORE_FAILED);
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
  prisma: NameLookup;
  images: Pick<ImagesService, 'upload'>;
}): McpToolDef {
  return {
    name: 'submit_event',
    description:
      'Submit a new event, the same as the event submit form. A member with forum access is published at once; ' +
      'every other submission waits for admin approval and shows in My Submissions. The answer says which. ' +
      'Required: event_name, start_date and end_date (ISO with an offset, or YYYY-MM-DD with all_day), timezone ' +
      '(IANA), format, at least one tag, and a host: host_name, or host_member_uid / host_team_uid for a LabOS ' +
      'member or team (its name is the host name). Optional: co_hosts (name and email, or member_uid / team_uid), ' +
      'logo_url (a public https image), agenda_sessions and agenda_text, an address, links and contact_infos. Send ' +
      'only what the member gave.',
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
      format: z.enum(['IN_PERSON', 'VIRTUAL', 'HYBRID']).optional(),
      access_option: z.enum(['OPEN', 'INVITE', 'PAID']).optional(),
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
        .describe('Addresses by platform, for example { "twitter": ["https://x.com/pl"] }'),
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
