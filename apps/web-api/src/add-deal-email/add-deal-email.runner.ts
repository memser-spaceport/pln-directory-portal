import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AddDealEmailRunResponse, AddDealRunTeamStatus } from 'libs/contracts/src/schema/add-deal-email';
import {
  ActivationEmailService,
  activationPreviewStopUrl,
  activationStopUrl,
  renderActivationEmail,
  type ActivationEmailInput,
  type ActivationEmailResult,
} from '../activation-emails/activation-email.service';
import { hasActivationEmailTokenSecret } from '../activation-emails/activation-email-token.util';
import { isActivationEmailDryRun } from '../activation-emails/activation-emails.constants';
import { PrismaService } from '../shared/prisma.service';
import { LIVE_TEAM_WHERE } from '../team-viewers/team-lead-where';
import { TeamViewersEmailRunner, type Lead } from '../team-viewers/team-viewers-email.runner';
import { isTeamHiddenFromPublic } from '../teams/team-public-visibility';
import { AwsService } from '../utils/aws/aws.service';
import { f2Email } from './add-deal-email';
import {
  AUTHOR_SUBMISSION_WHERE,
  isF2Enabled,
  LISTED_DEAL_WHERE,
  LIVE_PROJECT_WHERE,
  OPEN_SUBMISSION_WHERE,
  UNLINKED_VENDOR_WHERE,
  vendorNameKey,
} from './add-deal-email.constants';

export type F2RunOptions = {
  /** Send and record nothing; return each team's rendered email (QA). */
  renderOnly?: boolean;
} & (
  | { teamUids: string[]; allTeams?: undefined }
  /** Every live team with a product. */
  | { allTeams: true; teamUids?: undefined }
);

type RunTeam = AddDealEmailRunResponse['teams'][number];
type Recipient = RunTeam['recipients'][number];

/** A live team, with the first check it fails (`failedCheck`). */
type Candidate = {
  uid: string;
  name: string;
  shortDescription: string | null;
  failed: AddDealRunTeamStatus | null;
};

/** The relations hold at most one row each where only whether there is one matters. */
type TeamRow = {
  name: string;
  accessLevel: string | null;
  maintainingProjects: { uid: string }[];
  vendorDeals: { uid: string }[];
  dealSubmissionsAsAuthor: { status: string }[];
  dealSubmissionsAsVendor: { uid: string }[];
};

/** Vendor names of listed deals and open submissions that are linked to no team. */
type VendorNames = { listed: Set<string>; submitted: Set<string> };

/**
 * F2 "Add a deal" (LAB-3598): the leads (F1's rule) of every network team (live and not L0) that maintains a project
 * and has neither listed nor submitted a deal. A one-off run from the service route: no cron. Each
 * lead gets F2 about a team once, ever, and one email per run. Sends go through `ActivationEmailService.send`
 * (LAB-3506): the 7-day gap after any activation email, the once-ever rule and the opt-out. So a later run reaches
 * only the leads that an earlier one skipped.
 */
@Injectable()
export class AddDealEmailRunner {
  private readonly logger = new Logger(AddDealEmailRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly f1: TeamViewersEmailRunner,
    private readonly activationEmails: ActivationEmailService,
    private readonly awsService: AwsService
  ) {}

