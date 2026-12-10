import { Injectable, Logger } from '@nestjs/common';
import type { TeamEventsEmailRunResponse } from 'libs/contracts/src/schema/team-events-email';
import {
  ActivationEmailService,
  activationPreviewStopUrl,
  activationStopUrl,
  renderActivationEmail,
  type ActivationEmailInput,
  type ActivationEmailResult,
} from '../activation-emails/activation-email.service';
import { hasActivationEmailTokenSecret } from '../activation-emails/activation-email-token.util';
import {
  F3_REPEAT_DAYS,
  isActivationEmailDryRun,
  utcDateWindowStart,
} from '../activation-emails/activation-emails.constants';
import { PrismaService } from '../shared/prisma.service';
import { TeamViewersEmailRunner, type Lead } from '../team-viewers/team-viewers-email.runner';
import { parseTeamUidList } from '../team-viewers/team-viewers.logic';
import { isTeamHiddenFromPublic } from '../teams/team-public-visibility';
import { AwsService } from '../utils/aws/aws.service';
import { f3Email } from './team-events-email';
import { F3_MAX_CARDS } from './team-events-email.constants';
import { compareMatches, matchEvents, type F3Match, type F3Team } from './team-events-email.logic';
import { TeamEventsEmailService } from './team-events-email.service';

export type F3RunOptions = {
  /** Only these teams (the service route). Unset: every team, or `ACTIVATION_F3_TEAM_UIDS` when set (the cron). */
  teamUids?: string[];
  /** Send and record nothing; return each team's rendered email (QA). */
  renderOnly?: boolean;
};

type RunTeam = TeamEventsEmailRunResponse['teams'][number];
type Recipient = RunTeam['recipients'][number];
type Candidate = { team: F3Team; matches: F3Match[] };

/**
 * F3 "Add events you're going to" (LAB-3599): the leads (F1's rule) of every team that lists no upcoming event while a
 * network event starts within `F3_EVENT_WINDOW_DAYS` in its city or one of its focus areas, one email per lead per run.
 * Sends go through `ActivationEmailService.send` (LAB-3506): the 7-day gap after any activation email (LAB-3566), no F3
 * about the same team to the same lead inside `F3_REPEAT_DAYS`, and the opt-out.
 */
@Injectable()
export class TeamEventsEmailRunner {
  private readonly logger = new Logger(TeamEventsEmailRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly teamEvents: TeamEventsEmailService,
    private readonly f1: TeamViewersEmailRunner,
    private readonly activationEmails: ActivationEmailService,
    private readonly awsService: AwsService
  ) {}

  async run(options: F3RunOptions = {}, now = new Date()): Promise<TeamEventsEmailRunResponse> {
    const requested = options.teamUids ? [...new Set(options.teamUids)] : null;
    const scope = requested ?? parseTeamUidList(process.env.ACTIVATION_F3_TEAM_UIDS);

    const events = await this.teamEvents.upcomingEvents(now);
    // With no event there is nothing to match; the service route still reports whether its teams exist.
    const teams = events.length || requested ? await this.teamEvents.teams(scope) : [];
    const candidates = new Map<string, Candidate>();
    for (const team of teams) candidates.set(team.uid, { team, matches: matchEvents(team, events) });

    const matching = [...candidates.values()].filter(({ matches }) => matches.length).map(({ team }) => team.uid);
    // F3 only (LAB-3599): F1's lead rule does not look at the team's access level.
    const notPublic = new Set(teams.filter((team) => isTeamHiddenFromPublic(team.accessLevel)).map((team) => team.uid));
    const open = matching.filter((uid) => !notPublic.has(uid));
    const listing = await this.teamEvents.teamsListingEvents(open, now);
    const qualifying = open.filter((uid) => !listing.has(uid));
    // A rendered preview also shows a team that is not public or lists an event; a send never does.
    const leads = await this.f1.leads(options.renderOnly ? matching : qualifying, now, null);

    const report = new Map<string, RunTeam>();
    for (const uid of requested ?? matching) {
      const candidate = candidates.get(uid);
      report.set(uid, {
        teamUid: uid,
        teamName: candidate?.team.name ?? null,
        status: this.status(candidate, notPublic, listing, leads),
        events: (candidate?.matches ?? []).map(({ event, matchedBy }) => ({
          uid: event.uid,
          name: event.name,
          startDate: event.startDate.toISOString(),
          matchedBy,
        })),
        recipients: [],
      });
    }

    if (options.renderOnly) {
      for (const uid of matching) {
        const entry = report.get(uid);
        const candidate = candidates.get(uid);
        if (entry && candidate) await this.render(entry, candidate, leads, now);
      }
      return { mode: 'render', teams: [...report.values()] };
    }

    const recent = await this.recentSends(leads, now);
    const tally: Record<string, number> = {};
    for (const [memberUid, own] of byLead(leads, candidates)) {
      // One email per lead. A team this lead already got F3 about is skipped and the next one is tried. Any other skip
      // is about the person, so no other team is tried.
      let tried = false;
      for (const { lead, candidate } of own) {
        const recipients = report.get(lead.teamUid)?.recipients;
        if (recent.has(pairKey(lead))) {
          recipients?.push({ memberUid, status: 'skipped', reason: 'cap' });
          continue;
        }
        if (tried) {
          recipients?.push({ memberUid, status: 'not-sent' });
          continue;
        }
        tried = true;
        const recipient = await this.sendOne(lead, candidate, now);
        recipients?.push(recipient);
        const key = recipient.reason ? `${recipient.status}:${recipient.reason}` : recipient.status;
        tally[key] = (tally[key] ?? 0) + 1;
      }
    }
    this.logger.log(
      `F3 run: ${events.length} events, ${matching.length} teams with a match, team-not-public=${
        matching.length - open.length
      }, lists-events=${listing.size}, ${qualifying.length} left, ${
        new Set(leads.map((lead) => lead.memberUid)).size
      } leads; ${
        Object.entries(tally)
          .map(([key, count]) => `${key}=${count}`)
          .join(', ') || 'nothing sent'
      }`
    );
    return { mode: this.mode(), teams: [...report.values()] };
  }

