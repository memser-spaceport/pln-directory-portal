import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { TeamViewersEmailRunResponse } from 'libs/contracts/src/schema/team-viewers';
import {
  ActivationEmailService,
  activationPreviewStopUrl,
  activationStopUrl,
  renderActivationEmail,
  type ActivationEmailInput,
  type ActivationEmailResult,
} from '../activation-emails/activation-email.service';
import { DAY_MS, F1_REPEAT_DAYS, isActivationEmailDryRun } from '../activation-emails/activation-emails.constants';
import { hasActivationEmailTokenSecret } from '../activation-emails/activation-email-token.util';
import { PrismaService } from '../shared/prisma.service';
import { AwsService } from '../utils/aws/aws.service';
import { currentTeamLeadRoleWhere, LIVE_TEAM_WHERE } from './team-lead-where';
import { f1Email } from './team-viewers-email';
import { F1_MAX_VISITORS_TOWARD_MIN, F1_MIN_VIEWERS, isTeamViewersPageEnabled } from './team-viewers.constants';
import { meetsF1Minimum, parseInactiveDays, parseTeamUidList } from './team-viewers.logic';
import { TeamViewersService, type TeamViewersSummary, type TeamViewersTeam } from './team-viewers.service';

export type F1RunOptions = {
  /** Only these teams (the service route). Unset: every team, or `ACTIVATION_F1_TEAM_UIDS` when set (the cron). */
  teamUids?: string[];
  /** Send and record nothing; return each team's rendered email (QA). */
  renderOnly?: boolean;
};

type RunTeam = TeamViewersEmailRunResponse['teams'][number];
type Recipient = RunTeam['recipients'][number];
export type Lead = { teamUid: string; memberUid: string; name: string };

/**
 * F1 "Who viewed your team" (LAB-3504, design D6): the team leads of every team with `F1_MIN_VIEWERS` or more viewers in
 * the window (`TEAM_VIEWERS_WINDOW_DAYS`; visitors who were not signed in count under the `meetsF1Minimum` guard,
 * LAB-3556), one email per lead per run. A team mailed in the last `F1_REPEAT_DAYS` is
 * skipped and the lead's next team is tried. Sends go through `ActivationEmailService.send`, so a lead who got any
 * activation email in the last 7 UTC dates is skipped with `cap` (LAB-3566) and no other team is tried.
 */
@Injectable()
export class TeamViewersEmailRunner {
  private readonly logger = new Logger(TeamViewersEmailRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly teamViewers: TeamViewersService,
    private readonly activationEmails: ActivationEmailService,
    private readonly awsService: AwsService
  ) {}