  async run(options: F2RunOptions, now = new Date()): Promise<AddDealEmailRunResponse> {
    const requested = options.teamUids ? [...new Set(options.teamUids)] : null;
    const teams = await this.teams(requested);
    const qualifying = [...teams.values()].filter((team) => team.failed === null).map((team) => team.uid);
    // A rendered preview shows every team that was asked for (`status` says why it would not run); a send never does.
    const rendered = requested ? [...teams.keys()] : qualifying;
    const leads = await this.f1.leads(options.renderOnly ? rendered : qualifying, now, null);

    const report = new Map<string, RunTeam>();
    for (const uid of requested ?? teams.keys()) {
      const team = teams.get(uid);
      report.set(uid, { teamUid: uid, teamName: team?.name ?? null, status: status(team, leads), recipients: [] });
    }

    if (options.renderOnly) {
      for (const uid of rendered) {
        const entry = report.get(uid);
        const team = teams.get(uid);
        if (entry && team) await this.render(entry, team, leads, now);
      }
      return { mode: 'render', teams: [...report.values()] };
    }

    const enabled = isF2Enabled();
    const alreadySent = await this.alreadySent(leads);
    const tally: Record<string, number> = {};
    for (const [memberUid, own] of byLead(leads, teams)) {
      // One email per lead. A team this lead already got F2 about is skipped and the next one is tried. Any other skip
      // is about the person, so no other team is tried.
      let tried = false;
      for (const { lead, team } of own) {
        let recipient: Recipient;
        if (alreadySent.has(pairKey(lead))) {
          recipient = { memberUid, status: 'skipped', reason: 'cap' };
        } else if (tried) {
          recipient = { memberUid, status: 'not-sent', reason: 'other-team' };
        } else {
          tried = true;
          recipient = await this.sendOne(lead, team, enabled, now);
        }
        report.get(team.uid)?.recipients.push(recipient);
        const outcome = recipient.reason ? `${recipient.status}:${recipient.reason}` : recipient.status;
        // Logged as it happens: a run that outlives the HTTP request loses its response, not this.
        this.logger.log(`F2 lead ${memberUid} about team ${team.uid}: ${outcome}`);
        add(tally, outcome);
      }
    }

    const mode = enabled ? this.mode() : 'disabled';
    const statuses: Record<string, number> = {};
    for (const team of report.values()) add(statuses, team.status);
    this.logger.log(
      `F2 run (${mode}): ${report.size} teams checked: ${counts(statuses) || 'none'}; ${
        new Set(leads.map((lead) => lead.memberUid)).size
      } leads: ${counts(tally) || 'nothing sent'}`
    );
    return { mode, teams: [...report.values()] };
  }

  /** The given live teams, or every live team with a product, by uid in name order. */
  private async teams(teamUids: string[] | null): Promise<Map<string, Candidate>> {
    const scope: Prisma.TeamWhereInput = teamUids
      ? { uid: { in: teamUids } }
      : { maintainingProjects: { some: LIVE_PROJECT_WHERE } };
    const rows = await this.prisma.team.findMany({
      where: { ...LIVE_TEAM_WHERE, ...scope },
      select: {
        uid: true,
        name: true,
        shortDescription: true,
        accessLevel: true,
        maintainingProjects: { where: LIVE_PROJECT_WHERE, select: { uid: true }, take: 1 },
        vendorDeals: { where: LISTED_DEAL_WHERE, select: { uid: true }, take: 1 },
        dealSubmissionsAsAuthor: { where: AUTHOR_SUBMISSION_WHERE, select: { status: true } },
        dealSubmissionsAsVendor: { where: OPEN_SUBMISSION_WHERE, select: { uid: true }, take: 1 },
      },
      orderBy: { name: 'asc' },
    });
    const names = await this.unlinkedVendorNames();
    return new Map(
      rows.map((row) => [
        row.uid,
        { uid: row.uid, name: row.name, shortDescription: row.shortDescription, failed: failedCheck(row, names) },
      ])
    );
  }

  /** Compared in code: Prisma cannot trim a column, and there are few of these rows. */
  private async unlinkedVendorNames(): Promise<VendorNames> {
    const [deals, submissions] = await Promise.all([
      this.prisma.deal.findMany({
        where: { ...LISTED_DEAL_WHERE, ...UNLINKED_VENDOR_WHERE },
        select: { vendorName: true },
      }),
      this.prisma.dealSubmission.findMany({
        where: { ...OPEN_SUBMISSION_WHERE, ...UNLINKED_VENDOR_WHERE },
        select: { vendorName: true },
      }),
    ]);
    return {
      listed: new Set(deals.map((deal) => vendorNameKey(deal.vendorName))),
      submitted: new Set(submissions.map((submission) => vendorNameKey(submission.vendorName))),
    };
  }

  private async render(entry: RunTeam, team: Candidate, leads: Lead[], now: Date): Promise<void> {
    const teamLeads = leads.filter((lead) => lead.teamUid === team.uid).sort((a, b) => a.name.localeCompare(b.name));
    const first = teamLeads[0] ?? { teamUid: team.uid, memberUid: '', name: '' };
    const input = this.input(first, team);
    const email = renderActivationEmail(input, await this.renderStopUrl(teamLeads[0], now));
    entry.email = { subject: email.subject, preheader: input.preheader, html: email.html, text: email.text };
    entry.recipients = teamLeads.map((lead, index) => ({
      memberUid: lead.memberUid,
      status: index === 0 ? 'rendered' : 'not-sent',
    }));
  }