  private status(
    candidate: Candidate | undefined,
    notPublic: Set<string>,
    listing: Set<string>,
    leads: Lead[]
  ): RunTeam['status'] {
    if (!candidate) return 'unknown-team';
    if (!candidate.matches.length) return 'no-matching-events';
    if (notPublic.has(candidate.team.uid)) return 'team-not-public';
    if (listing.has(candidate.team.uid)) return 'lists-events';
    return leads.some((lead) => lead.teamUid === candidate.team.uid) ? 'ran' : 'no-leads';
  }

  private async render(entry: RunTeam, candidate: Candidate, leads: Lead[], now: Date): Promise<void> {
    const teamLeads = leads
      .filter((lead) => lead.teamUid === candidate.team.uid)
      .sort((a, b) => a.name.localeCompare(b.name));
    const first = teamLeads[0] ?? { teamUid: candidate.team.uid, memberUid: '', name: '' };
    const input = this.input(first, candidate);
    const rendered = renderActivationEmail(input, await this.renderStopUrl(teamLeads[0], now));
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

  /** The lead and team pairs that got F3 inside the repeat window, the same window the shared send checks. */
  private async recentSends(leads: Lead[], now: Date): Promise<Set<string>> {
    if (!leads.length) return new Set();
    const rows = await this.prisma.activationEmailSend.findMany({
      where: {
        kind: 'team-events',
        teamUid: { in: [...new Set(leads.map((lead) => lead.teamUid))] },
        sentAt: { gte: utcDateWindowStart(now, F3_REPEAT_DAYS) },
      },
      select: { memberUid: true, teamUid: true },
    });
    return new Set(rows.map(pairKey));
  }

  private async sendOne(lead: Lead, candidate: Candidate, now: Date): Promise<Recipient> {
    let recipient: Recipient;
    try {
      const result: ActivationEmailResult = await this.activationEmails.send(this.input(lead, candidate), now);
      recipient =
        result.status === 'skipped'
          ? { memberUid: lead.memberUid, status: 'skipped', reason: result.reason }
          : { memberUid: lead.memberUid, status: result.status };
    } catch (error) {
      this.logger.error(
        `F3 to member ${lead.memberUid} about team ${lead.teamUid} failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      recipient = { memberUid: lead.memberUid, status: 'failed', reason: 'error' };
    }
    const shown = candidate.matches
      .slice(0, F3_MAX_CARDS)
      .map(({ event, matchedBy }) => `${event.uid} "${event.name}" (${matchedBy})`);
    this.logger.log(
      `F3 ${recipient.status}${recipient.reason ? `:${recipient.reason}` : ''} member ${lead.memberUid}, team ${
        lead.teamUid
      } "${candidate.team.name}", events: ${shown.join('; ')}`
    );
    return recipient;
  }

  private input(lead: Lead, { team, matches }: Candidate): ActivationEmailInput {
    const email = f3Email({ team, leadName: lead.name, matches });
    return {
      memberUid: lead.memberUid,
      kind: 'team-events',
      // As F1: leads who use LabOS still get it, and a recent profile update does not pause it.
      notSeenSince: null,
      profilePrompt: false,
      teamUid: team.uid,
      subject: email.subject,
      preheader: email.preheader,
      html: () => email.html,
      text: () => email.text,
      trackProperties: {
        eventCount: matches.length,
        shownCount: Math.min(matches.length, F3_MAX_CARDS),
        cityMatchCount: matches.filter(({ matchedBy }) => matchedBy === 'city').length,
      },
    };
  }

  /**
   * The Unsubscribe link of a rendered email: a real stop token for the lead it would go to, so QA can follow it.
   * Without a lead or a token secret the link carries the placeholder `preview`.
   */
  private async renderStopUrl(lead: Lead | undefined, now: Date): Promise<string> {
    if (!lead || !hasActivationEmailTokenSecret()) return activationPreviewStopUrl();
    const member = await this.prisma.member.findUnique({ where: { uid: lead.memberUid }, select: { email: true } });
    return activationStopUrl(lead.memberUid, member?.email ?? null, now.getTime());
  }

  private mode(): TeamEventsEmailRunResponse['mode'] {
    if (isActivationEmailDryRun(process.env.ACTIVATION_EMAIL_DRY_RUN)) return 'dry-run';
    return this.awsService.isEmailServiceEnabled() ? 'send' : 'preview';
  }
}

function pairKey(pair: { memberUid: string; teamUid: string | null }): string {
  return `${pair.memberUid}:${pair.teamUid}`;
}

/** Each lead's teams, best first: by their first match (`compareMatches`), then by team name. */
function byLead(leads: Lead[], candidates: Map<string, Candidate>) {
  const byMember = new Map<string, { lead: Lead; candidate: Candidate }[]>();
  for (const lead of leads) {
    const candidate = candidates.get(lead.teamUid);
    if (candidate) byMember.set(lead.memberUid, [...(byMember.get(lead.memberUid) ?? []), { lead, candidate }]);
  }
  for (const own of byMember.values()) {
    own.sort(
      (a, b) =>
        compareMatches(a.candidate.matches[0], b.candidate.matches[0]) ||
        a.candidate.team.name.localeCompare(b.candidate.team.name)
    );
  }
  return byMember;
}
