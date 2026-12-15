import { Injectable, Logger } from '@nestjs/common';
import type { TeamUpdateEmailRunResponse } from 'libs/contracts/src/schema/team-update-email';
import {
  ActivationEmailService,
  activationPreviewStopUrl,
  activationStopUrl,
  renderActivationEmail,
  type ActivationEmailInput,
} from '../activation-emails/activation-email.service';
import { hasActivationEmailTokenSecret } from '../activation-emails/activation-email-token.util';
import { isActivationEmailDryRun } from '../activation-emails/activation-emails.constants';
import { AddDealEmailRunner } from '../add-deal-email/add-deal-email.runner';
import { M1_APPROVED_STATES } from '../member-viewers/member-viewers.constants';
import { OfficeHoursEmailRunner } from '../office-hours-email/office-hours-email.runner';
import { PrismaService } from '../shared/prisma.service';
import { eventDates } from '../team-events-email/team-events-email.logic';
import { TeamEventsEmailRunner } from '../team-events-email/team-events-email.runner';
import { LIVE_TEAM_WHERE } from '../team-viewers/team-lead-where';
import { TeamViewersEmailRunner, type Lead } from '../team-viewers/team-viewers-email.runner';
import { F1_MAX_VISITORS_TOWARD_MIN, isTeamViewersPageEnabled } from '../team-viewers/team-viewers.constants';
import { parseTeamUidList } from '../team-viewers/team-viewers.logic';
import { TeamViewersService, type TeamViewersSummary } from '../team-viewers/team-viewers.service';
import { isTeamHiddenFromPublic } from '../teams/team-public-visibility';
import { AwsService } from '../utils/aws/aws.service';
import { teamUpdateEmail, teamUpdateRows, type TeamUpdateTodos } from './team-update-email';
import { TEAM_UPDATE_MIN_SIGNED_IN_VIEWERS } from './team-update-email.constants';

export type TeamUpdateRunOptions = {
  /** Only these teams (the service route). Unset: every team, or `ACTIVATION_TEAM_UPDATE_TEAM_UIDS` when set (the cron). */
  teamUids?: string[];
  /** Send and record nothing; return each lead's rendered email (QA). */
  renderOnly?: boolean;
};

type RunTeam = TeamUpdateEmailRunResponse['teams'][number];
type Recipient = RunTeam['recipients'][number];
type Outcome = Pick<Recipient, 'status' | 'reason'>;

/** A live team with what its email can show to any of its leads. */
type Candidate = {
  uid: string;
  name: string;
  /** An `L0` team: its page is a 404 for a signed-out lead, so nobody gets an email about it. */
  hidden: boolean;
  /** Signed-in viewers and visitors who were not signed in: the count the email shows. */
  viewerCount: number;
  signedInViewerCount: number;
  /** F1's rank: visitors who were not signed in count only up to the guard's cap, so fake ones cannot pick the team. */
  rankCount: number;
  /** `TEAM_UPDATE_MIN_SIGNED_IN_VIEWERS` or more signed-in viewers: without them nobody gets an email about the team. */
  enoughViewers: boolean;
  todos: Omit<TeamUpdateTodos, 'office-hours'>;
};

/** One possible email: this lead, about this team. */
type Draft = { lead: Lead; team: Candidate; todos: TeamUpdateTodos };

/**
 * The "update your team" email (LAB-3606): every current lead (F1's rule) who is approved (M1's rule) of a live team that is
 * not `L0` and has `TEAM_UPDATE_MIN_SIGNED_IN_VIEWERS` signed-in viewers gets one email per run: who viewed the team, and
 * the things to do (the F2, F3 and F4 rules, no focus area), if any. It is about the team with the most rows. Sends go through
 * `ActivationEmailService.send` (LAB-3506): the 7-day gap after any activation email, once per lead in
 * `TEAM_UPDATE_REPEAT_DAYS` whatever the team, and the opt-out.
 */
