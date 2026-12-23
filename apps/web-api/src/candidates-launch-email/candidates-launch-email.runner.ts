import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import {
  CANDIDATES_LAUNCH_EMAIL_SCOPE_MESSAGE,
  type CandidatesLaunchEmailRecipient,
  type CandidatesLaunchEmailRunResponse,
  type CandidatesLaunchEmailSkipReason,
} from 'libs/contracts/src/schema/candidates-launch-email';
import {
  ActivationEmailService,
  type ActivationEmailInput,
  type ActivationEmailSkipReason,
} from '../activation-emails/activation-email.service';
import { isActivationEmailDryRun } from '../activation-emails/activation-emails.constants';
import type { CandidatesLaunchReason } from '../candidate-pool/candidates-launch-audience';
import {
  CandidatesLaunchAudienceService,
  type CandidatesLaunchMember,
} from '../candidate-pool/candidates-launch-audience.service';
import { CandidatePoolService } from '../candidate-pool/candidate-pool.service';
import { AwsService } from '../utils/aws/aws.service';
import { redactEmails } from '../utils/mask-email';
import { candidatesLaunchEmail, candidatesLaunchVariant, type CandidatesLaunchTeam } from './candidates-launch-email';

type Mode = CandidatesLaunchEmailRunResponse['mode'];
type Outcome = Pick<CandidatesLaunchEmailRecipient, 'status' | 'reason'>;
/** `launchTeams`: the teams they get the email for, each once, with their open roles. */
type LaunchRecipient = CandidatesLaunchMember & { launchTeams: CandidatesLaunchTeam[] };

export type CandidatesLaunchEmailRunOptions = {
  /** `false` only when the caller asked to send. */
  dryRun: boolean;
  /** A test run: only these members, and only those of them in the audience get the email. */
  memberUids?: string[];
  /** Everyone in the audience. A real run needs exactly one of `memberUids` and `allMembers`. */
  allMembers?: boolean;
};

/**
 * The one-time Candidates launch email (LAB-3728): one email to each person in the audience: the team lead mark, or
 * a founder or recruiting title, on a selected team, and no Job Aspirant policy (LAB-3743). A Job Aspirant with such a role
 * is listed as skipped (`job-aspirant`), for an admin to see, and never sent to. Each send goes through
 * `ActivationEmailService.send`, which skips members without an address, opted out or already sent, and records each send
 * under a per-member lock. So a second run, or two at once, never send twice. Started by hand through the service route;
 * there is no cron.
 */
@Injectable()
export class CandidatesLaunchEmailRunner {
  private readonly logger = new Logger(CandidatesLaunchEmailRunner.name);

  constructor(
    private readonly audience: CandidatesLaunchAudienceService,
    private readonly candidatePool: CandidatePoolService,
    private readonly activationEmails: ActivationEmailService,
    private readonly awsService: AwsService
  ) {}