  /** The lead and team pairs that ever got F2: the same rule the shared send checks (`repeatWhere`). */
  private async alreadySent(leads: Lead[]): Promise<Set<string>> {
    if (!leads.length) return new Set();
    const rows = await this.prisma.activationEmailSend.findMany({
      where: { kind: 'add-deal', teamUid: { in: [...new Set(leads.map((lead) => lead.teamUid))] } },
      select: { memberUid: true, teamUid: true },
    });
    return new Set(rows.map(pairKey));
  }

  /** Sends F2, or, while F2 is off, runs only the read-only send checks, so the list names who a send would reach. */
  private async sendOne(lead: Lead, team: Candidate, enabled: boolean, now: Date): Promise<Recipient> {
    let result: ActivationEmailResult;
    try {
      if (!enabled) {
        const reason = await this.activationEmails.skipReason(this.input(lead, team), now);
        return reason
          ? { memberUid: lead.memberUid, status: 'skipped', reason }
          : { memberUid: lead.memberUid, status: 'not-sent', reason: 'disabled' };
      }
      result = await this.activationEmails.send(this.input(lead, team), now);
    } catch (error) {
      this.logger.error(
        `F2 to member ${lead.memberUid} about team ${team.uid} failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return { memberUid: lead.memberUid, status: 'failed', reason: 'error' };
    }
    return result.status === 'skipped'
      ? { memberUid: lead.memberUid, status: 'skipped', reason: result.reason }
      : { memberUid: lead.memberUid, status: result.status };
  }

  private input(lead: Lead, team: Candidate): ActivationEmailInput {
    const email = f2Email({ team, leadName: lead.name });
    return {
      memberUid: lead.memberUid,
      kind: 'add-deal',
      // As F1: leads who use LabOS still get it, and a recent profile update does not pause it.
      notSeenSince: null,
      profilePrompt: false,
      teamUid: team.uid,
      subject: email.subject,
      preheader: email.preheader,
      html: () => email.html,
      text: () => email.text,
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

  private mode(): 'dry-run' | 'preview' | 'send' {
    if (isActivationEmailDryRun(process.env.ACTIVATION_EMAIL_DRY_RUN)) return 'dry-run';
    return this.awsService.isEmailServiceEnabled() ? 'send' : 'preview';
  }
}

/** The first check a live team fails, in report order; null when its leads can get F2. */
function failedCheck(team: TeamRow, names: VendorNames): AddDealRunTeamStatus | null {
  const name = vendorNameKey(team.name);
  const submissions = team.dealSubmissionsAsAuthor.map((submission) => submission.status);
  if (isTeamHiddenFromPublic(team.accessLevel)) return 'not-network-team';
  if (!team.maintainingProjects.length) return 'no-product';
  if (team.vendorDeals.length || names.listed.has(name) || submissions.includes('APPROVED')) return 'deal-listed';
  if (submissions.includes('OPEN') || team.dealSubmissionsAsVendor.length || names.submitted.has(name)) {
    return 'deal-submitted';
  }
  return null;
}

function status(team: Candidate | undefined, leads: Lead[]): AddDealRunTeamStatus {
  if (!team) return 'unknown-team';
  return team.failed ?? (leads.some((lead) => lead.teamUid === team.uid) ? 'ran' : 'no-leads');
}

function pairKey(pair: { memberUid: string; teamUid: string | null }): string {
  return `${pair.memberUid}:${pair.teamUid}`;
}

/** Each lead's teams, in team name order. */
function byLead(leads: Lead[], teams: Map<string, Candidate>) {
  const byMember = new Map<string, { lead: Lead; team: Candidate }[]>();
  for (const lead of leads) {
    const team = teams.get(lead.teamUid);
    if (team) byMember.set(lead.memberUid, [...(byMember.get(lead.memberUid) ?? []), { lead, team }]);
  }
  for (const own of byMember.values()) own.sort((a, b) => a.team.name.localeCompare(b.team.name));
  return byMember;
}

function add(tally: Record<string, number>, key: string): void {
  tally[key] = (tally[key] ?? 0) + 1;
}

/** `{ cap: 2, sent: 5 }` as `cap=2, sent=5`. */
function counts(tally: Record<string, number>): string {
  return Object.entries(tally)
    .map(([key, count]) => `${key}=${count}`)
    .join(', ');
}
