import { Injectable, Logger } from '@nestjs/common';
import type {
  CandidatesLaunchEmailRecipient,
  CandidatesLaunchEmailRunResponse,
  CandidatesLaunchEmailSkipReason,
} from 'libs/contracts/src/schema/candidates-launch-email';
import {
  ActivationEmailService,
  type ActivationEmailInput,
  type ActivationEmailSkipReason,
} from '../activation-emails/activation-email.service';
import { isActivationEmailDryRun } from '../activation-emails/activation-emails.constants';
import {
  CandidatesLaunchAudienceService,
  type CandidatesLaunchMember,
} from '../candidate-pool/candidates-launch-audience.service';
import { AwsService } from '../utils/aws/aws.service';
import { redactEmails } from '../utils/mask-email';
import { candidatesLaunchEmail } from './candidates-launch-email';

type Mode = CandidatesLaunchEmailRunResponse['mode'];
type Outcome = Pick<CandidatesLaunchEmailRecipient, 'status' | 'reason'>;

export type CandidatesLaunchEmailRunOptions = {
  /** `false` only when the caller asked to send. */
  dryRun: boolean;
  /** A test run: only these members, if they are in the audience. */
  memberUids?: string[];
};

/**
 * The one-time Candidates launch email (LAB-3728): one email to each member of the audience
 * (`CandidatesLaunchAudienceService`), through `ActivationEmailService.send`, which skips members without an address,
 * opted out or already sent, and records each send under a per-member lock. So a second run, or two at once, never send
 * twice. Started by hand through the service route; there is no cron.
 */
@Injectable()
export class CandidatesLaunchEmailRunner {
  private readonly logger = new Logger(CandidatesLaunchEmailRunner.name);

  constructor(
    private readonly audience: CandidatesLaunchAudienceService,
    private readonly activationEmails: ActivationEmailService,
    private readonly awsService: AwsService
  ) {}

  async run(options: CandidatesLaunchEmailRunOptions, now = new Date()): Promise<CandidatesLaunchEmailRunResponse> {
    const mode = this.mode(options.dryRun);
    const requested = options.memberUids ? [...new Set(options.memberUids)] : undefined;
    const members = (await this.audience.list(now, requested)).map((member) => ({
      ...member,
      founderOnly: !member.teams.some((team) => team.reasons.includes('lead')),
    }));
    // The people an admin has to check come first; the sort keeps the order by name inside each group.
    members.sort((a, b) => Number(b.founderOnly) - Number(a.founderOnly));
    const found = new Set(members.map((member) => member.uid));

    const recipients: CandidatesLaunchEmailRecipient[] = [];
    for (const member of members) {
      const outcome = await this.runOne(member, mode, now);
      // Logged as it happens: a run that outlives the HTTP request loses its response, not this.
      this.logger.log(
        `candidates-launch (${mode}) member ${member.uid}: ${outcome.status}${
          outcome.reason ? `:${outcome.reason}` : ''
        }`
      );
      const { uid, name, teams, founderOnly } = member;
      recipients.push({ memberUid: uid, name, teams, founderOnly, ...outcome });
    }

    const count = (status: Outcome['status']) => recipients.filter((recipient) => recipient.status === status).length;
    const skipped: CandidatesLaunchEmailRunResponse['skipped'] = {};
    for (const { status, reason } of recipients) {
      if (status === 'skipped' && reason && reason !== 'error') skipped[reason] = (skipped[reason] ?? 0) + 1;
    }
    const response: CandidatesLaunchEmailRunResponse = {
      mode,
      audience: recipients.length,
      founderOnly: recipients.filter((recipient) => recipient.founderOnly).length,
      wouldSend: count('would-send'),
      sent: count('sent'),
      skipped,
      failed: count('failed'),
      notInAudience: (requested ?? []).filter((uid) => !found.has(uid)),
      recipients,
    };
    this.logger.log(
      [
        `candidates-launch run mode=${mode}`,
        `audience=${response.audience}`,
        `founderOnly=${response.founderOnly}`,
        `wouldSend=${response.wouldSend}`,
        `sent=${response.sent}`,
        `skipped=${JSON.stringify(skipped)}`,
        `failed=${response.failed}`,
        `notInAudience=${response.notInAudience.length}`,
      ].join(' ')
    );
    return response;
  }

  /** One member's result; an error is logged and never stops the run. */
  private async runOne(member: CandidatesLaunchMember, mode: Mode, now: Date): Promise<Outcome> {
    try {
      const input = this.input(member);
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
          return { status: 'failed', reason: 'error' };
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

  private input(member: CandidatesLaunchMember): ActivationEmailInput {
    const email = candidatesLaunchEmail(member);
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
    };
  }

  private mode(dryRun: boolean): Mode {
    if (dryRun) return 'dry-run';
    if (isActivationEmailDryRun(process.env.ACTIVATION_EMAIL_DRY_RUN)) return 'env-dry-run';
    return this.awsService.isEmailServiceEnabled() ? 'send' : 'preview';
  }
}

/** This kind has no gap, so its cap means one thing: the email already went to them. */
function skipped(reason: ActivationEmailSkipReason): Outcome {
  if (reason === 'came-back' || reason === 'profile-updated') {
    throw new Error(`unexpected skip reason ${reason}`);
  }
  const shown: CandidatesLaunchEmailSkipReason = reason === 'cap' ? 'already-sent' : reason;
  return { status: 'skipped', reason: shown };
}