  async run(options: CandidatesLaunchEmailRunOptions, now = new Date()): Promise<CandidatesLaunchEmailRunResponse> {
    // The last gate, as the route's: a missing `memberUids` must never turn a real run into one for everyone.
    if (!options.dryRun && Number(Boolean(options.memberUids)) + Number(Boolean(options.allMembers)) !== 1) {
      throw new BadRequestException(CANDIDATES_LAUNCH_EMAIL_SCOPE_MESSAGE);
    }
    const mode = this.mode(options.dryRun);
    const requested = options.memberUids ? [...new Set(options.memberUids)] : undefined;
    const listed = (await this.audience.list(now, requested)).map((member) => ({
      member,
      teamUids: [...new Set(member.teams.map(({ uid }) => uid))],
    }));
    // Read once, for everyone's teams, and before the first email: a failed read then stops the run with nothing sent.
    // Not again per person: a role that opens or closes during the run only makes the sentence and the link a few minutes
    // old, while a read per person would add a query to each email and could fail halfway.
    const openRoles = await this.audience.openRoleTitles([...new Set(listed.flatMap(({ teamUids }) => teamUids))]);
    // The same for the candidates: one read for the run, and only when a link may have a role filter.
    const pool = openRoles.size > 0 ? await this.candidatePool.searchTexts() : [];
    const members = listed.map(({ member, teamUids }) => ({
      ...member,
      launchTeams: teamUids.map((uid) => ({ openRoles: openRoles.get(uid) ?? [] })),
    }));
    // The Job Aspirants come first; the sort keeps the order by name inside each part.
    members.sort((a, b) => Number(b.isJobAspirant) - Number(a.isJobAspirant));
    const found = new Set(members.map((member) => member.uid));

    const recipients: CandidatesLaunchEmailRecipient[] = [];
    for (const member of members) {
      const outcome = await this.runOne(member, pool, mode, now);
      // Logged as it happens: a run that outlives the HTTP request loses its response, not this.
      this.logger.log(
        `candidates-launch (${mode}) member ${member.uid}: ${outcome.status}${
          outcome.reason ? `:${outcome.reason}` : ''
        }`
      );
      const { uid, name, teams, isJobAspirant } = member;
      const variant = isJobAspirant && !getsEmail(outcome) ? null : candidatesLaunchVariant(member.launchTeams);
      recipients.push({ memberUid: uid, name, teams, variant, ...outcome });
    }

    const count = (status: Outcome['status']) => recipients.filter((recipient) => recipient.status === status).length;
    const skipped: CandidatesLaunchEmailRunResponse['skipped'] = {};
    for (const { status, reason } of recipients) {
      if (status === 'skipped' && reason && reason !== 'error') skipped[reason] = (skipped[reason] ?? 0) + 1;
    }
    const variants: CandidatesLaunchEmailRunResponse['variants'] = {
      'one-team': 0,
      'several-teams': 0,
      'no-open-roles': 0,
    };
    for (const recipient of recipients) {
      if (recipient.variant && getsEmail(recipient)) variants[recipient.variant] += 1;
    }
    const audience = recipients.filter((recipient) => recipient.reason !== 'job-aspirant');
    const having = (reason: CandidatesLaunchReason) =>
      audience.filter(({ teams }) => teams.some(({ reasons }) => reasons.includes(reason))).length;
    const reasons = { lead: having('lead'), founder: having('founder'), recruiter: having('recruiter') };
    const response: CandidatesLaunchEmailRunResponse = {
      mode,
      audience: audience.length,
      reasons,
      wouldSend: count('would-send'),
      sent: count('sent'),
      skipped,
      failed: count('failed'),
      sendUnconfirmed: recipients.filter((recipient) => recipient.reason === 'send-unconfirmed').length,
      variants,
      notInAudience: (requested ?? []).filter((uid) => !found.has(uid)),
      recipients,
    };
    this.logger.log(
      [
        `candidates-launch run mode=${mode}`,
        `audience=${response.audience}`,
        `reasons=${JSON.stringify(reasons)}`,
        `wouldSend=${response.wouldSend}`,
        `sent=${response.sent}`,
        `skipped=${JSON.stringify(skipped)}`,
        `failed=${response.failed}`,
        `sendUnconfirmed=${response.sendUnconfirmed}`,
        `variants=${JSON.stringify(variants)}`,
        `notInAudience=${response.notInAudience.length}`,
      ].join(' ')
    );
    return response;
  }

  /** One member's result; an error is logged and never stops the run. */
  private async runOne(member: LaunchRecipient, pool: string[], mode: Mode, now: Date): Promise<Outcome> {
    try {
      // For every mode and for `memberUids` too: left out by the rule, or out of the audience since the list was read.
      if (!(await this.audience.includes(member.uid))) {
        return { status: 'skipped', reason: member.isJobAspirant ? 'job-aspirant' : 'left-audience' };
      }
      const input = this.input(member, pool);
      if (mode === 'dry-run' || mode === 'env-dry-run') {
        const reason = await this.activationEmails.skipReason(input, now);
        return reason ? skipped(reason) : { status: 'would-send', reason: null };
      }
      const result = await this.activationEmails.send(input);
      switch (result.status) {
        case 'sent':
          return { status: 'sent', reason: null };
        case 'skipped':
          return skipped(result.reason);
        case 'failed':
          return { status: 'failed', reason: result.reason ?? 'error' };
        case 'preview':
        case 'dry-run':
          return { status: 'would-send', reason: null };
      }
    } catch (error) {
      this.logger.error(
        `candidates-launch to member ${member.uid} failed: ${redactEmails(
          error instanceof Error ? error.message : String(error)
        )}`
      );
      return { status: 'failed', reason: 'error' };
    }
  }

  private input(member: LaunchRecipient, pool: string[]): ActivationEmailInput {
    const email = candidatesLaunchEmail({ name: member.name, teams: member.launchTeams, pool });
    return {
      memberUid: member.uid,
      kind: 'candidates-launch',
      // Everyone in the audience gets it: active members too, and a recent profile update does not pause it.
      notSeenSince: null,
      profilePrompt: false,
      subject: email.subject,
      preheader: email.preheader,
      html: () => email.html,
      text: () => email.text,
      phoneSwap: true,
      hideFooterReason: true,
    };
  }

  private mode(dryRun: boolean): Mode {
    if (dryRun) return 'dry-run';
    if (isActivationEmailDryRun(process.env.ACTIVATION_EMAIL_DRY_RUN)) return 'env-dry-run';
    return this.awsService.isEmailServiceEnabled() ? 'send' : 'preview';
  }
}

function getsEmail({ status }: Outcome): boolean {
  return status === 'would-send' || status === 'sent';
}

/** This kind has no gap, so its cap means one thing: the email already went to them. */
function skipped(reason: ActivationEmailSkipReason): Outcome {
  if (reason === 'came-back' || reason === 'profile-updated') {
    throw new Error(`unexpected skip reason ${reason}`);
  }
  const shown: CandidatesLaunchEmailSkipReason = reason === 'cap' ? 'already-sent' : reason;
  return { status: 'skipped', reason: shown };
}