@Injectable()
export class TeamUpdateEmailRunner {
  private readonly logger = new Logger(TeamUpdateEmailRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly teamViewers: TeamViewersService,
    private readonly f1: TeamViewersEmailRunner,
    private readonly addDeal: AddDealEmailRunner,
    private readonly teamEvents: TeamEventsEmailRunner,
    private readonly officeHours: OfficeHoursEmailRunner,
    private readonly activationEmails: ActivationEmailService,
    private readonly awsService: AwsService
  ) {}

  async run(options: TeamUpdateRunOptions = {}, now = new Date()): Promise<TeamUpdateEmailRunResponse> {
    const requested = options.teamUids ? [...new Set(options.teamUids)] : null;
    const scope = requested ?? parseTeamUidList(process.env.ACTIVATION_TEAM_UPDATE_TEAM_UIDS);
    const teams = await this.teams(scope, now);
    const open = [...teams.values()].filter((team) => !team.hidden && team.enoughViewers).map((team) => team.uid);
    const allLeads = await this.f1.leads(open, now, null);
    const approved = await this.approved(allLeads);
    const leads = allLeads.filter((lead) => approved.has(lead.memberUid));
    const drafts = await this.drafts(leads, teams, scope !== null, now);

    const report = new Map<string, RunTeam>();
    for (const uid of requested ?? teams.keys()) {
      const team = teams.get(uid);
      const own = drafts.filter((draft) => draft.team.uid === uid);
      report.set(uid, {
        teamUid: uid,
        teamName: team?.name ?? null,
        status: !team
          ? 'unknown-team'
          : team.hidden
          ? 'hidden-team'
          : !team.enoughViewers
          ? 'too-few-viewers'
          : !own.length
          ? 'no-leads'
          : 'ran',
        viewerCount: team?.viewerCount ?? 0,
        signedInViewerCount: team?.signedInViewerCount ?? 0,
        viewsBlock: team?.enoughViewers ?? false,
        recipients: allLeads
          .filter((lead) => lead.teamUid === uid && !approved.has(lead.memberUid))
          .map(({ memberUid }): Recipient => ({ memberUid, status: 'not-approved', rows: [] })),
      });
    }
    const add = (draft: Draft, outcome: Outcome, email?: Recipient['email']) =>
      report.get(draft.team.uid)?.recipients.push({
        memberUid: draft.lead.memberUid,
        ...outcome,
        rows: teamUpdateRows(draft.todos),
        ...(email ? { email } : {}),
      });

    const summaries = new Map<string, Promise<TeamViewersSummary>>();
    const inputOf = async (draft: Draft) => {
      let summary = summaries.get(draft.team.uid);
      if (!summary) {
        summary = this.teamViewers.summary({ uid: draft.team.uid, name: draft.team.name, logoUrl: null }, now);
        summaries.set(draft.team.uid, summary);
      }
      return this.input(draft, await summary);
    };

    if (options.renderOnly) {
      for (const draft of drafts) {
        const input = await inputOf(draft);
        const { subject, html, text } = renderActivationEmail(input, await this.renderStopUrl(draft.lead, now));
        add(draft, { status: 'rendered' }, { subject, preheader: input.preheader, html, text });
      }
      return { mode: 'render', teams: [...report.values()] };
    }

    const tally: Record<string, number> = {};
    for (const [first, ...others] of byLead(drafts)) {
      // One email per lead. Every skip is about the person (the repeat window too), so no other team is tried.
      const outcome = await this.sendOne(first, () => inputOf(first), now);
      add(first, outcome);
      for (const draft of others) add(draft, { status: 'not-sent', reason: 'other-team' });
      const key = outcome.reason ? `${outcome.status}:${outcome.reason}` : outcome.status;
      tally[key] = (tally[key] ?? 0) + 1;
    }
    const mode = this.mode();
    this.logger.log(
      `team-update run (${mode}): ${teams.size} teams, ${
        [...report.values()].filter((team) => team.status === 'ran').length
      } with enough viewers and a lead, ${new Set(drafts.map(({ lead }) => lead.memberUid)).size} leads; ${
        Object.entries(tally)
          .map(([key, count]) => `${key}=${count}`)
          .join(', ') || 'nothing sent'
      }`
    );
    return { mode, teams: [...report.values()] };
  }

