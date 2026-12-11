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
import {
  isActivationEmailDryRun,
  TEAM_UPDATE_REPEAT_DAYS,
  utcDateWindowStart,
} from '../activation-emails/activation-emails.constants';
import { AddDealEmailRunner } from '../add-deal-email/add-deal-email.runner';
import { OfficeHoursEmailRunner } from '../office-hours-email/office-hours-email.runner';
import { PrismaService } from '../shared/prisma.service';
import { eventDates } from '../team-events-email/team-events-email.logic';
import { TeamEventsEmailRunner } from '../team-events-email/team-events-email.runner';
import { LIVE_TEAM_WHERE } from '../team-viewers/team-lead-where';
import { TeamViewersEmailRunner, type Lead } from '../team-viewers/team-viewers-email.runner';
import { F1_MAX_VISITORS_TOWARD_MIN, isTeamViewersPageEnabled } from '../team-viewers/team-viewers.constants';
import { meetsF1Minimum, parseTeamUidList } from '../team-viewers/team-viewers.logic';
import { TeamViewersService, type TeamViewersSummary } from '../team-viewers/team-viewers.service';
import { AwsService } from '../utils/aws/aws.service';
import { teamUpdateEmail, teamUpdateRows, type TeamUpdateTodos } from './team-update-email';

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
  viewerCount: number;
  /** F1's rank: visitors who were not signed in count only up to the guard's cap, so fake ones cannot pick the team. */
  rankCount: number;
  viewsBlock: boolean;
  todos: Omit<TeamUpdateTodos, 'office-hours'>;
};

/** One possible email: this lead, about this team. */
type Draft = { lead: Lead; team: Candidate; todos: TeamUpdateTodos };

/**
 * The "update your team" email (LAB-3606): every current lead (F1's rule) of a live team gets one email per run when there
 * is something to show: who viewed the team (F1's viewer minimum), or at least one thing to do (the F2, F3 and F4 rules, no
 * focus area). It is about the team with the most to show. Sends go through `ActivationEmailService.send` (LAB-3506): the
 * 7-day gap after any activation email, once per lead and team in `TEAM_UPDATE_REPEAT_DAYS`, and the opt-out.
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
    const leads = await this.f1.leads([...teams.keys()], now, null);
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
          : !own.length
          ? 'no-leads'
          : own.some((draft) => weight(draft) > 0)
          ? 'ran'
          : 'nothing-to-show',
        viewerCount: team?.viewerCount ?? 0,
        viewsBlock: team?.viewsBlock ?? false,
        recipients: own
          .filter((draft) => weight(draft) === 0)
          .map(({ lead }) => ({ memberUid: lead.memberUid, status: 'nothing-to-show', rows: [] })),
      });
    }
    const add = (draft: Draft, outcome: Outcome, email?: Recipient['email']) =>
      report.get(draft.team.uid)?.recipients.push({
        memberUid: draft.lead.memberUid,
        ...outcome,
        rows: teamUpdateRows(draft.todos),
        ...(email ? { email } : {}),
      });

    const showing = drafts.filter((draft) => weight(draft) > 0);
    const summaries = new Map<string, Promise<TeamViewersSummary>>();
    const inputOf = async (draft: Draft) => {
      let summary = summaries.get(draft.team.uid);
      if (draft.team.viewsBlock && !summary) {
        summary = this.teamViewers.summary({ uid: draft.team.uid, name: draft.team.name, logoUrl: null }, now);
        summaries.set(draft.team.uid, summary);
      }
      return this.input(draft, summary ? await summary : null);
    };

    if (options.renderOnly) {
      for (const draft of showing) {
        const input = await inputOf(draft);
        const { subject, html, text } = renderActivationEmail(input, await this.renderStopUrl(draft.lead, now));
        add(draft, { status: 'rendered' }, { subject, preheader: input.preheader, html, text });
      }
      return { mode: 'render', teams: [...report.values()] };
    }

    const recent = await this.recentSends(showing, now);
    const tally: Record<string, number> = {};
    for (const own of byLead(showing)) {
      // One email per lead. A team this lead already got the email about is skipped and the next one is tried. Any other
      // skip is about the person, so no other team is tried.
      let tried = false;
      for (const draft of own) {
        if (recent.has(pairKey(draft.lead))) {
          add(draft, { status: 'skipped', reason: 'cap' });
          continue;
        }
        if (tried) {
          add(draft, { status: 'not-sent', reason: 'other-team' });
          continue;
        }
        tried = true;
        const outcome = await this.sendOne(draft, () => inputOf(draft), now);
        add(draft, outcome);
        const key = outcome.reason ? `${outcome.status}:${outcome.reason}` : outcome.status;
        tally[key] = (tally[key] ?? 0) + 1;
      }
    }
    const mode = this.mode();
    this.logger.log(
      `team-update run (${mode}): ${teams.size} teams, ${
        [...report.values()].filter((team) => team.status === 'ran').length
      } with something to show, ${new Set(showing.map(({ lead }) => lead.memberUid)).size} leads; ${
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
        select: { uid: true, name: true, teamFocusAreas: { select: { id: true }, take: 1 } },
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
      rows.map(({ uid, name, teamFocusAreas }) => {
        const signedIn = signedInCounts.get(uid) ?? 0;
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
            viewerCount: signedIn + outside,
            rankCount: signedIn + Math.min(outside, F1_MAX_VISITORS_TOWARD_MIN),
            viewsBlock: meetsF1Minimum(signedIn, outside),
            todos,
          },
        ];
      })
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

  /** The lead and team pairs that got this email inside the repeat window, the same window the shared send checks. */
  private async recentSends(drafts: Draft[], now: Date): Promise<Set<string>> {
    if (!drafts.length) return new Set();
    const rows = await this.prisma.activationEmailSend.findMany({
      where: {
        kind: 'team-update',
        teamUid: { in: [...new Set(drafts.map(({ team }) => team.uid))] },
        sentAt: { gte: utcDateWindowStart(now, TEAM_UPDATE_REPEAT_DAYS) },
      },
      select: { memberUid: true, teamUid: true },
    });
    return new Set(rows.map(pairKey));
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
      }, views block: ${team.viewsBlock ? 'yes' : 'no'}, rows: ${teamUpdateRows(draft.todos).join(', ') || 'none'}`
    );
    return outcome;
  }

  private input({ lead, team, todos }: Draft, summary: TeamViewersSummary | null): ActivationEmailInput {
    const email = teamUpdateEmail({
      team,
      lead: { uid: lead.memberUid, name: lead.name },
      views: summary && {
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
      trackProperties: { viewsBlock: summary !== null, viewerCount: team.viewerCount, rows: teamUpdateRows(todos) },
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

/** How much the email has to show: its rows, and the views block as one. 0: no email. */
function weight({ team, todos }: Draft): number {
  return teamUpdateRows(todos).length + (team.viewsBlock ? 1 : 0);
}

function pairKey(pair: { memberUid: string; teamUid: string | null }): string {
  return `${pair.memberUid}:${pair.teamUid}`;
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