  async run(options: F1RunOptions = {}, now = new Date()): Promise<TeamViewersEmailRunResponse> {
    const requested = options.teamUids ? [...new Set(options.teamUids)] : null;
    const scope = requested ?? parseTeamUidList(process.env.ACTIVATION_F1_TEAM_UIDS);
    const inactiveDays = parseInactiveDays(process.env.ACTIVATION_F1_INACTIVE_DAYS);
    if (process.env.ACTIVATION_F1_INACTIVE_DAYS && inactiveDays === null) {
      this.logger.warn('ACTIVATION_F1_INACTIVE_DAYS is not a positive integer; every lead is picked');
    }
    const notSeenSince = inactiveDays ? new Date(now.getTime() - inactiveDays * DAY_MS) : null;

    const signedInCounts = new Map<string, number>();
    for (const row of await this.teamViewers.viewerRows(scope, now)) {
      signedInCounts.set(row.teamUid, (signedInCounts.get(row.teamUid) ?? 0) + 1);
    }
    // Visitors who were not signed in count too (LAB-3556): toward the minimum, with the abuse guard, and in the counts.
    const outsideCounts = new Map<string, number>();
    for (const row of await this.teamViewers.outsideRows(scope, now)) {
      outsideCounts.set(row.teamUid, row.count);
    }
    const viewerCounts = new Map<string, number>();
    for (const uid of new Set([...signedInCounts.keys(), ...outsideCounts.keys()])) {
      viewerCounts.set(uid, (signedInCounts.get(uid) ?? 0) + (outsideCounts.get(uid) ?? 0));
    }
    // A lead's teams are ranked by the same capped count the guard uses, so fake visitors cannot pick the team.
    const rankCounts = new Map<string, number>();
    for (const uid of viewerCounts.keys()) {
      rankCounts.set(
        uid,
        (signedInCounts.get(uid) ?? 0) + Math.min(outsideCounts.get(uid) ?? 0, F1_MAX_VISITORS_TOWARD_MIN)
      );
    }
    const eligible = (uid: string) => meetsF1Minimum(signedInCounts.get(uid) ?? 0, outsideCounts.get(uid) ?? 0);
    const qualifying = [...viewerCounts.keys()].filter(eligible);
    const recentTeams = options.renderOnly ? new Set<string>() : await this.teamsEmailedRecently(qualifying, now);
    const candidates = requested ?? qualifying;
    const teams = await this.liveTeams(candidates);
    // A rendered preview also shows a team under the threshold; a send never does.
    const sendable = options.renderOnly ? [...teams.keys()] : qualifying.filter((uid) => teams.has(uid));
    const leads = await this.leads(sendable, now, options.renderOnly ? null : notSeenSince);

    const report = new Map<string, RunTeam>();
    for (const uid of candidates) {
      const team = teams.get(uid);
      const status: RunTeam['status'] = !team
        ? 'unknown-team'
        : !eligible(uid)
        ? 'too-few-viewers'
        : leads.some((lead) => lead.teamUid === uid)
        ? 'ran'
        : 'no-leads';
      report.set(uid, {
        teamUid: uid,
        teamName: team?.name ?? null,
        status,
        viewerCount: viewerCounts.get(uid) ?? 0,
        outsideNetworkCount: outsideCounts.get(uid) ?? 0,
        investorCount: 0,
        roleMix: [],
        roleMixLabel: '',
        missing: [],
        recipients: [],
      });
    }

    const summaries = new Map<string, TeamViewersSummary>();
    const summaryOf = async (team: TeamViewersTeam) => {
      let summary = summaries.get(team.uid);
      if (!summary) {
        summary = await this.teamViewers.summary(team, now);
        summaries.set(team.uid, summary);
        const entry = report.get(team.uid);
        if (entry) {
          Object.assign(entry, {
            viewerCount: summary.total,
            outsideNetworkCount: summary.outsideNetwork.count,
            investorCount: summary.investorCount,
            roleMix: summary.roleMix,
            roleMixLabel: summary.roleMixLabel,
            missing: summary.missing,
          });
        }
      }
      return summary;
    };

    if (options.renderOnly) {
      for (const [uid, team] of teams) {
        const summary = await summaryOf(team);
        const teamLeads = leads.filter((lead) => lead.teamUid === uid).sort((a, b) => a.name.localeCompare(b.name));
        const input = this.input(teamLeads[0] ?? { teamUid: uid, memberUid: '', name: '' }, summary, notSeenSince);
        const rendered = renderActivationEmail(input, await this.renderStopUrl(teamLeads[0], now));
        const entry = report.get(uid);
        if (entry) {
          entry.email = {
            subject: rendered.subject,
            preheader: input.preheader,
            html: rendered.html,
            text: rendered.text,
          };
          entry.recipients = teamLeads.map((lead, index) => ({
            memberUid: lead.memberUid,
            status: index === 0 ? 'rendered' : 'not-sent',
          }));
        }
      }
      return { mode: 'render', teams: [...report.values()] };
    }

    const tally: Record<string, number> = {};
    for (const [memberUid, own] of this.byLead(leads, rankCounts, teams)) {
      // One email per lead, about their most viewed team. A team already mailed in the last 14 days is skipped
      // and the next team is tried. Any other skip is about the person, so no other team is tried.
      let sent = false;
      for (const lead of own) {
        const entry = report.get(lead.teamUid);
        const team = teams.get(lead.teamUid);
        if (!team) {
          entry?.recipients.push({ memberUid, status: 'not-sent' });
          continue;
        }
        if (recentTeams.has(lead.teamUid)) {
          entry?.recipients.push({ memberUid, status: 'skipped', reason: 'cap' });
          continue;
        }
        if (sent) {
          entry?.recipients.push({ memberUid, status: 'not-sent' });
          continue;
        }
        sent = true;
        const recipient = await this.sendOne(lead, await summaryOf(team), notSeenSince);
        entry?.recipients.push(recipient);
        const key = recipient.reason ? `${recipient.status}:${recipient.reason}` : recipient.status;
        tally[key] = (tally[key] ?? 0) + 1;
      }
    }
    this.logger.log(
      `F1 run: ${qualifying.length} teams with ${F1_MIN_VIEWERS}+ viewers, ${
        new Set(leads.map((l) => l.memberUid)).size
      } leads; ${
        Object.entries(tally)
          .map(([key, count]) => `${key}=${count}`)
          .join(', ') || 'nothing sent'
      }`
    );
    return { mode: this.mode(), teams: [...report.values()] };
  }

  /** Teams that already got F1 inside `F1_REPEAT_DAYS`. The whole team waits, not only the lead who was mailed. */
  private async teamsEmailedRecently(teamUids: string[], now: Date): Promise<Set<string>> {
    if (!teamUids.length) return new Set();
    const since = new Date(now.getTime() - F1_REPEAT_DAYS * DAY_MS);
    const rows = await this.prisma.activationEmailSend.findMany({
      where: { kind: 'team-viewers', teamUid: { in: teamUids }, sentAt: { gt: since } },
      select: { teamUid: true },
    });
    return new Set(rows.map((row) => row.teamUid).filter((uid): uid is string => Boolean(uid)));
  }