  /** The given live teams, or every live team, with their viewers and the rows that do not depend on the lead. */
  private async teams(teamUids: string[] | null, now: Date): Promise<Map<string, Candidate>> {
    const [rows, signedInRows, outsideRows, deals, events] = await Promise.all([
      this.prisma.team.findMany({
        where: { ...LIVE_TEAM_WHERE, ...(teamUids ? { uid: { in: teamUids } } : {}) },
        // The focus area rule of F1's `missingFields`, for every team in one read.
        select: { uid: true, name: true, accessLevel: true, teamFocusAreas: { select: { id: true }, take: 1 } },
        orderBy: { name: 'asc' },
      }),
      this.teamViewers.viewerRows(teamUids, now),
      this.teamViewers.outsideRows(teamUids, now),
      this.addDeal.teams(teamUids),
      this.teamEvents.eligibility(teamUids, now),
    ]);
    const signedInCounts = new Map<string, number>();
    for (const { teamUid } of signedInRows) signedInCounts.set(teamUid, (signedInCounts.get(teamUid) ?? 0) + 1);
    const outsideCounts = new Map(outsideRows.map(({ teamUid, count }) => [teamUid, count]));

    return new Map(
      rows.map(({ uid, name, accessLevel, teamFocusAreas }) => {
        const signedIn = signedInCounts.get(uid) ?? 0;
        // F1's count, not its minimum: visitors who were not signed in show in the email but never qualify a team.
        const outside = outsideCounts.get(uid) ?? 0;
        const todos: Candidate['todos'] = {};
        if (deals.get(uid)?.failed === null) todos.deal = true;
        const eventTeam = events.get(uid);
        if (eventTeam?.failed === null) {
          const { event, place } = eventTeam.matches[0];
          todos.events = { name: event.name, place, dates: eventDates(event).range };
        }
        if (!teamFocusAreas.length) todos['focus-areas'] = true;
        return [
          uid,
          {
            uid,
            name,
            hidden: isTeamHiddenFromPublic(accessLevel),
            viewerCount: signedIn + outside,
            signedInViewerCount: signedIn,
            rankCount: signedIn + Math.min(outside, F1_MAX_VISITORS_TOWARD_MIN),
            enoughViewers: signedIn >= TEAM_UPDATE_MIN_SIGNED_IN_VIEWERS,
            todos,
          },
        ];
      })
    );
  }

  /** The leads whose membership is approved, as for M1 (LAB-3565): not `PENDING`, and not without an approval row. */
  private async approved(leads: Lead[]): Promise<Set<string>> {
    if (!leads.length) return new Set();
    const rows = await this.prisma.member.findMany({
      where: { uid: { in: [...new Set(leads.map((lead) => lead.memberUid))] } },
      select: { uid: true, memberApproval: { select: { state: true } } },
    });
    return new Set(
      rows
        .filter(({ memberApproval }) => memberApproval && M1_APPROVED_STATES.includes(memberApproval.state))
        .map((row) => row.uid)
    );
  }

  /** Each lead and team with what the email would show: the team's rows, and Office Hours by the lead's own profile. */
  private async drafts(leads: Lead[], teams: Map<string, Candidate>, scoped: boolean, now: Date): Promise<Draft[]> {
    const memberUids = scoped ? [...new Set(leads.map((lead) => lead.memberUid))] : null;
    const viewerCounts = new Map<string, number>();
    for (const member of await this.officeHours.eligibility(memberUids, now)) {
      if (member.status === 'ran') viewerCounts.set(member.memberUid, member.viewerCount);
    }
    return leads.flatMap((lead): Draft[] => {
      const team = teams.get(lead.teamUid);
      if (!team) return [];
      const viewerCount = viewerCounts.get(lead.memberUid);
      const todos = viewerCount === undefined ? team.todos : { ...team.todos, 'office-hours': { viewerCount } };
      return [{ lead, team, todos }];
    });
  }

