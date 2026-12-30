import { CACHE_MANAGER, HttpException, Inject, Injectable } from '@nestjs/common';
import { CoreTool, tool } from 'ai';
import { Cache } from 'cache-manager';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import {
  LabosAgentChangeValue,
  LabosAgentProposal,
  LabosAgentProposeTool,
} from 'libs/contracts/src/schema/labos-agent';
import { CreateJobSubmissionSchema } from 'libs/contracts/src/schema/job-opening-submission';
import { ADMIN_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import type { JobOpeningSubmissionsService } from '../job-openings/job-opening-submissions.service';
import { McpActorContext, McpToolDef } from '../mcp/mcp-tools';
import { checkEventSubmission } from '../mcp/mcp-event-submit-tool';
import { PrismaService } from '../shared/prisma.service';
import { opensTeamRight, TEAM_ROLE_ROW_SELECT, teamStanding } from '../team-roles/team-rights';
import { keyPrefix } from './labos-agent-key-prefix';

/** A proposal is open for 15 minutes (contract section 4). */
export const PROPOSAL_TTL_SECONDS = 15 * 60;
/** The record stays longer than the proposal, so C2 can tell 409 (closed) and 410 (expired) from 404. */
const RECORD_TTL_SECONDS = 24 * 60 * 60;

export type StoredProposal = {
  proposal: LabosAgentProposal;
  memberUid: string;
  tool: LabosAgentProposeTool;
  args: Record<string, unknown>;
  status: 'open' | 'cancelled' | 'done' | 'failed';
  /** LAB-3457: the saved thread of the turn (C1 `persist: true`), so C2 can write the card state there. */
  threadId?: string;
};

export { keyPrefix };
export const proposalRecordKey = (id: string) => `${keyPrefix()}:proposal:${id}`;
const openKey = (id: string) => `${keyPrefix()}:proposal-open:${id}`;

/**
 * LAB-3367 B3: the kept intro targets of one member and thread, for 10 minutes. `page` is the JSON of the C1 `context` of
 * the ask (uids only): on another page they are not used. `noPage`: that page was no intro target. `both`: the page can
 * be the recipient too. `unclear`: the member did not choose a target (an ask with a chip that can be the recipient).
 */
export type PendingIntroTarget = {
  targets: Array<{ type: 'member' | 'team'; uid: string }>;
  page: string;
  noPage?: true;
  both?: true;
  unclear?: true;
};
export const introTargetKey = (memberUid: string, threadId: string) =>
  `${keyPrefix()}:intro-target:${JSON.stringify([memberUid, threadId])}`;

/**
 * LAB-3367 B4: the experience claims in the member's own messages of one thread, for the claim check of a later draft.
 * Only the claim sentences (`ownClaims`), never the draft text. The TTL is the one of the proposal records.
 */
export const ownClaimsKey = (memberUid: string, threadId: string) =>
  `${keyPrefix()}:own-claims:${JSON.stringify([memberUid, threadId])}`;
const MAX_OWN_CLAIMS = 20;

/** Proposals in the shared cache (Redis). No database table (contract assumption 5). */
@Injectable()
export class LabosAgentProposalStore {
  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  async save(stored: StoredProposal): Promise<void> {
    const id = stored.proposal.proposalId;
    await this.cache.set(proposalRecordKey(id), stored, { ttl: RECORD_TTL_SECONDS });
    await this.cache.set(openKey(id), 1, { ttl: RECORD_TTL_SECONDS });
  }

  async load(id: string): Promise<StoredProposal | undefined> {
    return (await this.cache.get<StoredProposal>(proposalRecordKey(id))) ?? undefined;
  }

  /** Redis DEL answers 1 to exactly one caller, so only one confirm or cancel closes a proposal (as member proofs). */
  async claim(id: string): Promise<boolean> {
    return (await (this.cache.del as (key: string) => Promise<unknown>)(openKey(id))) === 1;
  }

  async saveIntroTarget(key: string, target: PendingIntroTarget): Promise<void> {
    await this.cache.set(key, target, { ttl: 10 * 60 });
  }

  async loadIntroTarget(key: string): Promise<PendingIntroTarget | undefined> {
    const value = await this.cache.get<PendingIntroTarget>(key);
    const valid =
      typeof value?.page === 'string' &&
      Array.isArray(value.targets) &&
      value.targets.length > 0 &&
      value.targets.every((item) => (item?.type === 'member' || item?.type === 'team') && !!item.uid);
    return valid ? value : undefined;
  }

  async clearIntroTarget(key: string): Promise<void> {
    await this.cache.del(key);
  }

  /** Adds the sentences and keeps the newest ones. Not atomic: two quick messages can lose one sentence. */
  async addOwnClaims(key: string, sentences: string[]): Promise<void> {
    const known = await this.loadOwnClaims(key);
    const claims = [...new Set([...known, ...sentences])].slice(-MAX_OWN_CLAIMS);
    await this.cache.set(key, claims, { ttl: RECORD_TTL_SECONDS });
  }

  async loadOwnClaims(key: string): Promise<string[]> {
    const value = await this.cache.get<string[]>(key);
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
  }

  async close(stored: StoredProposal, status: StoredProposal['status']): Promise<void> {
    await this.cache.set(
      proposalRecordKey(stored.proposal.proposalId),
      { ...stored, status },
      { ttl: RECORD_TTL_SECONDS }
    );
  }
}

/** True when the member may edit the team, or is a directory admin (the same rule as `update_team`). */
export async function canChangeTeam(prisma: PrismaService, ctx: McpActorContext, teamUid: string): Promise<boolean> {
  if (ctx.permissions.has(ADMIN_PERMISSIONS.DIRECTORY_FULL)) return true;
  const role = await prisma.teamMemberRole.findFirst({
    where: { memberUid: ctx.memberUid, teamUid },
    select: TEAM_ROLE_ROW_SELECT,
  });
  return opensTeamRight(teamStanding(role), 'editTeam');
}

const LABELS: Record<string, string> = {
  githubHandler: 'GitHub',
  linkedinHandler: 'LinkedIn',
  twitterHandler: 'X (Twitter)',
  telegramHandler: 'Telegram',
  discordHandler: 'Discord',
  blueskyHandler: 'Bluesky',
  teamOrProjectURL: 'Team or project URL',
  plnFriend: 'PL friend',
  plnStartDate: 'PL start date',
};

export function fieldLabel(field: string): string {
  if (LABELS[field]) return LABELS[field];
  const words = field.replace(/([A-Z])/g, ' $1').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A value as the action card shows it: text, number, true or false, a list of text, or null. */
function cardValue(value: unknown): LabosAgentChangeValue {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (Array.isArray(value)) return value.map((item) => String((item as { title?: unknown })?.title ?? item));
  if (typeof value === 'string') return value.trim() === '' ? null : value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  return String((value as { title?: unknown }).title ?? JSON.stringify(value));
}

function changes(args: Record<string, unknown>, current: Record<string, unknown>, skip: string[] = []) {
  return Object.keys(args)
    .filter((field) => !skip.includes(field))
    .map((field) => ({
      field,
      label: fieldLabel(field),
      oldValue: cardValue(current[field]),
      newValue: cardValue(args[field]),
    }));
}

export type ProposalDeps = {
  prisma: PrismaService;
  /** The member's read tools by name (`get_my_profile`, `list_my_experiences`). */
  reads: Map<string, McpToolDef>;
  /** LAB-3615: the job submit rules, for the `submit_job` card. */
  submissions?: Pick<JobOpeningSubmissionsService, 'listTeams' | 'checkCanSubmit'>;
};

type Draft = Omit<LabosAgentProposal, 'proposalId' | 'expiresAt'> & {
  /** The args to store for confirm, when the card filled one in (the `submit_job` team). Default: the call's args. */
  storedArgs?: Record<string, unknown>;
};

/** Builds the card for one propose-only call from the member's current data. A string is a refusal for the model. */
async function draft(
  name: LabosAgentProposeTool,
  ctx: McpActorContext,
  args: Record<string, unknown>,
  deps: ProposalDeps
): Promise<Draft | string> {
  const member = { targetType: 'member' as const, targetUid: ctx.memberUid };
  if (name === 'submit_job') return draftJobSubmission(ctx, args, deps);
  if (name === 'submit_event') return draftEventSubmission(ctx, args, deps);
  if (name === 'update_my_profile') {
    const current = (await deps.reads.get('get_my_profile')?.execute(ctx, {})) ?? {};
    const list = changes(args, current);
    return { tool: name, title: `Update your ${list.map((c) => c.label).join(', ')}`, ...member, changes: list };
  }
  if (name === 'add_experience') {
    const list = changes(args, {});
    return { tool: name, title: `Add ${args.title} at ${args.company} to your experience`, ...member, changes: list };
  }
  if (name === 'update_experience') {
    const listed = (await deps.reads.get('list_my_experiences')?.execute(ctx, {}))?.experiences;
    const row = ((listed as Array<Record<string, unknown>>) ?? []).find((item) => item.uid === args.experienceUid);
    if (!row) return `Experience not found: ${args.experienceUid}. Call list_my_experiences for the uids.`;
    const list = changes(args, row, ['experienceUid']);
    return { tool: name, title: `Update your experience at ${row.company}`, ...member, changes: list };
  }
  const teamUid = String(args.teamUid);
  if (!(await canChangeTeam(deps.prisma, ctx, teamUid))) {
    return 'The member is not a lead of this team, so the member cannot change the team. Make no proposal. Tell the member this.';
  }
  const team = await deps.prisma.team.findFirst({
    where: { uid: teamUid },
    include: { fundingStage: { select: { title: true } }, industryTags: { select: { title: true } } },
  });
  if (!team) return `Team not found: ${teamUid}`;
  const list = changes(args, team as unknown as Record<string, unknown>, ['teamUid']);
  return { tool: name, title: `Update ${team.name}`, targetType: 'team', targetUid: teamUid, changes: list };
}

/** LAB-3615: the `submit_job` card labels, in card order. */
const JOB_FIELD_LABELS: Record<string, string> = {
  teamUid: 'Team',
  roleTitle: 'Title',
  roleCategory: 'Category',
  descriptionHtml: 'Description',
  seniority: 'Seniority',
  workMode: 'Work mode',
  location: 'Location',
  applyUrl: 'Apply link',
};

/** LAB-3699: the work mode as the board and the agent's text name it. */
const WORK_MODE_TEXT: Record<string, string> = { remote: 'Remote', hybrid: 'Hybrid', 'in-office': 'In office' };

const given = (value: unknown) =>
  value !== undefined &&
  value !== null &&
  !(typeof value === 'string' && value.trim() === '') &&
  !(Array.isArray(value) && value.length === 0);

/**
 * LAB-3615 R5: the job card. The same body check and who-can-submit check as the form, with no write. No team named:
 * the eligible primary team (R5c), else the model asks. Optional fields show only when the member gave them (R5a).
 */
async function draftJobSubmission(
  ctx: McpActorContext,
  raw: Record<string, unknown>,
  deps: ProposalDeps
): Promise<Draft | string> {
  if (!deps.submissions || !ctx.email) return 'Job submission is not available here. Make no proposal.';
  const args = Object.fromEntries(Object.entries(raw).filter(([, value]) => given(value)));

  const checked = CreateJobSubmissionSchema.omit({ teamUid: true }).safeParse(args);
  if (!checked.success) {
    const fields = [...new Set(checked.error.issues.map((issue) => String(issue.path[0] ?? '')))];
    const missing = fields.map((field) => JOB_FIELD_LABELS[field] ?? field).join(', ');
    return (
      `The submit_job proposal was refused: missing or invalid ${missing}. Make no proposal. Ask the member for ` +
      `${missing}. A job needs a team, a title, a category and a description.`
    );
  }

  if (typeof args.teamUid !== 'string') {
    const { teams, primaryTeamUid } = await deps.submissions.listTeams(ctx.email);
    if (!primaryTeamUid) {
      const list = teams.map((team) => `${team.name} (${team.uid})`).join(', ');
      return (
        'The member named no team and has no primary team they can submit a job for. Make no proposal. Ask the ' +
        `member which team the job is for.${list ? ` Their teams: ${list}.` : ''}`
      );
    }
    args.teamUid = primaryTeamUid;
  }

  let team: { uid: string; name: string };
  try {
    team = await deps.submissions.checkCanSubmit(ctx.email, String(args.teamUid));
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    return (
      `The member cannot submit a job for this team: ${error.message}. Make no proposal. Tell the member this. ` +
      'A Directory Admin can submit for any team; any other member must be approved, not a Job Aspirant, and on the team.'
    );
  }

  const list = Object.keys(JOB_FIELD_LABELS)
    .filter((field) => field in args)
    .map((field) => ({
      field,
      label: JOB_FIELD_LABELS[field],
      oldValue: null,
      newValue:
        field === 'teamUid'
          ? team.name
          : field === 'workMode'
          ? WORK_MODE_TEXT[String(args.workMode)] ?? cardValue(args.workMode)
          : cardValue(args[field]),
    }));
  return {
    tool: 'submit_job',
    title: `Submit ${args.roleTitle} at ${team.name} for review`,
    targetType: 'team',
    targetUid: team.uid,
    changes: list,
    // Confirm runs `submit_job` with these, so it uses the team on the card.
    storedArgs: args,
  };
}

/** LAB-3620: the `submit_event` card labels by arg, in card order. */
const EVENT_ARG_LABELS: Record<string, string> = {
  event_name: 'Name',
  start_date: 'Start',
  end_date: 'End',
  timezone: 'Time zone',
  format: 'Format',
  tags: 'Tags',
  host: 'Host',
  co_hosts: 'Co-hosts',
  description: 'Description',
  access_option: 'Access',
  location: 'Location',
  website: 'Website',
  registration_url: 'Registration link',
  meeting_url: 'Meeting link',
  logo_url: 'Logo',
  agenda: 'Agenda',
  contact_infos: 'Contacts',
};

/** The card text of the format and access values, as the form names them. */
const EVENT_VALUE_TEXT: Record<string, string> = {
  IN_PERSON: 'In person',
  VIRTUAL: 'Virtual',
  HYBRID: 'Hybrid',
  OPEN: 'Open',
  INVITE: 'Invite only',
  PAID: 'Paid',
};

/** The form's field names in a refusal, as the member knows them. */
const EVENT_FORM_LABELS: Record<string, string> = {
  name: 'Name',
  startDate: 'Start',
  endDate: 'End',
  allDay: 'All day',
  timezone: 'Time zone',
  format: 'Format',
  tags: 'Tags',
  hostName: 'Host',
  hostEmail: 'Host email',
  coHosts: 'Co-hosts',
  logoUid: 'Logo',
  agenda: 'Agenda',
  address: 'Location',
};

/**
 * LAB-3620: the event card. The same body rules as the submit form (the same field errors), with no write. Any
 * signed-in member can submit an event; the server decides on confirm whether it is published or waits for approval.
 */
async function draftEventSubmission(
  ctx: McpActorContext,
  raw: Record<string, unknown>,
  deps: ProposalDeps
): Promise<Draft | string> {
  const args = Object.fromEntries(Object.entries(raw).filter(([, value]) => given(value)));
  const checked = await checkEventSubmission(args, deps.prisma);
  if (checked.success === false) {
    const missing = checked.fields.map((field) => EVENT_FORM_LABELS[field] ?? fieldLabel(field)).join(', ');
    return (
      `The submit_event proposal was refused: ${checked.message}. Make no proposal. Tell the member what is ` +
      `missing or wrong (${missing}) and ask for it. An event needs a name, a start and an end, a time zone, a ` +
      'format, at least one tag and a host.'
    );
  }
  const { body } = checked;
  const place = [body.address?.address, body.address?.city, body.address?.state, body.address?.country]
    .filter(Boolean)
    .join(', ');
  const sessions = body.agenda?.sessions?.length ?? 0;
  const values: Record<string, LabosAgentChangeValue> = {
    event_name: body.name,
    start_date: cardValue(body.startDate),
    end_date: cardValue(body.endDate),
    timezone: cardValue(body.timezone),
    format: body.format ? EVENT_VALUE_TEXT[body.format] : null,
    tags: body.tags ?? null,
    host: body.hostName ?? null,
    co_hosts: body.coHosts?.length ? body.coHosts.map((row) => row.name) : null,
    description: cardValue(body.description),
    access_option: body.accessOption ? EVENT_VALUE_TEXT[body.accessOption] : null,
    location: place || null,
    website: cardValue(body.websiteUrl),
    registration_url: cardValue(body.registrationUrl),
    meeting_url: cardValue(body.meetingUrl),
    logo_url: cardValue(args.logo_url),
    agenda: sessions ? `${sessions} session${sessions === 1 ? '' : 's'}` : cardValue(body.agenda?.agendaSummary),
    contact_infos: body.contactInfos ? Object.keys(body.contactInfos) : null,
  };
  const list = Object.keys(EVENT_ARG_LABELS)
    .filter((field) => values[field] !== null && values[field] !== undefined)
    .map((field) => ({ field, label: EVENT_ARG_LABELS[field], oldValue: null, newValue: values[field] }));
  return {
    tool: 'submit_event',
    title: `Submit ${body.name}`,
    targetType: 'member',
    targetUid: ctx.memberUid,
    changes: list,
    storedArgs: args,
  };
}

/** LAB-3615 R5c: in the chat the team is optional; the card picks it. */
const PROPOSE_NOTES: Partial<Record<LabosAgentProposeTool, string>> = {
  submit_job:
    " In this chat teamUid is optional: without it the card uses the member's primary team. Use only the values " +
    'the member gave; never invent seniority, work mode, location or a link. A missing title, category or ' +
    'description makes no card: ask the member for it.',
  submit_event:
    ' Use only the values the member gave; never invent a date, time zone, tag, host, link or logo. When the host ' +
    'is a LabOS member or team, find its uid with the search tools and send host_member_uid or host_team_uid. A ' +
    'missing required field makes no card: ask the member for it. The card does not say if the event is published; ' +
    'the answer after confirm does.',
};

/**
 * The propose variant of a write tool for the chat (LAB-3299). It checks the arguments against the tool's own
 * schema, builds the card from current data, stores the proposal and adds it to `proposals`. It never writes.
 */
export function proposeTool(
  def: McpToolDef,
  ctx: McpActorContext,
  deps: ProposalDeps & { store: LabosAgentProposalStore; proposals: LabosAgentProposal[]; threadId?: string }
): CoreTool {
  const fields = z.object(def.inputSchema ?? {});
  const schema = fields.strict();
  return tool({
    description:
      `${def.description} In this chat the tool only makes a proposal. The member sees a card and confirms it. ` +
      'Nothing changes before the member confirms.' +
      (PROPOSE_NOTES[def.name as LabosAgentProposeTool] ?? ''),
    parameters: fields.passthrough(),
    execute: async (raw: Record<string, unknown>) => {
      const parsed = schema.safeParse(raw);
      if (!parsed.success) {
        const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'args'}: ${issue.message}`);
        return `The ${def.name} proposal was refused: ${issues.join('; ')}`;
      }
      const args = Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined));
      try {
        const result = await draft(def.name as LabosAgentProposeTool, ctx, args, deps);
        if (typeof result === 'string') return result;
        const { storedArgs = args, ...card } = result;
        if (card.changes.length === 0) return `The ${def.name} proposal was refused: nothing to update.`;
        const proposal: LabosAgentProposal = {
          proposalId: `ap_${randomUUID()}`,
          ...card,
          expiresAt: new Date(Date.now() + PROPOSAL_TTL_SECONDS * 1000).toISOString(),
        };
        await deps.store.save({
          proposal,
          memberUid: ctx.memberUid,
          tool: proposal.tool,
          args: storedArgs,
          status: 'open',
          ...(deps.threadId ? { threadId: deps.threadId } : {}),
        });
        deps.proposals.push(proposal);
        return (
          `Proposal ${proposal.proposalId} is ready: ${proposal.title}. Nothing is saved yet. ` +
          'Tell the member to check the card and confirm it.'
        );
      } catch (error) {
        return `The ${def.name} proposal failed: ${error?.message ?? error}`;
      }
    },
  });
}