  private async sendOne(lead: Lead, summary: TeamViewersSummary, notSeenSince: Date | null): Promise<Recipient> {
    let result: ActivationEmailResult;
    try {
      result = await this.activationEmails.send(this.input(lead, summary, notSeenSince));
    } catch (error) {
      this.logger.error(
        `F1 to member ${lead.memberUid} about team ${lead.teamUid} failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return { memberUid: lead.memberUid, status: 'failed', reason: 'error' };
    }
    return result.status === 'skipped'
      ? { memberUid: lead.memberUid, status: 'skipped', reason: result.reason }
      : { memberUid: lead.memberUid, status: result.status };
  }

  private input(lead: Lead, summary: TeamViewersSummary, notSeenSince: Date | null): ActivationEmailInput {
    const email = f1Email({
      team: summary.team,
      leadName: lead.name,
      viewerCount: summary.total,
      outsideNetworkCount: summary.outsideNetwork.count,
      investorCount: summary.investorCount,
      roleMixLabel: summary.roleMixLabel,
      missing: summary.missing,
      viewersPageEnabled: isTeamViewersPageEnabled(),
    });
    return {
      memberUid: lead.memberUid,
      kind: 'team-viewers',
      notSeenSince,
      // A recent member or team profile update does not pause F1 (LAB-3534 R2); the cap and the opt-out still apply.
      profilePrompt: false,
      teamUid: summary.team.uid,
      subject: email.subject,
      preheader: email.preheader,
      html: () => email.html,
      text: () => email.text,
      trackProperties: {
        viewerCount: summary.total,
        outsideNetworkCount: summary.outsideNetwork.count,
        investorCount: summary.investorCount,
        missing: summary.missing,
      },
    };
  }

  /** Each lead's teams, most viewers first (visitors who were not signed in capped as in the guard), then by team name. */
  private byLead(leads: Lead[], rankCounts: Map<string, number>, teams: Map<string, TeamViewersTeam>) {
    const byMember = new Map<string, Lead[]>();
    for (const lead of leads) byMember.set(lead.memberUid, [...(byMember.get(lead.memberUid) ?? []), lead]);
    for (const own of byMember.values()) {
      own.sort(
        (a, b) =>
          (rankCounts.get(b.teamUid) ?? 0) - (rankCounts.get(a.teamUid) ?? 0) ||
          (teams.get(a.teamUid)?.name ?? '').localeCompare(teams.get(b.teamUid)?.name ?? '')
      );
    }
    return byMember;
  }

  private async liveTeams(teamUids: string[]): Promise<Map<string, TeamViewersTeam>> {
    if (!teamUids.length) return new Map();
    const rows = await this.prisma.team.findMany({
      where: { uid: { in: teamUids }, ...LIVE_TEAM_WHERE },
      select: { uid: true, name: true, logo: { select: { url: true } } },
    });
    return new Map(rows.map((team) => [team.uid, { uid: team.uid, name: team.name, logoUrl: team.logo?.url ?? null }]));
  }

  /**
   * The current leads of these teams (LAB-3534 R1): a lead role with no end date or one in the future, a member who is
   * not deleted, not `Rejected` (access level) and not REJECTED (approval). The caller passes only live teams. With
   * `notSeenSince`, only leads not seen since then (no activity row or an older `lastSeenAt`). "Update your team" picks
   * its leads here too (LAB-3606, LAB-3640).
   */
  async leads(teamUids: string[], now: Date, notSeenSince: Date | null): Promise<Lead[]> {
    if (!teamUids.length) return [];
    const member: Prisma.MemberWhereInput = {
      deletedAt: null,
      AND: [
        // `not` alone would drop members with no access level.
        { OR: [{ accessLevel: null }, { accessLevel: { not: 'Rejected' } }] },
        // Keeps members with no approval row.
        { NOT: { memberApproval: { state: 'REJECTED' } } },
        ...(notSeenSince
          ? [
              {
                OR: [
                  { activity: { is: null } },
                  { activity: { is: { lastSeenAt: null } } },
                  { activity: { is: { lastSeenAt: { lt: notSeenSince } } } },
                ],
              },
            ]
          : []),
      ],
    };
    const rows = await this.prisma.teamMemberRole.findMany({
      where: {
        teamUid: { in: teamUids },
        ...currentTeamLeadRoleWhere(now),
        member,
      },
      select: { teamUid: true, memberUid: true, member: { select: { name: true } } },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => ({ teamUid: row.teamUid, memberUid: row.memberUid, name: row.member.name }));
  }

  /**
   * The Unsubscribe link of a rendered email: a real stop token for the lead it would go to, so QA can follow it.
   * It acts only on that member's activation emails, and only the service-secret caller sees it. Without a lead or a
   * token secret the link carries the placeholder `preview`.
   */
  private async renderStopUrl(lead: Lead | undefined, now: Date): Promise<string> {
    if (!lead?.memberUid || !hasActivationEmailTokenSecret()) return activationPreviewStopUrl();
    const member = await this.prisma.member.findUnique({ where: { uid: lead.memberUid }, select: { email: true } });
    return activationStopUrl(lead.memberUid, member?.email ?? null, now.getTime());
  }

  private mode(): TeamViewersEmailRunResponse['mode'] {
    if (isActivationEmailDryRun(process.env.ACTIVATION_EMAIL_DRY_RUN)) return 'dry-run';
    return this.awsService.isEmailServiceEnabled() ? 'send' : 'preview';
  }
}