  private async sendOne(draft: Draft, input: () => Promise<ActivationEmailInput>, now: Date): Promise<Outcome> {
    const { lead, team } = draft;
    let outcome: Outcome;
    try {
      const result = await this.activationEmails.send(await input(), now);
      outcome = result.status === 'skipped' ? { status: 'skipped', reason: result.reason } : { status: result.status };
    } catch (error) {
      this.logger.error(
        `team-update to member ${lead.memberUid} about team ${team.uid} failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      outcome = { status: 'failed', reason: 'error' };
    }
    // Logged as it happens: a run that outlives the HTTP request loses its response, not this.
    this.logger.log(
      `team-update lead ${lead.memberUid} about team ${team.uid}: ${outcome.status}${
        outcome.reason ? `:${outcome.reason}` : ''
      }, viewers: ${team.viewerCount}, rows: ${teamUpdateRows(draft.todos).join(', ') || 'none'}`
    );
    return outcome;
  }

  private input({ lead, team, todos }: Draft, summary: TeamViewersSummary): ActivationEmailInput {
    const email = teamUpdateEmail({
      team,
      lead: { uid: lead.memberUid, name: lead.name },
      views: {
        viewerCount: summary.total,
        investorCount: summary.investorCount,
        roleMixLabel: summary.roleMixLabel,
      },
      todos,
      viewersPageEnabled: isTeamViewersPageEnabled(),
    });
    return {
      memberUid: lead.memberUid,
      kind: 'team-update',
      // As F1: leads who use LabOS still get it, and a recent profile update does not pause it.
      notSeenSince: null,
      profilePrompt: false,
      teamUid: team.uid,
      subject: email.subject,
      preheader: email.preheader,
      html: () => email.html,
      text: () => email.text,
      interBold: true,
      trackProperties: { viewerCount: team.viewerCount, rows: teamUpdateRows(todos) },
    };
  }

  /**
   * The Unsubscribe link of a rendered email: a real stop token for the lead it would go to, so QA can follow it.
   * Without a token secret the link carries the placeholder `preview`.
   */
  private async renderStopUrl(lead: Lead, now: Date): Promise<string> {
    if (!hasActivationEmailTokenSecret()) return activationPreviewStopUrl();
    const member = await this.prisma.member.findUnique({ where: { uid: lead.memberUid }, select: { email: true } });
    return activationStopUrl(lead.memberUid, member?.email ?? null, now.getTime());
  }

  private mode(): TeamUpdateEmailRunResponse['mode'] {
    if (isActivationEmailDryRun(process.env.ACTIVATION_EMAIL_DRY_RUN)) return 'dry-run';
    return this.awsService.isEmailServiceEnabled() ? 'send' : 'preview';
  }
}

/** How much the email has to show: its rows, and the views block, which every email has, as one. */
function weight({ todos }: Draft): number {
  return teamUpdateRows(todos).length + 1;
}

/** Each lead's teams: the most to show first, then the most viewers, then the team name. */
function byLead(drafts: Draft[]): Draft[][] {
  const byMember = new Map<string, Draft[]>();
  for (const draft of drafts) {
    byMember.set(draft.lead.memberUid, [...(byMember.get(draft.lead.memberUid) ?? []), draft]);
  }
  return [...byMember.values()].map((own) =>
    own.sort(
      (a, b) => weight(b) - weight(a) || b.team.rankCount - a.team.rankCount || a.team.name.localeCompare(b.team.name)
    )
  );
}
